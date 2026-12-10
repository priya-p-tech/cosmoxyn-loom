use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::state::LoomUpload;

pub const TITLE_LIMIT: usize = 200;
pub const DURATION_MAX_SEC: f64 = 43_200.0;
pub const SEGMENT_TEXT_LIMIT: usize = 2_000;
pub const SEGMENTS_LIMIT: usize = 20_000;
pub const TRANSCRIPT_LIMIT: usize = 200_000;
const UNTITLED: &str = "Untitled recording";

#[derive(Debug, Clone, PartialEq)]
pub struct TranscriptSegment {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentBody {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewVideo {
    pub youtube_video_id: String,
    pub link: String,
    pub title: String,
    pub duration_sec: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recorded_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcript_segments: Option<Vec<SegmentBody>>,
}

impl NewVideo {
    pub fn build(
        state: &LoomUpload,
        youtube_video_id: &str,
        transcript: Option<Vec<TranscriptSegment>>,
    ) -> Self {
        let title: String = state.title.chars().take(TITLE_LIMIT).collect();
        let title = if title.trim().is_empty() {
            UNTITLED.to_string()
        } else {
            title
        };
        let non_empty = |value: &str| (!value.trim().is_empty()).then(|| value.to_string());
        Self {
            youtube_video_id: youtube_video_id.to_string(),
            link: format!("https://youtu.be/{youtube_video_id}"),
            title,
            duration_sec: whole_seconds(state.duration_sec.unwrap_or(0.0)),
            channel_id: non_empty(&state.youtube.channel_id),
            channel_title: non_empty(&state.youtube.channel_title),
            recorded_at: state.recorded_at.as_deref().and_then(non_empty),
            transcript_segments: transcript.and_then(segment_bodies),
        }
    }
}

fn whole_seconds(seconds: f64) -> u32 {
    if seconds.is_finite() {
        seconds.clamp(0.0, DURATION_MAX_SEC).round() as u32
    } else {
        0
    }
}

fn clamp_time(seconds: f64) -> f64 {
    if seconds.is_finite() {
        (seconds.clamp(0.0, DURATION_MAX_SEC) * 100.0).round() / 100.0
    } else {
        0.0
    }
}

fn segment_bodies(segments: Vec<TranscriptSegment>) -> Option<Vec<SegmentBody>> {
    let mut joined = 0usize;
    let mut bodies = Vec::new();
    for segment in segments {
        let text: String = segment
            .text
            .trim()
            .chars()
            .take(SEGMENT_TEXT_LIMIT)
            .collect();
        if text.is_empty() {
            continue;
        }
        let length = text.chars().count() + usize::from(!bodies.is_empty());
        if bodies.len() >= SEGMENTS_LIMIT || joined + length > TRANSCRIPT_LIMIT {
            break;
        }
        joined += length;
        let start_sec = clamp_time(segment.start_sec);
        let end_sec = clamp_time(segment.end_sec).max(start_sec);
        bodies.push(SegmentBody {
            start_sec,
            end_sec,
            text,
        });
    }
    (!bodies.is_empty()).then_some(bodies)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreatedVideo {
    pub id: String,
    pub watch_url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VideoJson {
    id: String,
    watch_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecordError {
    SignedOut,
    Conflict(String),
    Validation(String),
    RateLimited,
    Unavailable(String),
    Server(u16),
    Decode(String),
}

impl RecordError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::SignedOut => "signed_out",
            Self::Conflict(_) => "conflict",
            Self::Validation(_) => "validation",
            Self::RateLimited => "rate_limited",
            Self::Unavailable(_) => "server_unavailable",
            Self::Server(_) => "server",
            Self::Decode(_) => "server_decode",
        }
    }

    pub fn is_retryable(&self) -> bool {
        matches!(self, Self::Unavailable(_) | Self::RateLimited)
    }

    pub fn is_permanent(&self) -> bool {
        matches!(
            self,
            Self::Conflict(_) | Self::Validation(_) | Self::Decode(_)
        )
    }

    pub fn message(&self) -> String {
        match self {
            Self::SignedOut => "The server refused the sign-in".to_string(),
            Self::Conflict(message) | Self::Validation(message) => message.clone(),
            Self::RateLimited => "Too many requests".to_string(),
            Self::Unavailable(detail) => format!("The server is unavailable ({detail})"),
            Self::Server(status) => format!("The server answered HTTP {status}"),
            Self::Decode(detail) => format!("The server answer could not be read ({detail})"),
        }
    }
}

#[derive(Clone)]
pub struct RecordApi {
    base: String,
    key: String,
    http: reqwest::Client,
    timeout: Duration,
}

impl RecordApi {
    pub fn new(base: &str, key: &str) -> Self {
        Self {
            base: base.trim_end_matches('/').to_string(),
            key: key.to_string(),
            http: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
            timeout: Duration::from_secs(30),
        }
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    pub async fn check_key(&self, timeout: Duration) -> Result<(), RecordError> {
        let response = self
            .http
            .get(format!("{}/api/me", self.base))
            .timeout(timeout)
            .bearer_auth(&self.key)
            .send()
            .await
            .map_err(|error| RecordError::Unavailable(network_kind(&error).to_string()))?;
        match response.status().as_u16() {
            200..=299 => Ok(()),
            401 => Err(RecordError::SignedOut),
            429 => Err(RecordError::RateLimited),
            status @ 502..=504 => Err(RecordError::Unavailable(format!("HTTP {status}"))),
            status => Err(RecordError::Server(status)),
        }
    }

    pub async fn create_video(&self, video: &NewVideo) -> Result<CreatedVideo, RecordError> {
        let response = self
            .http
            .post(format!("{}/api/videos", self.base))
            .timeout(self.timeout)
            .bearer_auth(&self.key)
            .json(video)
            .send()
            .await
            .map_err(|error| RecordError::Unavailable(network_kind(&error).to_string()))?;
        let status = response.status().as_u16();
        let body = response
            .text()
            .await
            .map_err(|error| RecordError::Unavailable(network_kind(&error).to_string()))?;
        match status {
            200 | 201 => {
                let video: VideoJson = serde_json::from_str(&body)
                    .map_err(|_| RecordError::Decode("video".to_string()))?;
                if video.id.trim().is_empty() {
                    return Err(RecordError::Decode("video id".to_string()));
                }
                let watch_url = watch_url(&self.base, &video.id, video.watch_url.as_deref());
                Ok(CreatedVideo {
                    id: video.id,
                    watch_url,
                })
            }
            401 => Err(RecordError::SignedOut),
            409 => Err(RecordError::Conflict(error_text(&body))),
            400 | 403 | 404 | 413 | 422 => Err(RecordError::Validation(error_text(&body))),
            429 => Err(RecordError::RateLimited),
            502..=504 => Err(RecordError::Unavailable(format!("HTTP {status}"))),
            _ => Err(RecordError::Server(status)),
        }
    }
}

fn network_kind(error: &reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "timed out"
    } else if error.is_connect() {
        "could not connect"
    } else {
        "connection failed"
    }
}

fn error_text(body: &str) -> String {
    let json: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    ["message", "field", "error"]
        .iter()
        .find_map(|key| json.get(key).and_then(Value::as_str))
        .unwrap_or("The server refused the video")
        .chars()
        .take(300)
        .collect()
}

pub fn watch_url(base: &str, id: &str, given: Option<&str>) -> String {
    let valid = given
        .and_then(|given| reqwest::Url::parse(given).ok())
        .filter(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.host_str().is_some()
                && url.path() == format!("/v/{id}")
        });
    match valid {
        Some(url) => url.to_string(),
        None => format!("{}/v/{id}", base.trim_end_matches('/')),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        loom_mock::{MockHttp, Reply, rt},
        youtube::{
            fake::{self, FakeServer},
            state::{LoomUpload, Origin},
        },
    };
    use serde_json::json;

