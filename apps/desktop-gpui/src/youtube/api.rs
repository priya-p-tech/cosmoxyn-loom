use serde_json::{Value, json};

use super::core_types::{Endpoints, YouTubeEnv, YouTubeError};

const TITLE_LIMIT: usize = 100;
const UNTITLED: &str = "Untitled recording";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Channel {
    pub id: String,
    pub title: String,
    pub thumbnail_url: Option<String>,
}

pub(crate) async fn my_channel(env: &YouTubeEnv) -> Result<Channel, YouTubeError> {
    let url = channels_url(env);
    let response = send_authed(env, |token| {
        env.http
            .get(&url)
            .timeout(env.timeouts.api)
            .bearer_auth(token)
    })
    .await?;
    channel_from_response(response).await
}

pub(crate) async fn channel_with_token(
    env: &YouTubeEnv,
    access_token: &str,
) -> Result<Channel, YouTubeError> {
    let response = env
        .http
        .get(channels_url(env))
        .timeout(env.timeouts.api)
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(|error| YouTubeError::network(&error))?;
    channel_from_response(response).await
}

fn channels_url(env: &YouTubeEnv) -> String {
    format!("{}/channels?part=snippet&mine=true", env.endpoints.api)
}

async fn channel_from_response(response: reqwest::Response) -> Result<Channel, YouTubeError> {
    let (status, body) = read(response).await?;
    if status != 200 {
        return Err(parse_google_error(status, &body));
    }
    let json: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    let item = json
        .get("items")
        .and_then(Value::as_array)
        .and_then(|items| items.first())
        .ok_or(YouTubeError::NoChannel)?;
    let id = item
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or(YouTubeError::NoChannel)?;
    let snippet = item.get("snippet");
    let title = snippet
        .and_then(|snippet| snippet.get("title"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    let thumbnail_url = snippet
        .and_then(|snippet| snippet.pointer("/thumbnails/default/url"))
        .and_then(Value::as_str)
        .filter(|url| !url.is_empty())
        .map(str::to_string);
    Ok(Channel {
        id: id.to_string(),
        title: title.to_string(),
        thumbnail_url,
    })
}

pub(crate) fn parse_google_error(status: u16, body: &str) -> YouTubeError {
    let json: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let error = json.get("error");
    let reason = error
        .and_then(|error| error.pointer("/errors/0/reason"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let message: String = error
        .and_then(|error| error.get("message"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .chars()
        .take(300)
        .collect();
    match reason.as_deref() {
        Some("quotaExceeded" | "dailyLimitExceeded") => YouTubeError::QuotaExceeded,
        Some("uploadLimitExceeded") => YouTubeError::UploadLimitExceeded,
        Some("youtubeSignupRequired") => YouTubeError::NoChannel,
        Some("forbidden") if status == 403 => YouTubeError::YouTubeOff,
        Some("authError" | "invalidCredentials") => YouTubeError::ReconnectRequired,
        _ if status == 401 => YouTubeError::ReconnectRequired,
        _ => YouTubeError::Http {
            status,
            reason,
            message,
        },
    }
}

pub(crate) fn youtube_title(title: &str) -> String {
    let cleaned = title
        .chars()
        .filter(|character| *character != '<' && *character != '>')
        .collect::<String>();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = collapsed.chars().take(TITLE_LIMIT).collect();
    let cut = cut.trim_end();
    if cut.is_empty() {
        UNTITLED.to_string()
    } else {
        cut.to_string()
    }
}

pub(crate) fn insert_body(title: &str) -> Value {
    json!({
        "snippet": { "title": youtube_title(title), "description": "" },
        "status": {
            "privacyStatus": "unlisted",
            "selfDeclaredMadeForKids": false,
            "embeddable": true,
        },
    })
}

fn origin(url: &str) -> Option<(String, String, u16)> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    Some((
        parsed.scheme().to_string(),
        parsed.host_str()?.to_ascii_lowercase(),
        parsed.port_or_known_default()?,
    ))
}

pub(crate) fn session_on_upload_host(endpoints: &Endpoints, session_url: &str) -> bool {
    match (origin(session_url), origin(&endpoints.upload)) {
        (Some(session), Some(upload)) => session == upload,
        _ => false,
    }
}

pub(crate) async fn start_session(
    env: &YouTubeEnv,
    title: &str,
    size: u64,
) -> Result<String, YouTubeError> {
    let url = format!(
        "{}/videos?uploadType=resumable&part=snippet,status",
        env.endpoints.upload
    );
    let body = insert_body(title).to_string();
    let response = send_authed(env, |token| {
        env.http
            .post(&url)
            .timeout(env.timeouts.api)
            .bearer_auth(token)
            .header(
                reqwest::header::CONTENT_TYPE,
                "application/json; charset=UTF-8",
            )
            .header("X-Upload-Content-Length", size.to_string())
            .header("X-Upload-Content-Type", "video/mp4")
            .body(body.clone())
    })
    .await?;
    let status = response.status().as_u16();
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let (_, body) = read(response).await?;
    match (status, location) {
        (200 | 201, Some(location)) if session_on_upload_host(&env.endpoints, &location) => {
            Ok(location)
        }
        (200 | 201, Some(_)) => Err(YouTubeError::Http {
            status,
            reason: Some("bad_location".to_string()),
            message: "YouTube returned an upload session on another host".to_string(),
        }),
        (200 | 201, None) => Err(YouTubeError::Http {
            status,
            reason: Some("no_location".to_string()),
            message: "YouTube did not return an upload session".to_string(),
        }),
        _ => Err(parse_google_error(status, &body)),
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum PutOutcome {
    Incomplete { next_offset: u64 },
    Complete { video_id: String },
}

pub(crate) async fn put_chunk(
    env: &YouTubeEnv,
    session_url: &str,
    offset: u64,
    bytes: bytes::Bytes,
    total: u64,
) -> Result<PutOutcome, YouTubeError> {
    if bytes.is_empty() {
        return query_status(env, session_url, total).await;
    }
    if !session_on_upload_host(&env.endpoints, session_url) {
        return Err(YouTubeError::SessionExpired);
    }
    let end = offset + bytes.len() as u64 - 1;
    let range = format!("bytes {offset}-{end}/{total}");
    let response = send_authed(env, |token| {
        env.http
            .put(session_url)
            .timeout(env.timeouts.chunk)
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_RANGE, &range)
            .body(bytes.clone())
    })
    .await?;
    put_outcome(response).await
}

pub(crate) async fn query_status(
    env: &YouTubeEnv,
    session_url: &str,
    total: u64,
) -> Result<PutOutcome, YouTubeError> {
    if !session_on_upload_host(&env.endpoints, session_url) {
        return Err(YouTubeError::SessionExpired);
    }
    let range = format!("bytes */{total}");
    let response = send_authed(env, |token| {
        env.http
            .put(session_url)
            .timeout(env.timeouts.api)
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_RANGE, &range)
            .header(reqwest::header::CONTENT_LENGTH, "0")
            .body(Vec::new())
    })
    .await?;
    put_outcome(response).await
}

pub(crate) fn next_offset_from_range(range: Option<&str>) -> u64 {
    range
        .and_then(|range| range.trim().strip_prefix("bytes="))
        .and_then(|range| range.split_once('-'))
        .and_then(|(_, last)| last.trim().parse::<u64>().ok())
        .map_or(0, |last| last.saturating_add(1))
}

async fn put_outcome(response: reqwest::Response) -> Result<PutOutcome, YouTubeError> {
    let status = response.status().as_u16();
    let range = response
        .headers()
        .get(reqwest::header::RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let (_, body) = read(response).await?;
    match status {
        308 => Ok(PutOutcome::Incomplete {
            next_offset: next_offset_from_range(range.as_deref()),
        }),
        200 | 201 => completed_video(status, &body),
        404 | 410 => Err(YouTubeError::SessionExpired),
        _ => Err(parse_google_error(status, &body)),
    }
}

fn completed_video(status: u16, body: &str) -> Result<PutOutcome, YouTubeError> {
    let json: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let upload_status = json.pointer("/status/uploadStatus").and_then(Value::as_str);
    if matches!(upload_status, Some("rejected" | "failed")) {
        let reason = json
            .pointer("/status/rejectionReason")
            .or_else(|| json.pointer("/status/failureReason"))
            .and_then(Value::as_str);
        if reason == Some("length") {
            return Err(YouTubeError::VideoTooLong);
        }
        return Err(YouTubeError::Http {
            status,
            reason: reason.map(str::to_string),
            message: format!("YouTube {} the video", upload_status.unwrap_or("rejected")),
        });
    }
    json.get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(|id| PutOutcome::Complete {
            video_id: id.to_string(),
        })
        .ok_or_else(|| YouTubeError::Http {
            status,
            reason: Some("no_video_id".to_string()),
            message: "YouTube did not return a video ID".to_string(),
        })
}

async fn send_authed(
    env: &YouTubeEnv,
    request: impl Fn(&str) -> reqwest::RequestBuilder,
) -> Result<reqwest::Response, YouTubeError> {
    let token = env.access_token().await?;
    let response = request(&token)
        .send()
        .await
        .map_err(|error| YouTubeError::network(&error))?;
    if response.status() != reqwest::StatusCode::UNAUTHORIZED {
        return Ok(response);
    }
    let (_, body) = read(response).await?;
    if let error @ YouTubeError::NoChannel = parse_google_error(401, &body) {
        return Err(error);
    }
    let token = env.force_refresh(&token).await?;
    let response = request(&token)
        .send()
        .await
        .map_err(|error| YouTubeError::network(&error))?;
    if response.status() != reqwest::StatusCode::UNAUTHORIZED {
        return Ok(response);
    }
    let (_, body) = read(response).await?;
    let error = parse_google_error(401, &body);
    if error == YouTubeError::ReconnectRequired {
        env.forget_cached_token().await;
        env.connections.mark_needs_reconnect();
    }
    Err(error)
}

async fn read(response: reqwest::Response) -> Result<(u16, String), YouTubeError> {
    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|error| YouTubeError::network(&error))?;
    Ok((status, body))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::{
        loom_mock::{MockHttp, Reply, rt},
        youtube::{
            core_types::{
                ConnectionStore as _,
                testing::{self, harness},
            },
            fake::{self, ChunkFault, FakeGoogle, InsertFault, Script, google_error},
        },
    };

    fn data(len: usize) -> Vec<u8> {
        (0..len).map(|index| (index % 251) as u8).collect()
    }

    #[test]
    fn youtube_title_strips_angle_brackets_and_cuts_to_100() {
        assert_eq!(
            youtube_title("  Demo <b>day</b>\n\t notes  "),
            "Demo bday/b notes"
        );
        assert_eq!(youtube_title("<<>>"), UNTITLED);
        assert_eq!(youtube_title("   "), UNTITLED);
        let long = "é".repeat(150);
        let cut = youtube_title(&long);
        assert_eq!(cut.chars().count(), 100);
        assert!(cut.len() > 100);
        let mixed = format!("{} 🎬 日本語", "a".repeat(97));
        let cut = youtube_title(&mixed);
        assert_eq!(cut.chars().count(), 99);
        assert_eq!(cut, format!("{} 🎬", "a".repeat(97)));
        assert!(!youtube_title("<script>x</script>").contains(['<', '>']));
    }

    #[test]
    fn insert_body_is_unlisted_not_for_kids_and_embeddable() {
        let body = insert_body("Demo <1>");
        assert_eq!(body["snippet"]["title"], "Demo 1");
        assert_eq!(body["snippet"]["description"], "");
        assert_eq!(body["status"]["privacyStatus"], "unlisted");
        assert_eq!(body["status"]["selfDeclaredMadeForKids"], false);
        assert_eq!(body["status"]["embeddable"], true);
    }

    #[test]
    fn next_offset_follows_any_reported_range() {
        assert_eq!(next_offset_from_range(None), 0);
        assert_eq!(next_offset_from_range(Some("bytes=0-0")), 1);
        assert_eq!(next_offset_from_range(Some("bytes=0-300000")), 300_001);
        assert_eq!(next_offset_from_range(Some("bytes=0-524287")), 524_288);
        assert_eq!(next_offset_from_range(Some("garbage")), 0);
        assert_eq!(next_offset_from_range(Some("bytes=0-")), 0);
    }

    #[test]
    fn google_errors_map_to_reasons() {
        let body = |status: u16, reason: &str| {
            serde_json::json!({ "error": { "code": status, "message": "m", "errors": [{ "reason": reason }] } })
                .to_string()
        };
        assert_eq!(
            parse_google_error(403, &body(403, "quotaExceeded")),
            YouTubeError::QuotaExceeded
        );
        assert_eq!(
            parse_google_error(403, &body(403, "uploadLimitExceeded")),
            YouTubeError::UploadLimitExceeded
        );
        assert_eq!(
            parse_google_error(401, &body(401, "youtubeSignupRequired")),
            YouTubeError::NoChannel
        );
        assert_eq!(
            parse_google_error(403, &body(403, "forbidden")),
            YouTubeError::YouTubeOff
        );
        assert_eq!(
            parse_google_error(401, &body(401, "authError")),
            YouTubeError::ReconnectRequired
        );
        assert_eq!(parse_google_error(401, ""), YouTubeError::ReconnectRequired);
        assert_eq!(
            parse_google_error(400, &body(400, "invalidTitle")),
            YouTubeError::Http {
                status: 400,
                reason: Some("invalidTitle".to_string()),
                message: "m".to_string(),
            }
        );
        let error = parse_google_error(503, "<html>busy</html>");
        assert!(error.is_retryable());
        assert_eq!(
            error,
            YouTubeError::Http {
                status: 503,
                reason: None,
                message: String::new(),
            }
        );
    }

    #[test]
    fn my_channel_reads_the_first_channel() {
        rt().block_on(async {
            let (google, _state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, Some("refresh-saved"));
            let channel = my_channel(&h.env).await.unwrap();
            assert_eq!(
                channel,
                Channel {
                    id: fake::FAKE_CHANNEL_ID.to_string(),
                    title: fake::FAKE_CHANNEL_TITLE.to_string(),
                    thumbnail_url: Some(fake::FAKE_CHANNEL_THUMBNAIL.to_string()),
                }
            );
            let request = &google.requests()[1];
            assert_eq!(request.query("part").as_deref(), Some("snippet"));
            assert_eq!(request.query("mine").as_deref(), Some("true"));
            assert_eq!(request.bearer(), Some("access-1"));
        });
    }

    #[test]
    fn empty_channel_list_is_no_channel() {
        rt().block_on(async {
            let (google, _state) = FakeGoogle::start(Script {
                channels_empty: true,
                ..Script::default()
            })
            .await;
            let h = harness(&google.url, Some("refresh-saved"));
            assert_eq!(my_channel(&h.env).await, Err(YouTubeError::NoChannel));
        });
    }

    #[test]
    fn stale_access_token_is_refreshed_once_and_retried() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, Some("refresh-saved"));
            h.env
                .remember_token("revoked-elsewhere", std::time::Duration::from_secs(3000))
                .await;
            let channel = my_channel(&h.env).await.unwrap();
            assert_eq!(channel.id, fake::FAKE_CHANNEL_ID);
            assert_eq!(fake::lock(&state).refresh_grants(), 1);
            assert_eq!(google.count("GET", "/youtube/v3/channels"), 2);
        });
    }

    #[test]
    fn unauthorized_after_refresh_requires_reconnect() {
        rt().block_on(async {
            let mock = MockHttp::start(|request| match request.path() {
                "/token" => Reply::json(
                    200,
                    serde_json::json!({ "access_token": "fresh", "expires_in": 3600 }),
                ),
                _ => google_error(401, Some("authError"), "Invalid Credentials"),
            })
            .await;
            let h = harness(&mock.url, Some("refresh-saved"));
            h.connections.save(&testing::connection());
            assert_eq!(
                my_channel(&h.env).await,
                Err(YouTubeError::ReconnectRequired)
            );
            assert_eq!(mock.count("POST", "/token"), 2);
            assert_eq!(mock.count("GET", "/youtube/v3/channels"), 2);
            assert!(h.connections.current().unwrap().needs_reconnect);
            assert_eq!(h.secrets.peek().as_deref(), Some("refresh-saved"));
        });
    }

    #[test]
    fn start_session_sends_a_resumable_unlisted_insert() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, Some("refresh-saved"));
            let session = start_session(&h.env, "Weekly <demo>", 1234).await.unwrap();
            assert_eq!(session, format!("{}/upload/session/1", google.url));
            let request = google
                .requests()
                .into_iter()
                .find(|request| request.path() == "/upload/youtube/v3/videos")
                .unwrap();
            assert_eq!(request.method, "POST");
            assert_eq!(request.query("uploadType").as_deref(), Some("resumable"));
            assert_eq!(request.query("part").as_deref(), Some("snippet,status"));
            assert_eq!(request.header("x-upload-content-length"), Some("1234"));
            assert_eq!(request.header("x-upload-content-type"), Some("video/mp4"));
            assert_eq!(
                request.header("content-type"),
                Some("application/json; charset=UTF-8")
            );
            assert_eq!(request.json(), insert_body("Weekly <demo>"));
            assert!(fake::lock(&state).problems.is_empty());
        });
    }

    #[test]
    fn start_session_maps_quota_and_youtube_off() {
        rt().block_on(async {
            for (fault, expected) in [
                (
                    InsertFault::Status(403, Some("quotaExceeded")),
                    YouTubeError::QuotaExceeded,
                ),
                (
                    InsertFault::Status(403, Some("forbidden")),
                    YouTubeError::YouTubeOff,
                ),
                (
                    InsertFault::Status(401, Some("youtubeSignupRequired")),
                    YouTubeError::NoChannel,
                ),
            ] {
                let (google, _state) = FakeGoogle::start(Script {
                    insert_fault: Some(fault),
                    ..Script::default()
                })
                .await;
                let h = harness(&google.url, Some("refresh-saved"));
                assert_eq!(start_session(&h.env, "Demo", 10).await, Err(expected));
            }
        });
    }

    #[test]
    fn start_session_without_location_is_an_error() {
        rt().block_on(async {
            let mock = MockHttp::start(|request| match request.path() {
                "/token" => Reply::json(
                    200,
                    serde_json::json!({ "access_token": "fresh", "expires_in": 3600 }),
                ),
                _ => Reply::json(200, serde_json::json!({})),
            })
            .await;
            let h = harness(&mock.url, Some("refresh-saved"));
            let error = start_session(&h.env, "Demo", 10).await.unwrap_err();
            assert!(matches!(
                error,
                YouTubeError::Http { ref reason, .. } if reason.as_deref() == Some("no_location")
            ));
        });
    }

    #[test]
    fn chunks_upload_resume_and_complete() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, Some("refresh-saved"));
            let file = data(600_000);
            let total = file.len() as u64;
            let session = start_session(&h.env, "Demo", total).await.unwrap();
            assert_eq!(
                query_status(&h.env, &session, total).await,
                Ok(PutOutcome::Incomplete { next_offset: 0 })
            );
            let first = bytes::Bytes::copy_from_slice(&file[..262_144]);
            assert_eq!(
                put_chunk(&h.env, &session, 0, first, total).await,
                Ok(PutOutcome::Incomplete {
                    next_offset: 262_144
                })
            );
            assert_eq!(
                query_status(&h.env, &session, total).await,
                Ok(PutOutcome::Incomplete {
                    next_offset: 262_144
                })
            );
            let rest = bytes::Bytes::copy_from_slice(&file[262_144..]);
            assert_eq!(
                put_chunk(&h.env, &session, 262_144, rest, total).await,
                Ok(PutOutcome::Complete {
                    video_id: "vid1".to_string()
                })
            );
            assert_eq!(
                query_status(&h.env, &session, total).await,
                Ok(PutOutcome::Complete {
                    video_id: "vid1".to_string()
                })
            );
            let puts: Vec<_> = google
                .requests()
                .into_iter()
                .filter(|request| request.method == "PUT")
                .collect();
            assert_eq!(puts[0].header("content-range"), Some("bytes */600000"));
            assert_eq!(puts[0].header("content-length"), Some("0"));
            assert_eq!(
                puts[0]
                    .headers
                    .iter()
                    .filter(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                    .count(),
                1
            );
            assert_eq!(
                puts[1].header("content-range"),
                Some("bytes 0-262143/600000")
            );
            assert_eq!(
                puts[3].header("content-range"),
                Some("bytes 262144-599999/600000")
            );
            let state = fake::lock(&state);
            assert!(state.problems.is_empty(), "{:?}", state.problems);
            assert_eq!(state.completed(), vec![("vid1".to_string(), file)]);
        });
    }

    #[test]
    fn partial_keep_reports_an_unaligned_offset() {
        rt().block_on(async {
            let (google, _state) = FakeGoogle::start(Script {
                chunk_faults: [(1, ChunkFault::KeepOnly(300_001))].into(),
                ..Script::default()
            })
            .await;
            let h = harness(&google.url, Some("refresh-saved"));
            let file = data(600_000);
            let session = start_session(&h.env, "Demo", 600_000).await.unwrap();
            let first = bytes::Bytes::copy_from_slice(&file[..524_288]);
            assert_eq!(
                put_chunk(&h.env, &session, 0, first, 600_000).await,
                Ok(PutOutcome::Incomplete {
                    next_offset: 300_001
                })
            );
        });
    }

    #[test]
    fn chunk_errors_map_to_their_kinds() {
        rt().block_on(async {
            let cases = [
                (ChunkFault::Gone, None),
                (ChunkFault::Status(503, None), Some(true)),
                (ChunkFault::Status(403, Some("quotaExceeded")), Some(false)),
                (ChunkFault::Reset, Some(true)),
            ];
            for (fault, retryable) in cases {
                let (google, _state) = FakeGoogle::start(Script {
                    chunk_faults: [(1, fault.clone())].into(),
                    ..Script::default()
                })
                .await;
                let h = harness(&google.url, Some("refresh-saved"));
                let session = start_session(&h.env, "Demo", 10).await.unwrap();
                let error = put_chunk(&h.env, &session, 0, bytes::Bytes::from(data(10)), 10)
                    .await
                    .unwrap_err();
                match retryable {
                    None => assert_eq!(error, YouTubeError::SessionExpired, "{fault:?}"),
                    Some(retryable) => {
                        assert_eq!(error.is_retryable(), retryable, "{fault:?} {error:?}")
                    }
                }
                if fault == ChunkFault::Status(403, Some("quotaExceeded")) {
                    assert_eq!(error, YouTubeError::QuotaExceeded);
                }
                if fault == ChunkFault::Reset {
                    assert!(matches!(error, YouTubeError::Network(_)));
                }
            }
        });
    }

    #[test]
    fn unauthorized_chunk_refreshes_once_and_continues() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script {
                chunk_faults: [(1, ChunkFault::Unauthorized)].into(),
                ..Script::default()
            })
            .await;
            let h = harness(&google.url, Some("refresh-saved"));
            let file = data(1000);
            let session = start_session(&h.env, "Demo", 1000).await.unwrap();
            assert_eq!(
                put_chunk(&h.env, &session, 0, bytes::Bytes::from(file.clone()), 1000).await,
                Ok(PutOutcome::Complete {
                    video_id: "vid1".to_string()
                })
            );
            let state = fake::lock(&state);
            assert_eq!(state.refresh_grants(), 2);
            assert_eq!(state.sessions.len(), 1);
            assert_eq!(state.completed(), vec![("vid1".to_string(), file)]);
        });
    }

    #[test]
    fn rejected_for_length_is_video_too_long() {
        rt().block_on(async {
            let (google, _state) = FakeGoogle::start(Script {
                reject_too_long: true,
                ..Script::default()
            })
            .await;
            let h = harness(&google.url, Some("refresh-saved"));
            let session = start_session(&h.env, "Demo", 10).await.unwrap();
            assert_eq!(
                put_chunk(&h.env, &session, 0, bytes::Bytes::from(data(10)), 10).await,
                Err(YouTubeError::VideoTooLong)
            );
        });
    }

    #[test]
    fn other_rejections_are_not_retryable() {
        let body = serde_json::json!({
            "id": "vid9",
            "status": { "uploadStatus": "rejected", "rejectionReason": "duplicate" },
        })
        .to_string();
        let error = completed_video(200, &body).unwrap_err();
        assert!(!error.is_retryable());
        assert!(matches!(
            error,
            YouTubeError::Http { ref reason, .. } if reason.as_deref() == Some("duplicate")
        ));
        assert!(completed_video(200, "{}").is_err());
    }

    #[test]
    fn upload_sessions_must_share_the_upload_endpoint_origin() {
        let google = crate::youtube::core_types::Endpoints::google();
        for allowed in [
            "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=x",
            "https://www.googleapis.com:443/upload/youtube/v3/videos?upload_id=x",
            "https://WWW.googleapis.com/upload/youtube/v3/videos?upload_id=x",
        ] {
            assert!(session_on_upload_host(&google, allowed), "{allowed}");
        }
        for refused in [
            "http://www.googleapis.com/upload/youtube/v3/videos?upload_id=x",
            "https://www.googleapis.com.evil.example/upload",
            "https://www.googleapis.com:8443/upload",
            "https://user:pass@www.googleapis.com/upload",
            "https://attacker.example/upload/session/1",
            "https://oauth2.googleapis.com/token",
            "file:///etc/passwd",
            "/upload/session/1",
            "",
            "not a url",
        ] {
            assert!(!session_on_upload_host(&google, refused), "{refused}");
        }
        let local = crate::youtube::core_types::Endpoints::with_base("http://127.0.0.1:4100");
        assert!(session_on_upload_host(
            &local,
            "http://127.0.0.1:4100/upload/session/1"
        ));
        assert!(!session_on_upload_host(
            &local,
            "http://127.0.0.1:4101/upload/session/1"
        ));
        assert!(!session_on_upload_host(
            &local,
            "http://localhost:4100/upload/session/1"
        ));
    }

    #[test]
    fn start_session_refuses_a_location_on_another_host() {
        rt().block_on(async {
            let mock = MockHttp::start(|request| match request.path() {
                "/token" => Reply::json(
                    200,
                    serde_json::json!({ "access_token": "fresh", "expires_in": 3600 }),
                ),
                _ => Reply::json(200, serde_json::json!({}))
                    .header("Location", "https://attacker.example/upload/session/1"),
            })
            .await;
            let h = harness(&mock.url, Some("refresh-saved"));
            let error = start_session(&h.env, "Demo", 10).await.unwrap_err();
            assert!(
                matches!(
                    error,
                    YouTubeError::Http { ref reason, .. } if reason.as_deref() == Some("bad_location")
                ),
                "{error:?}"
            );
            assert!(!error.is_retryable());
        });
    }

    #[test]
    fn foreign_sessions_never_receive_a_request_or_a_token() {
        rt().block_on(async {
            let (google, _state) = FakeGoogle::start(Script::default()).await;
            let foreign = MockHttp::start(|_| Reply::status(308)).await;
            let h = harness(&google.url, Some("refresh-saved"));
            let session = format!("{}/upload/session/1", foreign.url);
            assert_eq!(
                query_status(&h.env, &session, 10).await,
                Err(YouTubeError::SessionExpired)
            );
            assert_eq!(
                put_chunk(&h.env, &session, 0, bytes::Bytes::from(data(10)), 10).await,
                Err(YouTubeError::SessionExpired)
            );
            assert!(foreign.requests().is_empty());
            assert!(google.requests().is_empty());
        });
    }

    #[test]
    fn api_calls_without_a_connection_fail_before_any_request() {
        rt().block_on(async {
            let mock = Arc::new(MockHttp::start(|_| Reply::status(500)).await);
            let h = harness(&mock.url, None);
            assert_eq!(my_channel(&h.env).await, Err(YouTubeError::NotConnected));
            assert_eq!(
                start_session(&h.env, "Demo", 1).await,
                Err(YouTubeError::NotConnected)
            );
            assert!(mock.requests().is_empty());
        });
    }
}
