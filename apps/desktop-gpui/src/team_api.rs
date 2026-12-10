use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;

use crate::youtube::record::watch_url;

pub(crate) const SEARCH_LIMIT: usize = 100;
pub(crate) const PAGE_SIZE: u32 = 50;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct WakePolicy {
    pub window: Duration,
    pub first_delay: Duration,
    pub max_delay: Duration,
    pub request_timeout: Duration,
}

impl WakePolicy {
    pub(crate) const LIVE: Self = Self {
        window: Duration::from_secs(90),
        first_delay: Duration::from_secs(1),
        max_delay: Duration::from_secs(10),
        request_timeout: Duration::from_secs(30),
    };

    #[cfg(test)]
    pub(crate) const FAST: Self = Self {
        window: Duration::from_millis(600),
        first_delay: Duration::from_millis(10),
        max_delay: Duration::from_millis(40),
        request_timeout: Duration::from_millis(300),
    };
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TeamApiError {
    SignedOut,
    Forbidden,
    NotFound,
    Validation(String),
    RateLimited,
    ServerWaking,
    Network(String),
    Server(u16, String),
    Decode(String),
}

impl TeamApiError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::SignedOut => "signed_out",
            Self::Forbidden => "forbidden",
            Self::NotFound => "not_found",
            Self::Validation(_) => "validation",
            Self::RateLimited => "rate_limited",
            Self::ServerWaking => "server_waking",
            Self::Network(_) => "network",
            Self::Server(..) => "server",
            Self::Decode(_) => "decode",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Person {
    pub email: String,
    #[serde(default)]
    pub name: Option<String>,
}

impl Person {
    pub(crate) fn display_name(&self) -> &str {
        self.name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or(&self.email)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Video {
    pub id: String,
    #[serde(default)]
    pub watch_url: String,
    pub title: String,
    pub duration_sec: u32,
    pub owner: Person,
    pub is_owner: bool,
    pub has_transcript: bool,
    pub comment_count: u32,
    pub created_at: String,
    #[serde(default)]
    pub transcript: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoPage {
    pub items: Vec<Video>,
    #[serde(default)]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Comment {
    pub id: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub time_sec: Option<u32>,
    pub body: String,
    #[serde(default)]
    pub author: Option<Person>,
    pub created_at: String,
    #[serde(default)]
    pub deleted: bool,
}

#[derive(Deserialize)]
struct CommentList {
    items: Vec<Comment>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Thread {
    pub comment: Comment,
    pub replies: Vec<Comment>,
}

pub(crate) fn threads(comments: Vec<Comment>) -> Vec<Thread> {
    let ids: std::collections::HashSet<String> =
        comments.iter().map(|comment| comment.id.clone()).collect();
    let (mut replies, top): (Vec<Comment>, Vec<Comment>) =
        comments.into_iter().partition(|comment| {
            comment
                .parent_id
                .as_ref()
                .is_some_and(|parent| ids.contains(parent) && *parent != comment.id)
        });
    let mut threads: Vec<Thread> = top
        .into_iter()
        .map(|comment| Thread {
            comment,
            replies: Vec::new(),
        })
        .collect();
    threads.sort_by(|a, b| {
        let key = |comment: &Comment| comment.time_sec.map_or(-1, i64::from);
        key(&a.comment)
            .cmp(&key(&b.comment))
            .then_with(|| a.comment.created_at.cmp(&b.comment.created_at))
    });
    replies.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    for reply in replies {
        if let Some(thread) = threads
            .iter_mut()
            .find(|thread| reply.parent_id.as_deref() == Some(thread.comment.id.as_str()))
        {
            thread.replies.push(reply);
        } else {
            threads.push(Thread {
                comment: reply,
                replies: Vec::new(),
            });
        }
    }
    threads
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ListQuery {
    pub q: Option<String>,
    pub owner_me: bool,
    pub cursor: Option<String>,
}

pub(crate) fn search_text(raw: &str) -> String {
    raw.trim().chars().take(SEARCH_LIMIT).collect()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Retry {
    Always,
    ConnectOnly,
}

enum Attempt {
    Done(u16, String),
    Waking(Option<u16>),
    Failed(TeamApiError),
}

#[derive(Clone)]
pub(crate) struct TeamApi {
    base: String,
    key: String,
    http: reqwest::Client,
    wake: WakePolicy,
}

impl TeamApi {
    pub(crate) fn new(base: &str, key: &str, wake: WakePolicy) -> Self {
        Self {
            base: base.trim().trim_end_matches('/').to_string(),
            key: key.to_string(),
            http: reqwest::Client::builder()
                .connect_timeout(wake.request_timeout)
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
            wake,
        }
    }

    pub(crate) async fn list_videos(&self, query: &ListQuery) -> Result<VideoPage, TeamApiError> {
        let mut url = self.url(&["api", "videos"])?;
        {
            let mut pairs = url.query_pairs_mut();
            if let Some(q) = query.q.as_deref().map(search_text)
                && !q.is_empty()
            {
                pairs.append_pair("q", &q);
            }
            if query.owner_me {
                pairs.append_pair("owner", "me");
            }
            if let Some(cursor) = query.cursor.as_deref().filter(|cursor| !cursor.is_empty()) {
                pairs.append_pair("cursor", cursor);
            }
            pairs.append_pair("limit", &PAGE_SIZE.to_string());
        }
        let body = self
            .send(reqwest::Method::GET, url, Retry::Always, &[200])
            .await?;
        let mut page: VideoPage = decode(&body, "video list")?;
        for video in &mut page.items {
            self.fix_watch_url(video);
        }
        Ok(page)
    }

    pub(crate) async fn get_video(&self, id: &str) -> Result<Video, TeamApiError> {
        let url = self.url(&["api", "videos", id])?;
        let body = self
            .send(reqwest::Method::GET, url, Retry::Always, &[200])
            .await?;
        let mut video: Video = decode(&body, "video")?;
        self.fix_watch_url(&mut video);
        Ok(video)
    }

    pub(crate) async fn delete_video(&self, id: &str) -> Result<(), TeamApiError> {
        let url = self.url(&["api", "videos", id])?;
        self.send(
            reqwest::Method::DELETE,
            url,
            Retry::ConnectOnly,
            &[200, 204],
        )
        .await
        .map(drop)
    }

    pub(crate) async fn list_comments(&self, video_id: &str) -> Result<Vec<Comment>, TeamApiError> {
        let url = self.url(&["api", "videos", video_id, "comments"])?;
        let body = self
            .send(reqwest::Method::GET, url, Retry::Always, &[200])
            .await?;
        decode::<CommentList>(&body, "comment list").map(|list| list.items)
    }

    fn fix_watch_url(&self, video: &mut Video) {
        video.watch_url = watch_url(&self.base, &video.id, Some(&video.watch_url));
    }

    fn url(&self, segments: &[&str]) -> Result<reqwest::Url, TeamApiError> {
        if segments.iter().any(|segment| segment.is_empty()) {
            return Err(TeamApiError::NotFound);
        }
        let mut url = reqwest::Url::parse(&self.base)
            .map_err(|_| TeamApiError::Network("invalid server address".to_string()))?;
        url.path_segments_mut()
            .map_err(|()| TeamApiError::Network("invalid server address".to_string()))?
            .pop_if_empty()
            .extend(segments);
        Ok(url)
    }

    async fn send(
        &self,
        method: reqwest::Method,
        url: reqwest::Url,
        retry: Retry,
        ok: &[u16],
    ) -> Result<String, TeamApiError> {
        let started = Instant::now();
        let mut delay = self.wake.first_delay;
        loop {
            let waking = match self.attempt(method.clone(), url.clone(), retry).await {
                Attempt::Done(status, body) if ok.contains(&status) => return Ok(body),
                Attempt::Done(status, body) => return Err(status_error(status, &body)),
                Attempt::Failed(error) => return Err(error),
                Attempt::Waking(status) => status,
            };
            let may_retry = retry == Retry::Always || waking.is_none();
            if !may_retry {
                return Err(TeamApiError::ServerWaking);
            }
            if started.elapsed().saturating_add(delay) >= self.wake.window {
                return Err(TeamApiError::ServerWaking);
            }
            tokio::time::sleep(delay).await;
            delay = delay.saturating_mul(2).min(self.wake.max_delay);
        }
    }

    async fn attempt(&self, method: reqwest::Method, url: reqwest::Url, retry: Retry) -> Attempt {
        let sent = self
            .http
            .request(method, url)
            .timeout(self.wake.request_timeout)
            .bearer_auth(&self.key)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await;
        let response = match sent {
            Ok(response) => response,
            Err(error) if error.is_connect() || retry == Retry::Always => {
                return Attempt::Waking(None);
            }
            Err(error) => return Attempt::Failed(TeamApiError::Network(network_kind(&error))),
        };
        let status = response.status().as_u16();
        if matches!(status, 502..=504) {
            return Attempt::Waking(Some(status));
        }
        match response.text().await {
            Ok(body) => Attempt::Done(status, body),
            Err(_) if retry == Retry::Always => Attempt::Waking(None),
            Err(error) => Attempt::Failed(TeamApiError::Network(network_kind(&error))),
        }
    }
}

fn network_kind(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "timed out"
    } else if error.is_connect() {
        "could not connect"
    } else {
        "connection failed"
    }
    .to_string()
}

fn decode<T: serde::de::DeserializeOwned>(body: &str, what: &str) -> Result<T, TeamApiError> {
    serde_json::from_str(body).map_err(|_| TeamApiError::Decode(what.to_string()))
}

fn error_field(json: &Value, key: &str) -> Option<String> {
    json.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(300).collect())
}

fn status_error(status: u16, body: &str) -> TeamApiError {
    let json: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let code = error_field(&json, "error");
    match status {
        401 => TeamApiError::SignedOut,
        403 => TeamApiError::Forbidden,
        404 => TeamApiError::NotFound,
        429 => TeamApiError::RateLimited,
        400 | 409 | 413 | 422 => TeamApiError::Validation(
            error_field(&json, "message")
                .or_else(|| error_field(&json, "field"))
                .or(code)
                .unwrap_or_else(|| format!("HTTP {status}")),
        ),
        _ => TeamApiError::Server(status, code.unwrap_or_default()),
    }
}

#[cfg(test)]
mod tests;