    fn state(title: &str) -> LoomUpload {
        let mut state = LoomUpload::rendering(
            Origin::Editor,
            title,
            "UCchannel",
            "Ana Rao",
            "http://127.0.0.1:9",
            "user-1",
        );
        state.duration_sec = Some(312.6);
        state.recorded_at = Some("2026-12-10T09:12:00Z".into());
        state
    }

    fn line(start: f64, end: f64, text: &str) -> TranscriptSegment {
        TranscriptSegment {
            start_sec: start,
            end_sec: end,
            text: text.into(),
        }
    }

    #[test]
    fn new_video_body_matches_server_contract() {
        let with_lines = NewVideo::build(
            &state("Invoice flow"),
            "vid1",
            Some(vec![line(0.123, 1.456, " hello "), line(2.0, 3.0, "world")]),
        );
        let value = serde_json::to_value(&with_lines).unwrap();
        assert_eq!(value["youtubeVideoId"], "vid1");
        assert_eq!(value["link"], "https://youtu.be/vid1");
        assert_eq!(value["title"], "Invoice flow");
        assert_eq!(value["durationSec"], json!(313));
        assert!(value["durationSec"].is_u64());
        assert_eq!(value["channelId"], "UCchannel");
        assert_eq!(value["channelTitle"], "Ana Rao");
        assert_eq!(value["recordedAt"], "2026-12-10T09:12:00Z");
        assert_eq!(
            value["transcriptSegments"],
            json!([
                { "startSec": 0.12, "endSec": 1.46, "text": "hello" },
                { "startSec": 2.0, "endSec": 3.0, "text": "world" },
            ])
        );
        assert!(value.get("transcript").is_none());

        let without = serde_json::to_value(NewVideo::build(&state("x"), "vid1", None)).unwrap();
        assert!(without.get("transcriptSegments").is_none());
        assert!(without.get("transcript").is_none());
        let blank_lines = serde_json::to_value(NewVideo::build(
            &state("x"),
            "vid1",
            Some(vec![line(0.0, 1.0, "  ")]),
        ))
        .unwrap();
        assert!(blank_lines.get("transcriptSegments").is_none());
    }

