use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard},
};

use base64::Engine as _;
use serde_json::{Value, json};

use crate::loom_mock::{MockHttp, Reply, Request};

pub const FAKE_EMAIL: &str = "ana@cosmoxyn.com";
pub const FAKE_CHANNEL_ID: &str = "UCfakechannel000000000001";
pub const FAKE_CHANNEL_TITLE: &str = "Ana Rao";
pub const FAKE_CHANNEL_THUMBNAIL: &str = "https://yt3.example.invalid/ana.jpg";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChunkFault {
    Reset,
    AcceptThenReset,
    Status(u16, Option<&'static str>),
    KeepOnly(u64),
    Unauthorized,
    Gone,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InsertFault {
    Status(u16, Option<&'static str>),
    Unauthorized,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TokenFault {
    InvalidGrant,
    NoRefreshToken,
    Status(u16),
}

#[derive(Debug, Clone)]
pub struct Script {
    pub chunk_faults: HashMap<usize, ChunkFault>,
    pub insert_fault: Option<InsertFault>,
    pub token_fault: Option<TokenFault>,
    pub channels_empty: bool,
    pub reject_too_long: bool,
    pub expires_in: u64,
}

impl Default for Script {
    fn default() -> Self {
        Self {
            chunk_faults: HashMap::new(),
            insert_fault: None,
            token_fault: None,
            channels_empty: false,
            reject_too_long: false,
            expires_in: 3599,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct Session {
    pub insert: Value,
    pub declared_size: Option<u64>,
    pub bytes: Vec<u8>,
    pub video_id: Option<String>,
    pub gone: bool,
}

#[derive(Debug, Default)]
pub struct FakeState {
    pub script: Script,
    pub token_requests: Vec<HashMap<String, String>>,
    pub revoked: Vec<String>,
    pub access_tokens: Vec<String>,
    pub sessions: Vec<Session>,
    pub data_puts: usize,
    pub problems: Vec<String>,
}

impl FakeState {
    pub fn refresh_grants(&self) -> usize {
        self.token_requests
            .iter()
            .filter(|form| form.get("grant_type").map(String::as_str) == Some("refresh_token"))
            .count()
    }

    pub fn completed(&self) -> Vec<(String, Vec<u8>)> {
        self.sessions
            .iter()
            .filter_map(|session| {
                session
                    .video_id
                    .clone()
                    .map(|id| (id, session.bytes.clone()))
            })
            .collect()
    }
}

pub struct FakeGoogle;

impl FakeGoogle {
    pub async fn start(script: Script) -> (MockHttp, Arc<Mutex<FakeState>>) {
        let state = Arc::new(Mutex::new(FakeState {
            script,
            ..FakeState::default()
        }));
        let shared = state.clone();
        let mock = MockHttp::start(move |request| google(&mut lock(&shared), request)).await;
        (mock, state)
    }
}

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

pub fn id_token(email: &str) -> String {
    let encode = |value: Value| {
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(value.to_string().as_bytes())
    };
    format!(
        "{}.{}.fake-signature",
        encode(json!({ "alg": "RS256", "typ": "JWT" })),
        encode(json!({ "email": email, "email_verified": true }))
    )
}

pub fn google_error(status: u16, reason: Option<&str>, message: &str) -> Reply {
    let errors = reason
        .map(|reason| vec![json!({ "reason": reason, "message": message, "domain": "youtube" })])
        .unwrap_or_default();
    Reply::json(
        status,
        json!({ "error": { "code": status, "message": message, "errors": errors } }),
    )
}

fn base_url(request: &Request) -> String {
    format!("http://{}", request.header("host").unwrap_or("127.0.0.1"))
}

fn google(state: &mut FakeState, request: &Request) -> Reply {
    let path = request.path().to_string();
    match (request.method.as_str(), path.as_str()) {
        ("POST", "/token") => token(state, request),
        ("POST", "/revoke") => {
            if let Some(token) = request.form().remove("token") {
                state.revoked.push(token);
            }
            Reply::status(200)
        }
        ("GET", "/youtube/v3/channels") => channels(state, request),
        ("POST", "/upload/youtube/v3/videos") => insert(state, request),
        ("PUT", session) if session.starts_with("/upload/session/") => {
            let index = session["/upload/session/".len()..]
                .parse::<usize>()
                .ok()
                .and_then(|n| n.checked_sub(1));
            match index {
                Some(index) if index < state.sessions.len() => put(state, index, request),
                _ => google_error(404, Some("notFound"), "Unknown upload session"),
            }
        }
        _ => Reply::status(404),
    }
}

fn token(state: &mut FakeState, request: &Request) -> Reply {
    let form = request.form();
    state.token_requests.push(form.clone());
    match state.script.token_fault {
        Some(TokenFault::InvalidGrant) => {
            return Reply::json(
                400,
                json!({ "error": "invalid_grant", "error_description": "Token has been expired or revoked." }),
            );
        }
        Some(TokenFault::Status(status)) => {
            return Reply::json(status, json!({ "error": "backend_error" }));
        }
        _ => {}
    }
    let grant = form.get("grant_type").map(String::as_str);
    if !matches!(grant, Some("authorization_code" | "refresh_token")) {
        return Reply::json(400, json!({ "error": "unsupported_grant_type" }));
    }
    if grant == Some("refresh_token")
        && form
            .get("refresh_token")
            .is_some_and(|token| state.revoked.contains(token))
    {
        return Reply::json(400, json!({ "error": "invalid_grant" }));
    }
    let access_token = format!("access-{}", state.access_tokens.len() + 1);
    state.access_tokens.push(access_token.clone());
    let mut body = json!({
        "access_token": access_token,
        "expires_in": state.script.expires_in,
        "token_type": "Bearer",
        "scope": "openid email https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
    });
    if grant == Some("authorization_code") {
        if state.script.token_fault != Some(TokenFault::NoRefreshToken) {
            body["refresh_token"] = json!(format!("refresh-{}", state.token_requests.len()));
        }
        body["id_token"] = json!(id_token(FAKE_EMAIL));
    }
    Reply::json(200, body)
}

fn authorized(state: &FakeState, request: &Request) -> bool {
    request
        .bearer()
        .is_some_and(|token| state.access_tokens.iter().any(|issued| issued == token))
}

fn unauthorized() -> Reply {
    google_error(401, Some("authError"), "Invalid Credentials")
}

fn channels(state: &FakeState, request: &Request) -> Reply {
    if !authorized(state, request) {
        return unauthorized();
    }
    if state.script.channels_empty {
        return Reply::json(
            200,
            json!({ "kind": "youtube#channelListResponse", "items": [] }),
        );
    }
    Reply::json(
        200,
        json!({
            "kind": "youtube#channelListResponse",
            "items": [{
                "id": FAKE_CHANNEL_ID,
                "snippet": {
                    "title": FAKE_CHANNEL_TITLE,
                    "thumbnails": { "default": { "url": FAKE_CHANNEL_THUMBNAIL } },
                },
            }],
        }),
    )
}

fn insert(state: &mut FakeState, request: &Request) -> Reply {
    match &state.script.insert_fault {
        Some(InsertFault::Status(status, reason)) => {
            return google_error(*status, *reason, "Insert refused by script");
        }
        Some(InsertFault::Unauthorized) => return unauthorized(),
        None => {}
    }
    if !authorized(state, request) {
        return unauthorized();
    }
    if request.query("uploadType").as_deref() != Some("resumable") {
        state.problems.push(format!(
            "insert without uploadType=resumable: {}",
            request.target
        ));
    }
    state.sessions.push(Session {
        insert: request.json(),
        declared_size: request
            .header("x-upload-content-length")
            .and_then(|size| size.parse().ok()),
        ..Session::default()
    });
    let location = format!(
        "{}/upload/session/{}",
        base_url(request),
        state.sessions.len()
    );
    Reply::json(200, json!({})).header("Location", &location)
}

enum ContentRange {
    Query { total: u64 },
    Bytes { start: u64, end: u64, total: u64 },
}

fn parse_content_range(value: &str) -> Option<ContentRange> {
    let rest = value.strip_prefix("bytes ")?;
    let (range, total) = rest.split_once('/')?;
    let total = total.parse().ok()?;
    if range == "*" {
        return Some(ContentRange::Query { total });
    }
    let (start, end) = range.split_once('-')?;
    Some(ContentRange::Bytes {
        start: start.parse().ok()?,
        end: end.parse().ok()?,
        total,
    })
}

fn put(state: &mut FakeState, index: usize, request: &Request) -> Reply {
    if state.sessions[index].gone {
        return google_error(404, Some("notFound"), "Upload session expired");
    }
    let Some(range) = request
        .header("content-range")
        .and_then(parse_content_range)
    else {
        state.problems.push(format!(
            "PUT without a valid Content-Range: {:?}",
            request.headers
        ));
        return google_error(400, Some("badContent"), "Missing Content-Range");
    };
    let total = match range {
        ContentRange::Query { total } | ContentRange::Bytes { total, .. } => total,
    };
    if state.sessions[index]
        .declared_size
        .is_some_and(|declared| declared != total)
    {
        state.problems.push(format!(
            "session {} declared {:?} bytes but Content-Range says {total}",
            index + 1,
            state.sessions[index].declared_size
        ));
    }
    let ContentRange::Bytes { start, end, .. } = range else {
        return progress(state, index, total);
    };
    state.data_puts += 1;
    let fault = state.script.chunk_faults.remove(&state.data_puts);
    match fault {
        Some(ChunkFault::Reset) => return Reply::Reset,
        Some(ChunkFault::Status(status, reason)) => {
            return google_error(status, reason, "Chunk refused by script");
        }
        Some(ChunkFault::Unauthorized) => return unauthorized(),
        Some(ChunkFault::Gone) => {
            state.sessions[index].gone = true;
            return google_error(404, Some("notFound"), "Upload session expired");
        }
        Some(ChunkFault::KeepOnly(_) | ChunkFault::AcceptThenReset) | None => {}
    }
    if !authorized(state, request) {
        return unauthorized();
    }
    let length = request.body.len() as u64;
    if end < start || end - start + 1 != length || end >= total {
        state.problems.push(format!(
            "Content-Range bytes {start}-{end}/{total} does not match a {length}-byte body"
        ));
        return google_error(400, Some("badContent"), "Content-Range mismatch");
    }
    let received = state.sessions[index].bytes.len() as u64;
    if start > received {
        state.problems.push(format!(
            "PUT starts at {start} but only {received} bytes were received"
        ));
        return google_error(400, Some("badContent"), "Gap in upload");
    }
    let session = &mut state.sessions[index];
    session.bytes.truncate(start as usize);
    session.bytes.extend_from_slice(&request.body);
    if let Some(ChunkFault::KeepOnly(keep)) = fault {
        session.bytes.truncate(keep as usize);
    }
    let reply = progress(state, index, total);
    if fault == Some(ChunkFault::AcceptThenReset) {
        return Reply::Reset;
    }
    reply
}

fn progress(state: &mut FakeState, index: usize, total: u64) -> Reply {
    let reject = state.script.reject_too_long;
    let session = &mut state.sessions[index];
    let received = session.bytes.len() as u64;
    if received < total {
        return match received {
            0 => Reply::status(308),
            _ => Reply::status(308).header("Range", &format!("bytes=0-{}", received - 1)),
        };
    }
    let video_id = session
        .video_id
        .get_or_insert_with(|| format!("vid{}", index + 1))
        .clone();
    let status = if reject {
        json!({ "uploadStatus": "rejected", "rejectionReason": "length" })
    } else {
        json!({ "uploadStatus": "uploaded" })
    };
    Reply::json(
        200,
        json!({
            "kind": "youtube#video",
            "id": video_id,
            "snippet": session.insert.get("snippet").cloned().unwrap_or(Value::Null),
            "status": status,
        }),
    )
}

#[derive(Debug, Default)]
pub struct FakeServerState {
    pub api_key: String,
    pub fail_with: Option<u16>,
    pub posts: Vec<Value>,
    pub records: Vec<(String, String)>,
}

pub struct FakeServer;

impl FakeServer {
    pub async fn start(api_key: &str) -> (MockHttp, Arc<Mutex<FakeServerState>>) {
        let state = Arc::new(Mutex::new(FakeServerState {
            api_key: api_key.into(),
            ..FakeServerState::default()
        }));
        let shared = state.clone();
        let mock = MockHttp::start(move |request| loom_server(&mut lock(&shared), request)).await;
        (mock, state)
    }
}

const VIDEO_FIXTURE: &str = include_str!("../../../../loom-server/contract/fixtures/video.json");

fn loom_server(state: &mut FakeServerState, request: &Request) -> Reply {
    if let Some(status) = state.fail_with {
        let error = match status {
            401 => "unauthorized",
            502..=504 => "unavailable",
            _ => "internal",
        };
        return Reply::json(status, json!({ "error": error }));
    }
    if request.bearer() != Some(state.api_key.as_str()) {
        return Reply::json(401, json!({ "error": "unauthorized" }));
    }
    match (request.method.as_str(), request.path()) {
        ("POST", "/api/videos") => create_video(state, request),
        ("GET", "/api/me") => Reply::json(
            200,
            json!({ "id": "u1", "name": "Ana", "email": "ana@cosmoxyn.com", "imageUrl": null }),
        ),
        _ => Reply::json(404, json!({ "error": "not_found" })),
    }
}

fn create_video(state: &mut FakeServerState, request: &Request) -> Reply {
    let body = request.json();
    state.posts.push(body.clone());
    let Some(youtube_id) = body.get("youtubeVideoId").and_then(Value::as_str) else {
        return Reply::json(
            400,
            json!({ "error": "invalid_request", "field": "youtubeVideoId" }),
        );
    };
    let (status, watch_id) = match state.records.iter().find(|(id, _)| id == youtube_id) {
        Some((_, watch_id)) => (200, watch_id.clone()),
        None => {
            let watch_id = format!("w{}", state.records.len() + 1);
            state.records.push((youtube_id.into(), watch_id.clone()));
            (201, watch_id)
        }
    };
    let mut video: Value = serde_json::from_str(VIDEO_FIXTURE).unwrap_or(Value::Null);
    video["id"] = json!(watch_id);
    video["watchUrl"] = json!(format!("{}/v/{watch_id}", base_url(request)));
    video["youtubeVideoId"] = json!(youtube_id);
    for field in [
        "title",
        "durationSec",
        "channelId",
        "channelTitle",
        "recordedAt",
    ] {
        video[field] = body.get(field).cloned().unwrap_or(Value::Null);
    }
    video["hasTranscript"] = json!(body.get("transcriptSegments").is_some());
    video["commentCount"] = json!(0);
    Reply::json(status, video)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::loom_mock::rt;

    fn client() -> reqwest::Client {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .unwrap()
    }

    async fn exchange(client: &reqwest::Client, url: &str) -> Value {
        client
            .post(format!("{url}/token"))
            .form(&[
                ("grant_type", "authorization_code"),
                ("code", "c"),
                ("code_verifier", "v"),
            ])
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap()
    }

    async fn start_session(client: &reqwest::Client, url: &str, token: &str, size: u64) -> String {
        let response = client
            .post(format!(
                "{url}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status"
            ))
            .bearer_auth(token)
            .header("X-Upload-Content-Length", size.to_string())
            .header("X-Upload-Content-Type", "video/mp4")
            .json(&json!({ "snippet": { "title": "Demo" }, "status": { "privacyStatus": "unlisted" } }))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        response.headers()["location"].to_str().unwrap().to_string()
    }

    async fn put_range(
        client: &reqwest::Client,
        session: &str,
        token: &str,
        data: &[u8],
        start: usize,
        len: usize,
    ) -> Result<reqwest::Response, reqwest::Error> {
        client
            .put(session)
            .bearer_auth(token)
            .header(
                "Content-Range",
                format!("bytes {start}-{}/{}", start + len - 1, data.len()),
            )
            .body(data[start..start + len].to_vec())
            .send()
            .await
    }

    async fn query(
        client: &reqwest::Client,
        session: &str,
        token: &str,
        total: usize,
    ) -> reqwest::Response {
        client
            .put(session)
            .bearer_auth(token)
            .header("Content-Range", format!("bytes */{total}"))
            .send()
            .await
            .unwrap()
    }

    fn range(response: &reqwest::Response) -> Option<String> {
        response
            .headers()
            .get("range")
            .map(|value| value.to_str().unwrap().to_string())
    }

    #[test]
    fn token_endpoint_exchanges_codes_refreshes_and_revokes() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let client = client();

            let tokens = exchange(&client, &google.url).await;
            assert_eq!(tokens["access_token"], "access-1");
            assert_eq!(tokens["refresh_token"], "refresh-1");
            assert_eq!(tokens["expires_in"], 3599);
            let id_token = tokens["id_token"].as_str().unwrap();
            let payload = id_token.split('.').nth(1).unwrap();
            let claims: Value = serde_json::from_slice(
                &base64::engine::general_purpose::URL_SAFE_NO_PAD
                    .decode(payload)
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(claims["email"], FAKE_EMAIL);

            let refreshed: Value = client
                .post(format!("{}/token", google.url))
                .form(&[
                    ("grant_type", "refresh_token"),
                    ("refresh_token", "refresh-1"),
                ])
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(refreshed["access_token"], "access-2");
            assert!(refreshed.get("refresh_token").is_none());

            let revoke = client
                .post(format!("{}/revoke", google.url))
                .form(&[("token", "refresh-1")])
                .send()
                .await
                .unwrap();
            assert_eq!(revoke.status(), 200);
            let after_revoke = client
                .post(format!("{}/token", google.url))
                .form(&[
                    ("grant_type", "refresh_token"),
                    ("refresh_token", "refresh-1"),
                ])
                .send()
                .await
                .unwrap();
            assert_eq!(after_revoke.status(), 400);
            assert_eq!(
                after_revoke.json::<Value>().await.unwrap()["error"],
                "invalid_grant"
            );

            let unsupported = client
                .post(format!("{}/token", google.url))
                .form(&[("grant_type", "password")])
                .send()
                .await
                .unwrap();
            assert_eq!(unsupported.status(), 400);

            let state = lock(&state);
            assert_eq!(state.token_requests[0]["code_verifier"], "v");
            assert_eq!(state.refresh_grants(), 2);
            assert_eq!(state.revoked, vec!["refresh-1".to_string()]);
            assert_eq!(google.count("POST", "/token"), 4);
        });
    }

    #[test]
    fn token_faults_are_scripted() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script {
                token_fault: Some(TokenFault::NoRefreshToken),
                expires_in: 1,
                ..Script::default()
            })
            .await;
            let client = client();
            let tokens = exchange(&client, &google.url).await;
            assert!(tokens.get("refresh_token").is_none());
            assert_eq!(tokens["expires_in"], 1);

            lock(&state).script.token_fault = Some(TokenFault::InvalidGrant);
            let refused = client
                .post(format!("{}/token", google.url))
                .form(&[("grant_type", "refresh_token"), ("refresh_token", "r")])
                .send()
                .await
                .unwrap();
            assert_eq!(refused.status(), 400);
            assert_eq!(
                refused.json::<Value>().await.unwrap()["error"],
                "invalid_grant"
            );

            lock(&state).script.token_fault = Some(TokenFault::Status(503));
            let down = client
                .post(format!("{}/token", google.url))
                .form(&[("grant_type", "refresh_token"), ("refresh_token", "r")])
                .send()
                .await
                .unwrap();
            assert_eq!(down.status(), 503);
        });
    }

    #[test]
    fn channels_need_an_issued_token_and_can_be_empty() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let client = client();
            let url = format!("{}/youtube/v3/channels?part=snippet&mine=true", google.url);

            let anonymous = client.get(&url).bearer_auth("forged").send().await.unwrap();
            assert_eq!(anonymous.status(), 401);
            let body: Value = anonymous.json().await.unwrap();
            assert_eq!(body["error"]["errors"][0]["reason"], "authError");

            let token = exchange(&client, &google.url).await["access_token"]
                .as_str()
                .unwrap()
                .to_string();
            let channels: Value = client
                .get(&url)
                .bearer_auth(&token)
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(channels["items"][0]["id"], FAKE_CHANNEL_ID);
            assert_eq!(channels["items"][0]["snippet"]["title"], FAKE_CHANNEL_TITLE);
            assert_eq!(
                channels["items"][0]["snippet"]["thumbnails"]["default"]["url"],
                FAKE_CHANNEL_THUMBNAIL
            );

            lock(&state).script.channels_empty = true;
            let empty: Value = client
                .get(&url)
                .bearer_auth(&token)
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(empty["items"], json!([]));
        });
    }

    #[test]
    fn resumable_upload_stores_chunks_answers_308_and_completes() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let client = client();
            let token = exchange(&client, &google.url).await["access_token"]
                .as_str()
                .unwrap()
                .to_string();
            let data: Vec<u8> = (0..1000u32).map(|n| (n % 251) as u8).collect();
            let session = start_session(&client, &google.url, &token, data.len() as u64).await;
            assert_eq!(session, format!("{}/upload/session/1", google.url));

            let fresh = query(&client, &session, &token, data.len()).await;
            assert_eq!(fresh.status(), 308);
            assert_eq!(range(&fresh), None);

            let first = put_range(&client, &session, &token, &data, 0, 400)
                .await
                .unwrap();
            assert_eq!(first.status(), 308);
            assert_eq!(range(&first).as_deref(), Some("bytes=0-399"));

            let status = query(&client, &session, &token, data.len()).await;
            assert_eq!(range(&status).as_deref(), Some("bytes=0-399"));

            let last = put_range(&client, &session, &token, &data, 400, 600)
                .await
                .unwrap();
            assert_eq!(last.status(), 200);
            let video: Value = last.json().await.unwrap();
            assert_eq!(video["id"], "vid1");
            assert_eq!(video["status"]["uploadStatus"], "uploaded");
            assert_eq!(video["snippet"]["title"], "Demo");

            let done = query(&client, &session, &token, data.len()).await;
            assert_eq!(done.status(), 200);

            let state = lock(&state);
            assert_eq!(state.completed(), vec![("vid1".to_string(), data.clone())]);
            assert_eq!(
                state.sessions[0].insert["status"]["privacyStatus"],
                "unlisted"
            );
            assert_eq!(state.sessions[0].declared_size, Some(1000));
            assert_eq!(state.data_puts, 2);
            assert!(state.problems.is_empty(), "{:?}", state.problems);
            assert_eq!(google.count("POST", "/upload/youtube/v3/videos"), 1);
            assert_eq!(google.body_bytes("PUT", "/upload/session/1"), 1000);
        });
    }

    #[test]
    fn chunk_faults_fire_on_their_put_number() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script {
                chunk_faults: HashMap::from([
                    (1, ChunkFault::KeepOnly(301)),
                    (2, ChunkFault::Reset),
                    (3, ChunkFault::Status(503, None)),
                    (4, ChunkFault::Unauthorized),
                    (5, ChunkFault::Status(403, Some("quotaExceeded"))),
                    (6, ChunkFault::Gone),
                ]),
                ..Script::default()
            })
            .await;
            let client = client();
            let token = exchange(&client, &google.url).await["access_token"]
                .as_str()
                .unwrap()
                .to_string();
            let data = vec![9u8; 1000];
            let session = start_session(&client, &google.url, &token, 1000).await;

            let kept = put_range(&client, &session, &token, &data, 0, 512)
                .await
                .unwrap();
            assert_eq!(kept.status(), 308);
            assert_eq!(range(&kept).as_deref(), Some("bytes=0-300"));

            assert!(
                put_range(&client, &session, &token, &data, 301, 512)
                    .await
                    .is_err()
            );
            let fresh = reqwest::Client::new();
            let after_reset = query(&fresh, &session, &token, 1000).await;
            assert_eq!(range(&after_reset).as_deref(), Some("bytes=0-300"));

            let unavailable = put_range(&fresh, &session, &token, &data, 301, 512)
                .await
                .unwrap();
            assert_eq!(unavailable.status(), 503);
            let unauthorized = put_range(&fresh, &session, &token, &data, 301, 512)
                .await
                .unwrap();
            assert_eq!(unauthorized.status(), 401);
            let quota = put_range(&fresh, &session, &token, &data, 301, 512)
                .await
                .unwrap();
            assert_eq!(quota.status(), 403);
            let body: Value = quota.json().await.unwrap();
            assert_eq!(body["error"]["errors"][0]["reason"], "quotaExceeded");
            let gone = put_range(&fresh, &session, &token, &data, 301, 512)
                .await
                .unwrap();
            assert_eq!(gone.status(), 404);
            assert_eq!(query(&fresh, &session, &token, 1000).await.status(), 404);

            let state = lock(&state);
            assert_eq!(state.sessions[0].bytes.len(), 301);
            assert!(state.script.chunk_faults.is_empty());
            assert!(state.problems.is_empty(), "{:?}", state.problems);
        });
    }

    #[test]
    fn accept_then_reset_keeps_the_bytes_and_drops_the_answer() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script {
                chunk_faults: HashMap::from([
                    (1, ChunkFault::AcceptThenReset),
                    (2, ChunkFault::AcceptThenReset),
                ]),
                ..Script::default()
            })
            .await;
            let client = client();
            let token = exchange(&client, &google.url).await["access_token"]
                .as_str()
                .unwrap()
                .to_string();
            let data: Vec<u8> = (0..1000u32).map(|index| (index % 251) as u8).collect();
            let session = start_session(&client, &google.url, &token, 1000).await;

            assert!(
                put_range(&client, &session, &token, &data, 0, 512)
                    .await
                    .is_err()
            );
            let fresh = reqwest::Client::new();
            let partial = query(&fresh, &session, &token, 1000).await;
            assert_eq!(partial.status(), 308);
            assert_eq!(range(&partial).as_deref(), Some("bytes=0-511"));

            assert!(
                put_range(&fresh, &session, &token, &data, 512, 488)
                    .await
                    .is_err()
            );
            let done = query(&reqwest::Client::new(), &session, &token, 1000).await;
            assert_eq!(done.status(), 200);
            let body: Value = done.json().await.unwrap();
            assert_eq!(body["id"], "vid1");

            let state = lock(&state);
            assert_eq!(state.completed(), vec![("vid1".to_string(), data)]);
            assert_eq!(state.sessions.len(), 1);
            assert!(state.problems.is_empty(), "{:?}", state.problems);
        });
    }

    #[test]
    fn insert_faults_rejections_and_protocol_problems_are_reported() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script {
                insert_fault: Some(InsertFault::Status(403, Some("uploadLimitExceeded"))),
                reject_too_long: true,
                ..Script::default()
            })
            .await;
            let client = client();
            let token = exchange(&client, &google.url).await["access_token"]
                .as_str()
                .unwrap()
                .to_string();
            let insert_url = format!(
                "{}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
                google.url
            );
            let refused = client
                .post(&insert_url)
                .bearer_auth(&token)
                .json(&json!({}))
                .send()
                .await
                .unwrap();
            assert_eq!(refused.status(), 403);
            let body: Value = refused.json().await.unwrap();
            assert_eq!(body["error"]["errors"][0]["reason"], "uploadLimitExceeded");

            lock(&state).script.insert_fault = Some(InsertFault::Unauthorized);
            let unauthorized = client
                .post(&insert_url)
                .bearer_auth(&token)
                .json(&json!({}))
                .send()
                .await
                .unwrap();
            assert_eq!(unauthorized.status(), 401);

            lock(&state).script.insert_fault = None;
            let no_token = client
                .post(&insert_url)
                .json(&json!({}))
                .send()
                .await
                .unwrap();
            assert_eq!(no_token.status(), 401);

            let data = vec![1u8; 10];
            let session = start_session(&client, &google.url, &token, 12).await;
            let mismatch = client
                .put(&session)
                .bearer_auth(&token)
                .header("Content-Range", "bytes 0-9/10")
                .body(vec![1u8; 4])
                .send()
                .await
                .unwrap();
            assert_eq!(mismatch.status(), 400);
            let gap = put_range(&client, &session, &token, &data, 5, 5)
                .await
                .unwrap();
            assert_eq!(gap.status(), 400);
            let missing_range = client
                .put(&session)
                .bearer_auth(&token)
                .body("x")
                .send()
                .await
                .unwrap();
            assert_eq!(missing_range.status(), 400);
            let unknown = client
                .put(format!("{}/upload/session/9", google.url))
                .bearer_auth(&token)
                .header("Content-Range", "bytes */10")
                .send()
                .await
                .unwrap();
            assert_eq!(unknown.status(), 404);

            let rejected: Value = put_range(&client, &session, &token, &data, 0, 10)
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(rejected["status"]["uploadStatus"], "rejected");
            assert_eq!(rejected["status"]["rejectionReason"], "length");

            let stranger = client
                .post(format!("{}/upload/youtube/v3/videos", google.url))
                .bearer_auth(&token)
                .json(&json!({}))
                .send()
                .await
                .unwrap();
            assert_eq!(stranger.status(), 200);
            assert_eq!(
                client
                    .get(format!("{}/other", google.url))
                    .send()
                    .await
                    .unwrap()
                    .status(),
                404
            );

            let problems = lock(&state).problems.clone();
            assert_eq!(problems.len(), 7, "{problems:?}");
            assert!(
                problems
                    .iter()
                    .any(|problem| problem.contains("does not match a 4-byte body"))
            );
            assert!(
                problems
                    .iter()
                    .any(|problem| problem.contains("starts at 5 but only 0"))
            );
            assert!(
                problems
                    .iter()
                    .any(|problem| problem.contains("without a valid Content-Range"))
            );
            assert!(
                problems
                    .iter()
                    .any(|problem| problem.contains("declared Some(12)"))
            );
            assert!(
                problems
                    .iter()
                    .any(|problem| problem.contains("uploadType=resumable"))
            );
        });
    }

    #[test]
    fn fake_server_mints_watch_links_idempotently_and_can_fail() {
        rt().block_on(async {
            let (server, state) = FakeServer::start("k").await;
            let client = client();
            let new_video = json!({
                "youtubeVideoId": "vid1",
                "link": "https://youtu.be/vid1",
                "title": "Demo ✨",
                "durationSec": 12,
                "channelId": FAKE_CHANNEL_ID,
                "channelTitle": FAKE_CHANNEL_TITLE,
                "transcriptSegments": [{ "startSec": 0.0, "endSec": 1.5, "text": "hi" }],
            });
            let post = || {
                client
                    .post(format!("{}/api/videos", server.url))
                    .bearer_auth("k")
                    .json(&new_video)
                    .send()
            };

            let created = post().await.unwrap();
            assert_eq!(created.status(), 201);
            let video: Value = created.json().await.unwrap();
            assert_eq!(video["id"], "w1");
            assert_eq!(video["watchUrl"], format!("{}/v/w1", server.url));
            assert_eq!(video["youtubeVideoId"], "vid1");
            assert_eq!(video["title"], "Demo ✨");
            assert_eq!(video["durationSec"], 12);
            assert_eq!(video["hasTranscript"], true);
            assert_eq!(video["isOwner"], true);
            assert_eq!(video["recordedAt"], Value::Null);

            let again = post().await.unwrap();
            assert_eq!(again.status(), 200);
            assert_eq!(again.json::<Value>().await.unwrap()["id"], "w1");

            let wrong_key = client
                .post(format!("{}/api/videos", server.url))
                .bearer_auth("other")
                .json(&new_video)
                .send()
                .await
                .unwrap();
            assert_eq!(wrong_key.status(), 401);
            let invalid = client
                .post(format!("{}/api/videos", server.url))
                .bearer_auth("k")
                .json(&json!({ "title": "x" }))
                .send()
                .await
                .unwrap();
            assert_eq!(invalid.status(), 400);
            let unknown = client
                .get(format!("{}/api/nope", server.url))
                .bearer_auth("k")
                .send()
                .await
                .unwrap();
            assert_eq!(unknown.status(), 404);

            for (status, error) in [
                (503, "unavailable"),
                (401, "unauthorized"),
                (500, "internal"),
            ] {
                lock(&state).fail_with = Some(status);
                let failed = post().await.unwrap();
                assert_eq!(failed.status(), status);
                assert_eq!(failed.json::<Value>().await.unwrap()["error"], error);
            }

            let state = lock(&state);
            assert_eq!(state.posts.len(), 3);
            assert_eq!(state.records, vec![("vid1".to_string(), "w1".to_string())]);
            assert_eq!(state.api_key, "k");
            assert_eq!(server.count("POST", "/api/videos"), 7);
        });
    }
}