    #[test]
    fn server_keeps_full_title_up_to_200_chars() {
        let long = "é🎬".repeat(150);
        let video = NewVideo::build(&state(&long), "vid1", None);
        assert_eq!(video.title.chars().count(), 200);
        assert!(long.starts_with(&video.title));
        let kept = NewVideo::build(&state("<b>Demo</b> 🎬 видео"), "vid1", None);
        assert_eq!(kept.title, "<b>Demo</b> 🎬 видео");
        assert_eq!(
            NewVideo::build(&state("  "), "vid1", None).title,
            "Untitled recording"
        );
    }

    #[test]
    fn durations_and_times_are_clamped() {
        let mut long = state("x");
        long.duration_sec = Some(99_999.0);
        assert_eq!(NewVideo::build(&long, "v", None).duration_sec, 43_200);
        long.duration_sec = Some(-3.0);
        assert_eq!(NewVideo::build(&long, "v", None).duration_sec, 0);
        long.duration_sec = Some(f64::NAN);
        assert_eq!(NewVideo::build(&long, "v", None).duration_sec, 0);
        long.duration_sec = None;
        long.youtube.channel_id = String::new();
        long.recorded_at = None;
        let video = NewVideo::build(
            &long,
            "v",
            Some(vec![line(5.0, 2.0, "a"), line(-1.0, 99_999.0, "b")]),
        );
        assert_eq!(video.duration_sec, 0);
        assert_eq!(video.channel_id, None);
        assert_eq!(video.recorded_at, None);
        let segments = video.transcript_segments.unwrap();
        assert_eq!((segments[0].start_sec, segments[0].end_sec), (5.0, 5.0));
        assert_eq!(
            (segments[1].start_sec, segments[1].end_sec),
            (0.0, 43_200.0)
        );
    }

    #[test]
    fn transcript_limits_cut_whole_lines() {
        let long_line = "x".repeat(SEGMENT_TEXT_LIMIT + 50);
        let video = NewVideo::build(&state("x"), "v", Some(vec![line(0.0, 1.0, &long_line)]));
        assert_eq!(
            video.transcript_segments.unwrap()[0].text.chars().count(),
            SEGMENT_TEXT_LIMIT
        );
        let many: Vec<_> = (0..SEGMENTS_LIMIT + 10)
            .map(|index| line(index as f64, index as f64, "a"))
            .collect();
        let video = NewVideo::build(&state("x"), "v", Some(many));
        assert_eq!(video.transcript_segments.unwrap().len(), SEGMENTS_LIMIT);
        let wide: Vec<_> = (0..200)
            .map(|index| line(index as f64, index as f64, &"y".repeat(1_999)))
            .collect();
        let segments = NewVideo::build(&state("x"), "v", Some(wide))
            .transcript_segments
            .unwrap();
        let joined = segments
            .iter()
            .map(|segment| segment.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(joined.chars().count() <= TRANSCRIPT_LIMIT);
        assert_eq!(segments.len(), 100);
    }

    #[test]
    fn watch_url_uses_the_server_value_only_when_it_is_a_watch_path() {
        assert_eq!(
            watch_url("http://a.test", "w1", Some("https://loom.example/v/w1")),
            "https://loom.example/v/w1"
        );
        for bad in [
            None,
            Some("nope"),
            Some("https://x.test/v/other"),
            Some("javascript:alert(1)"),
        ] {
            assert_eq!(
                watch_url("http://a.test/", "w1", bad),
                "http://a.test/v/w1",
                "{bad:?}"
            );
        }
    }

    #[test]
    fn create_video_posts_with_bearer_and_reads_the_watch_link() {
        rt().block_on(async {
            let (server, state) = FakeServer::start("k-1").await;
            let api = RecordApi::new(&server.url, "k-1");
            let created = api
                .create_video(&NewVideo::build(&state_for("Demo"), "vid1", None))
                .await
                .unwrap();
            assert_eq!(created.id, "w1");
            assert_eq!(created.watch_url, format!("{}/v/w1", server.url));
            let again = api
                .create_video(&NewVideo::build(&state_for("Demo"), "vid1", None))
                .await
                .unwrap();
            assert_eq!(again, created);
            let state = fake::lock(&state);
            assert_eq!(state.posts.len(), 2);
            assert_eq!(state.records.len(), 1);
            let request = &server.requests()[0];
            assert_eq!(request.bearer(), Some("k-1"));
        });
    }

    fn state_for(title: &str) -> LoomUpload {
        state(title)
    }

    #[test]
    fn create_video_maps_server_errors() {
        rt().block_on(async {
            let cases = [
                (401, RecordError::SignedOut),
                (409, RecordError::Conflict("This YouTube video is already shared by another teammate.".into())),
                (400, RecordError::Validation("title is required".into())),
                (413, RecordError::Validation("payload_too_large".into())),
                (429, RecordError::RateLimited),
                (503, RecordError::Unavailable("HTTP 503".into())),
                (500, RecordError::Server(500)),
            ];
            for (status, expected) in cases {
                let body = match status {
                    409 => json!({ "error": "conflict", "message": "This YouTube video is already shared by another teammate." }),
                    400 => json!({ "error": "invalid_request", "message": "title is required", "field": "title" }),
                    413 => json!({ "error": "payload_too_large" }),
                    _ => json!({ "error": "x" }),
                };
                let mock = MockHttp::start(move |_| Reply::json(status, body.clone())).await;
                let api = RecordApi::new(&mock.url, "k");
                let error = api
                    .create_video(&NewVideo::build(&state("x"), "vid1", None))
                    .await
                    .unwrap_err();
                assert_eq!(error, expected, "{status}");
                assert_eq!(
                    error.is_retryable(),
                    matches!(status, 429 | 503),
                    "{status}"
                );
                assert_eq!(
                    error.is_permanent(),
                    matches!(status, 400 | 409 | 413),
                    "{status}"
                );
            }
        });
    }

    #[test]
    fn create_video_reads_the_server_contract_error_fixtures() {
        rt().block_on(async {
            let cases = [
                (
                    401,
                    include_str!(
                        "../../../../loom-server/contract/fixtures/error-unauthorized.json"
                    ),
                    RecordError::SignedOut,
                ),
                (
                    409,
                    include_str!("../../../../loom-server/contract/fixtures/error-conflict.json"),
                    RecordError::Conflict(
                        "This Idempotency-Key was already used for a different comment".into(),
                    ),
                ),
                (
                    400,
                    include_str!("../../../../loom-server/contract/fixtures/error-validation.json"),
                    RecordError::Validation("Title can't be empty".into()),
                ),
                (
                    413,
                    include_str!(
                        "../../../../loom-server/contract/fixtures/error-payload-too-large.json"
                    ),
                    RecordError::Validation("payload_too_large".into()),
                ),
            ];
            for (status, fixture, expected) in cases {
                let body: serde_json::Value = serde_json::from_str(fixture).unwrap();
                let mock = MockHttp::start(move |_| Reply::json(status, body.clone())).await;
                let error = RecordApi::new(&mock.url, "k")
                    .create_video(&NewVideo::build(&state("x"), "vid1", None))
                    .await
                    .unwrap_err();
                assert_eq!(error, expected, "{status}");
                assert_eq!(mock.count("POST", "/api/videos"), 1, "{status}");
            }
        });
    }

    #[test]
    fn a_created_video_from_the_contract_fixture_gives_the_watch_link() {
        rt().block_on(async {
            let template: serde_json::Value = serde_json::from_str(include_str!(
                "../../../../loom-server/contract/fixtures/video.json"
            ))
            .unwrap();
            let id = template["id"].as_str().unwrap().to_string();
            let mock = MockHttp::start(move |request| {
                let mut body = template.clone();
                body["watchUrl"] = json!(format!(
                    "http://{}/v/{}",
                    request.header("host").unwrap_or("127.0.0.1"),
                    template["id"].as_str().unwrap_or_default()
                ));
                Reply::json(201, body)
            })
            .await;
            let created = RecordApi::new(&mock.url, "k")
                .create_video(&NewVideo::build(&state("x"), "vid1", None))
                .await
                .unwrap();
            assert_eq!(created.id, id);
            assert_eq!(created.watch_url, format!("{}/v/{id}", mock.url));
        });
    }

    #[test]
    fn unreachable_or_hanging_servers_are_retryable() {
        rt().block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            drop(listener);
            let error = RecordApi::new(&url, "k")
                .create_video(&NewVideo::build(&state("x"), "vid1", None))
                .await
                .unwrap_err();
            assert!(error.is_retryable(), "{error:?}");
            let hang = MockHttp::start(|_| Reply::Hang).await;
            let error = RecordApi::new(&hang.url, "k")
                .with_timeout(Duration::from_millis(100))
                .create_video(&NewVideo::build(&state("x"), "vid1", None))
                .await
                .unwrap_err();
            assert_eq!(error, RecordError::Unavailable("timed out".into()));
            let garbage = MockHttp::start(|_| Reply::text(201, "not json")).await;
            let error = RecordApi::new(&garbage.url, "k")
                .create_video(&NewVideo::build(&state("x"), "vid1", None))
                .await
                .unwrap_err();
            assert_eq!(error.code(), "server_decode");
            assert!(!error.is_retryable());
        });
    }
}
