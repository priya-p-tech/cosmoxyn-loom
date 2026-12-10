use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use base64::Engine as _;
use serde_json::Value;
use sha2::Digest as _;

use super::{
    api,
    core_types::{ClientConfig, Connection, Endpoints, YouTubeEnv, YouTubeError},
};

pub(crate) const SCOPES: &str = "openid email https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly";
pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(15 * 60);

const MAX_TOKEN_LIFETIME: Duration = Duration::from_secs(24 * 60 * 60);
const MAX_CALLBACK_CONNECTIONS: usize = 8;
const CALLBACK_REQUEST_DEADLINE: Duration = Duration::from_secs(30);
const WAIT_SLICE: Duration = Duration::from_millis(100);

pub(crate) fn random_urlsafe(bytes: usize) -> Result<String, YouTubeError> {
    let mut buffer = vec![0u8; bytes];
    getrandom::fill(&mut buffer)
        .map_err(|_| YouTubeError::Io("no secure random source".to_string()))?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(buffer))
}

pub(crate) struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

pub(crate) fn pkce() -> Result<Pkce, YouTubeError> {
    let verifier = random_urlsafe(64)?;
    let challenge = pkce_challenge(&verifier);
    Ok(Pkce {
        verifier,
        challenge,
    })
}

pub(crate) fn pkce_challenge(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier))
}

pub(crate) fn authorization_url(
    endpoints: &Endpoints,
    client: &ClientConfig,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
    login_hint: Option<&str>,
) -> String {
    let mut params = vec![
        ("client_id", client.client_id.as_str()),
        ("redirect_uri", redirect_uri),
        ("response_type", "code"),
        ("scope", SCOPES),
        ("code_challenge", challenge),
        ("code_challenge_method", "S256"),
        ("state", state),
        ("access_type", "offline"),
        ("prompt", "consent select_account"),
        ("include_granted_scopes", "true"),
    ];
    if let Some(hint) = login_hint.filter(|hint| !hint.is_empty()) {
        params.push(("login_hint", hint));
    }
    match reqwest::Url::parse_with_params(&endpoints.auth, &params) {
        Ok(url) => url.into(),
        Err(_) => endpoints.auth.clone(),
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CallbackPages {
    pub connected: String,
    pub cancelled: String,
    pub invalid: String,
}

pub(crate) fn callback_page(heading: &str, body: &str) -> String {
    let heading = escape_html(heading);
    let body = escape_html(body);
    format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="referrer" content="no-referrer">
  <title>{heading}</title>
  <style>
    html {{ height: 100%; }}
    body {{ min-height: 100%; margin: 0; padding: 24px; box-sizing: border-box; display: flex; align-items: center; justify-content: center; text-align: center; font-family: system-ui, sans-serif; background: #f8f9fa; color: #12161f; }}
    main {{ width: 100%; max-width: 400px; }}
    h1 {{ margin: 0 0 12px; font-size: 24px; line-height: 32px; font-weight: 600; letter-spacing: -0.02em; }}
    p {{ margin: 0; font-size: 15px; line-height: 24px; color: #5d6470; }}
    @media (prefers-color-scheme: dark) {{
      body {{ background: #18181b; color: #f4f4f5; }}
      p {{ color: #a1a1aa; }}
    }}
  </style>
</head>
<body>
  <main>
    <h1>{heading}</h1>
    <p>{body}</p>
  </main>
</body>
</html>
"#
    )
}

fn escape_html(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for character in text.chars() {
        match character {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&#39;"),
            other => escaped.push(other),
        }
    }
    escaped
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Callback {
    Code { code: String },
    Error { error: String },
}

pub(crate) struct ConnectAttempt {
    pub browser_url: String,
    pub redirect_uri: String,
    pub timeout: Duration,
    #[cfg(test)]
    state: String,
    pkce: Pkce,
    rx: flume::Receiver<Callback>,
    stop: Arc<AtomicBool>,
    refused: Arc<AtomicBool>,
}

impl Drop for ConnectAttempt {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

pub(crate) fn begin_connect(
    env: &YouTubeEnv,
    login_hint: Option<&str>,
    pages: CallbackPages,
) -> Result<ConnectAttempt, YouTubeError> {
    let state = random_urlsafe(32)?;
    let pkce = pkce()?;
    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|error| YouTubeError::Io(error.to_string()))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| YouTubeError::Io(error.to_string()))?;
    let port = listener
        .local_addr()
        .map_err(|error| YouTubeError::Io(error.to_string()))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}");
    let (tx, rx) = flume::bounded(1);
    let stop = Arc::new(AtomicBool::new(false));
    let refused = Arc::new(AtomicBool::new(false));
    let listener_state = Arc::new(ListenerState {
        expected_state: state.clone(),
        pages,
        stop: stop.clone(),
        refused: refused.clone(),
        tx,
    });
    std::thread::Builder::new()
        .name("loom-youtube-callback".into())
        .spawn(move || serve_callback(listener, &listener_state))
        .map_err(|error| YouTubeError::Io(error.to_string()))?;
    let browser_url = authorization_url(
        &env.endpoints,
        &env.client,
        &redirect_uri,
        &state,
        &pkce.challenge,
        login_hint,
    );
    Ok(ConnectAttempt {
        browser_url,
        redirect_uri,
        timeout: CONNECT_TIMEOUT,
        #[cfg(test)]
        state,
        pkce,
        rx,
        stop,
        refused,
    })
}

struct ListenerState {
    expected_state: String,
    pages: CallbackPages,
    stop: Arc<AtomicBool>,
    refused: Arc<AtomicBool>,
    tx: flume::Sender<Callback>,
}

fn serve_callback(listener: TcpListener, state: &Arc<ListenerState>) {
    let started = Instant::now();
    let active = Arc::new(AtomicUsize::new(0));
    while !state.stop.load(Ordering::Acquire) && started.elapsed() < CONNECT_TIMEOUT * 2 {
        match listener.accept() {
            Ok((stream, _)) => {
                if active.load(Ordering::Acquire) >= MAX_CALLBACK_CONNECTIONS {
                    drop(stream);
                    continue;
                }
                active.fetch_add(1, Ordering::AcqRel);
                let connection_state = state.clone();
                let connection_active = active.clone();
                let spawned = std::thread::Builder::new()
                    .name("loom-youtube-request".into())
                    .spawn(move || {
                        handle_callback(stream, &connection_state);
                        connection_active.fetch_sub(1, Ordering::AcqRel);
                    });
                if spawned.is_err() {
                    active.fetch_sub(1, Ordering::AcqRel);
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(_) => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}

fn handle_callback(mut stream: TcpStream, state: &ListenerState) {
    if stream.set_nonblocking(false).is_err()
        || stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .is_err()
        || stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .is_err()
    {
        return;
    }
    let deadline = Instant::now() + CALLBACK_REQUEST_DEADLINE;
    let Some(target) = read_request_target(&mut stream, deadline) else {
        return;
    };
    let (status, body) = match classify_callback(&target, &state.expected_state) {
        CallbackRequest::NotFound => ("404 Not Found", String::new()),
        CallbackRequest::Invalid => {
            state.refused.store(true, Ordering::Release);
            ("400 Bad Request", state.pages.invalid.clone())
        }
        CallbackRequest::Valid(callback) => {
            let page = match callback {
                Callback::Code { .. } => state.pages.connected.clone(),
                Callback::Error { .. } => state.pages.cancelled.clone(),
            };
            let _ = state.tx.try_send(callback);
            ("200 OK", page)
        }
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
}

fn read_request_target(stream: &mut impl Read, deadline: Instant) -> Option<String> {
    const MAX_HEADER_BYTES: usize = 32 * 1024;
    let mut request = Vec::with_capacity(1024);
    let mut chunk = [0u8; 4096];
    while !request.windows(4).any(|window| window == b"\r\n\r\n") {
        if request.len() > MAX_HEADER_BYTES || Instant::now() >= deadline {
            return None;
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => request.extend_from_slice(&chunk[..read]),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
    let request = String::from_utf8_lossy(&request);
    let mut parts = request.lines().next()?.split_whitespace();
    let method = parts.next()?;
    let target = parts.next()?;
    (method == "GET" && target.starts_with('/')).then(|| target.to_string())
}

#[derive(Debug, PartialEq, Eq)]
enum CallbackRequest {
    NotFound,
    Invalid,
    Valid(Callback),
}

fn classify_callback(target: &str, expected_state: &str) -> CallbackRequest {
    let Ok(url) = reqwest::Url::parse(&format!("http://127.0.0.1{target}")) else {
        return CallbackRequest::NotFound;
    };
    if url.path() != "/" {
        return CallbackRequest::NotFound;
    }
    let mut state = None;
    let mut code = None;
    let mut error = None;
    for (name, value) in url.query_pairs() {
        match name.as_ref() {
            "state" => state = Some(value.into_owned()),
            "code" => code = Some(value.into_owned()),
            "error" => error = Some(value.into_owned()),
            _ => {}
        }
    }
    let state_matches = state
        .as_deref()
        .is_some_and(|state| constant_time_eq(state.as_bytes(), expected_state.as_bytes()));
    if !state_matches {
        return CallbackRequest::Invalid;
    }
    match (code, error) {
        (_, Some(error)) => CallbackRequest::Valid(Callback::Error {
            error: error.chars().take(100).collect(),
        }),
        (Some(code), None) if !code.is_empty() => CallbackRequest::Valid(Callback::Code { code }),
        _ => CallbackRequest::Invalid,
    }
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right)
        .fold(0u8, |difference, (a, b)| difference | (a ^ b))
        == 0
}

pub(crate) async fn finish_connect(
    env: &YouTubeEnv,
    attempt: ConnectAttempt,
    cancel: Arc<AtomicBool>,
) -> Result<Connection, YouTubeError> {
    let code = match wait_for_callback(&attempt, &cancel).await? {
        Callback::Code { code } => code,
        Callback::Error { error } if error == "access_denied" => {
            return Err(YouTubeError::AccessDenied);
        }
        Callback::Error { error } => {
            return Err(YouTubeError::Http {
                status: 400,
                reason: Some(error),
                message: "Google sign-in failed".to_string(),
            });
        }
    };
    let tokens = exchange_code(env, &code, &attempt.pkce.verifier, &attempt.redirect_uri).await?;
    let Some(refresh_token) = tokens.refresh_token.clone() else {
        return Err(no_refresh_token());
    };
    if cancel.load(Ordering::Acquire) {
        revoke_quietly(env, &refresh_token).await;
        return Err(YouTubeError::Cancelled);
    }
    let channel = match api::channel_with_token(env, &tokens.access_token).await {
        Ok(channel) => channel,
        Err(error) => {
            revoke_quietly(env, &refresh_token).await;
            return Err(error);
        }
    };
    let previous = env.stored_refresh_token().await.ok().flatten();
    if let Err(error) = env.store_refresh_token(&refresh_token).await {
        revoke_quietly(env, &refresh_token).await;
        return Err(error);
    }
    env.remember_token(&tokens.access_token, tokens.expires_in)
        .await;
    let connection = Connection {
        channel_id: channel.id,
        channel_title: channel.title,
        channel_thumbnail_url: channel.thumbnail_url,
        account_email: tokens.id_token.as_deref().and_then(email_from_id_token),
        connected_at: chrono::Utc::now().timestamp_millis(),
        needs_reconnect: false,
    };
    if !env.connections.save(&connection) {
        return Err(YouTubeError::Io(
            "could not save the YouTube connection".to_string(),
        ));
    }
    if let Some(previous) = previous.filter(|previous| *previous != refresh_token) {
        revoke_quietly(env, &previous).await;
    }
    Ok(connection)
}

async fn wait_for_callback(
    attempt: &ConnectAttempt,
    cancel: &AtomicBool,
) -> Result<Callback, YouTubeError> {
    let started = tokio::time::Instant::now();
    loop {
        if cancel.load(Ordering::Acquire) {
            return Err(YouTubeError::Cancelled);
        }
        let left = attempt.timeout.saturating_sub(started.elapsed());
        if left.is_zero() {
            return Err(if attempt.refused.load(Ordering::Acquire) {
                YouTubeError::StateMismatch
            } else {
                YouTubeError::TimedOut
            });
        }
        match tokio::time::timeout(left.min(WAIT_SLICE), attempt.rx.recv_async()).await {
            Ok(Ok(callback)) => return Ok(callback),
            Ok(Err(_)) => return Err(YouTubeError::Cancelled),
            Err(_) => {}
        }
    }
}

fn no_refresh_token() -> YouTubeError {
    YouTubeError::Http {
        status: 200,
        reason: Some("no_refresh_token".to_string()),
        message: "Google did not return a refresh token".to_string(),
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Tokens {
    pub access_token: String,
    pub expires_in: Duration,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
}

pub(crate) async fn exchange_code(
    env: &YouTubeEnv,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
) -> Result<Tokens, YouTubeError> {
    let tokens = token_request(
        env,
        &[
            ("code", code),
            ("client_id", env.client.client_id.as_str()),
            ("client_secret", env.client.client_secret.as_str()),
            ("redirect_uri", redirect_uri),
            ("grant_type", "authorization_code"),
            ("code_verifier", verifier),
        ],
    )
    .await?;
    if tokens.refresh_token.is_none() {
        return Err(no_refresh_token());
    }
    Ok(tokens)
}

pub(crate) async fn refresh(env: &YouTubeEnv, refresh_token: &str) -> Result<Tokens, YouTubeError> {
    token_request(
        env,
        &[
            ("client_id", env.client.client_id.as_str()),
            ("client_secret", env.client.client_secret.as_str()),
            ("refresh_token", refresh_token),
            ("grant_type", "refresh_token"),
        ],
    )
    .await
}

async fn token_request(env: &YouTubeEnv, form: &[(&str, &str)]) -> Result<Tokens, YouTubeError> {
    let response = env
        .http
        .post(&env.endpoints.token)
        .timeout(env.timeouts.api)
        .form(form)
        .send()
        .await
        .map_err(|error| YouTubeError::network(&error))?;
    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|error| YouTubeError::network(&error))?;
    let json: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    if status != 200 {
        return Err(token_error(status, &json));
    }
    let access_token = json
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|token| !token.is_empty())
        .ok_or_else(|| YouTubeError::Http {
            status,
            reason: Some("no_access_token".to_string()),
            message: "Google did not return an access token".to_string(),
        })?;
    let expires_in = json
        .get("expires_in")
        .and_then(Value::as_u64)
        .map_or(Duration::ZERO, Duration::from_secs)
        .min(MAX_TOKEN_LIFETIME);
    let text = |field: &str| {
        json.get(field)
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    Ok(Tokens {
        access_token: access_token.to_string(),
        expires_in,
        refresh_token: text("refresh_token"),
        id_token: text("id_token"),
    })
}

fn token_error(status: u16, json: &Value) -> YouTubeError {
    let error = json.get("error").and_then(Value::as_str);
    if error == Some("invalid_grant") {
        return YouTubeError::ReconnectRequired;
    }
    let message = json
        .get("error_description")
        .and_then(Value::as_str)
        .unwrap_or("token request failed")
        .chars()
        .take(300)
        .collect();
    YouTubeError::Http {
        status,
        reason: error.map(str::to_string),
        message,
    }
}

pub(crate) async fn revoke(env: &YouTubeEnv, token: &str) -> Result<(), YouTubeError> {
    env.http
        .post(&env.endpoints.revoke)
        .timeout(env.timeouts.revoke)
        .form(&[("token", token)])
        .send()
        .await
        .map(drop)
        .map_err(|error| YouTubeError::network(&error))
}

async fn revoke_quietly(env: &YouTubeEnv, token: &str) {
    let _ = revoke(env, token).await;
}

pub(crate) fn email_from_id_token(id_token: &str) -> Option<String> {
    let payload = id_token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    let claims: Value = serde_json::from_slice(&bytes).ok()?;
    claims
        .get("email")
        .and_then(Value::as_str)
        .filter(|email| !email.is_empty())
        .map(str::to_string)
}

pub(crate) async fn disconnect(env: &YouTubeEnv) -> Result<(), YouTubeError> {
    let stored = env.stored_refresh_token().await;
    if let Ok(Some(token)) = &stored {
        revoke_quietly(env, token).await;
    }
    let deleted = env.delete_refresh_token().await;
    env.connections.clear();
    env.forget_cached_token().await;
    stored.and(deleted)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::{
        loom_mock::{MockHttp, Reply, rt},
        youtube::{
            core_types::{
                ConnectionStore as _,
                testing::{self, Harness, harness},
            },
            fake::{self, FakeGoogle, FakeState, Script, TokenFault},
            keychain::KeychainError,
        },
    };

    fn pages() -> CallbackPages {
        CallbackPages {
            connected: callback_page("YouTube connected", "You can close this tab."),
            cancelled: callback_page("Google sign-in was cancelled.", "You can close this tab."),
            invalid: callback_page("This sign-in link is not valid.", "Try again."),
        }
    }

    fn query(url: &str) -> HashMap<String, String> {
        reqwest::Url::parse(url)
            .unwrap()
            .query_pairs()
            .map(|(name, value)| (name.into_owned(), value.into_owned()))
            .collect()
    }

    async fn browser(url: &str) -> (u16, String) {
        let response = reqwest::Client::new()
            .get(url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .unwrap();
        let status = response.status().as_u16();
        (status, response.text().await.unwrap())
    }

    fn not_cancelled() -> Arc<AtomicBool> {
        Arc::new(AtomicBool::new(false))
    }

    fn requests(state: &std::sync::Mutex<FakeState>) -> Vec<HashMap<String, String>> {
        fake::lock(state).token_requests.clone()
    }

    async fn connect_with_code(h: &Harness) -> Result<Connection, YouTubeError> {
        let attempt = begin_connect(&h.env, None, pages()).unwrap();
        let state = attempt.state.clone();
        let (status, _) = browser(&format!("{}/?code=c&state={state}", attempt.redirect_uri)).await;
        assert_eq!(status, 200);
        finish_connect(&h.env, attempt, not_cancelled()).await
    }

    #[test]
    fn pkce_verifier_is_43_to_128_urlsafe_chars() {
        let first = pkce().unwrap();
        let second = pkce().unwrap();
        assert_eq!(first.verifier.len(), 86);
        assert!((43..=128).contains(&first.verifier.len()));
        assert!(
            first
                .verifier
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        );
        assert_ne!(first.verifier, second.verifier);
        assert_eq!(first.challenge, pkce_challenge(&first.verifier));
        assert_eq!(first.challenge.len(), 43);
    }

    #[test]
    fn pkce_challenge_matches_rfc7636_vector() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn random_values_differ_and_are_urlsafe() {
        let a = random_urlsafe(32).unwrap();
        let b = random_urlsafe(32).unwrap();
        assert_eq!(a.len(), 43);
        assert_ne!(a, b);
        assert!(!a.contains('=') && !a.contains('+') && !a.contains('/'));
    }

    #[test]
    fn authorization_url_has_pkce_offline_consent_and_scopes() {
        let endpoints = Endpoints::google();
        let url = authorization_url(
            &endpoints,
            &testing::client(),
            "http://127.0.0.1:53111",
            "state-value",
            "challenge-value",
            Some("ana@cosmoxyn.com"),
        );
        assert!(url.starts_with("https://accounts.google.com/o/oauth2/v2/auth?"));
        let query = query(&url);
        assert_eq!(query["client_id"], testing::client().client_id);
        assert_eq!(query["redirect_uri"], "http://127.0.0.1:53111");
        assert_eq!(query["response_type"], "code");
        assert_eq!(query["code_challenge"], "challenge-value");
        assert_eq!(query["code_challenge_method"], "S256");
        assert_eq!(query["state"], "state-value");
        assert_eq!(query["access_type"], "offline");
        assert_eq!(query["prompt"], "consent select_account");
        assert_eq!(query["include_granted_scopes"], "true");
        assert_eq!(query["login_hint"], "ana@cosmoxyn.com");
        let scopes: Vec<&str> = query["scope"].split(' ').collect();
        for scope in [
            "openid",
            "email",
            "https://www.googleapis.com/auth/youtube.upload",
            "https://www.googleapis.com/auth/youtube.readonly",
        ] {
            assert!(scopes.contains(&scope), "{scope}");
        }
        assert_eq!(scopes.len(), 4);
        assert!(!query.contains_key("client_secret"));
        let without_hint = authorization_url(
            &endpoints,
            &testing::client(),
            "http://127.0.0.1:1",
            "s",
            "c",
            None,
        );
        assert!(!self::query(&without_hint).contains_key("login_hint"));
    }

    #[test]
    fn begin_connect_listens_on_loopback_and_points_google_at_it() {
        rt().block_on(async {
            let h = harness("http://127.0.0.1:9", None);
            let attempt = begin_connect(&h.env, None, pages()).unwrap();
            let port: u16 = attempt
                .redirect_uri
                .strip_prefix("http://127.0.0.1:")
                .unwrap()
                .parse()
                .unwrap();
            assert!(port > 0);
            let query = query(&attempt.browser_url);
            assert_eq!(query["redirect_uri"], attempt.redirect_uri);
            assert_eq!(query["state"], attempt.state);
            assert_eq!(query["code_challenge"], attempt.pkce.challenge);
            let (status, _) = browser(&format!("{}/favicon.ico", attempt.redirect_uri)).await;
            assert_eq!(status, 404);
        });
    }

    #[test]
    fn loopback_with_correct_state_connects() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, None);
            let attempt = begin_connect(&h.env, None, pages()).unwrap();
            let verifier = attempt.pkce.verifier.clone();
            let redirect_uri = attempt.redirect_uri.clone();
            let (status, page) = browser(&format!(
                "{redirect_uri}/?state={}&code=c&scope=openid",
                attempt.state
            ))
            .await;
            assert_eq!(status, 200);
            assert!(page.contains("YouTube connected"));
            let connection = finish_connect(&h.env, attempt, not_cancelled())
                .await
                .unwrap();
            let token_requests = requests(&state);
            assert_eq!(token_requests.len(), 1);
            let form = &token_requests[0];
            assert_eq!(form["grant_type"], "authorization_code");
            assert_eq!(form["code"], "c");
            assert_eq!(form["code_verifier"], verifier);
            assert_eq!(form["redirect_uri"], redirect_uri);
            assert_eq!(form["client_id"], testing::client().client_id);
            assert_eq!(h.secrets.peek().as_deref(), Some("refresh-1"));
            assert_eq!(connection.channel_id, fake::FAKE_CHANNEL_ID);
            assert_eq!(connection.channel_title, fake::FAKE_CHANNEL_TITLE);
            assert_eq!(
                connection.channel_thumbnail_url.as_deref(),
                Some(fake::FAKE_CHANNEL_THUMBNAIL)
            );
            assert_eq!(connection.account_email.as_deref(), Some(fake::FAKE_EMAIL));
            assert!(!connection.needs_reconnect);
            assert!(connection.connected_at > 1_700_000_000_000);
            assert_eq!(h.connections.current(), Some(connection));
            assert_eq!(h.env.access_token().await.unwrap(), "access-1");
            assert_eq!(fake::lock(&state).refresh_grants(), 0);
        });
    }

    #[test]
    fn loopback_with_wrong_state_is_refused() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, None);
            let mut attempt = begin_connect(&h.env, None, pages()).unwrap();
            attempt.timeout = Duration::from_millis(400);
            let redirect = attempt.redirect_uri.clone();
            for target in [
                "/?code=c&state=wrong".to_string(),
                "/?code=c".to_string(),
                format!("/?code=c&state={}x", attempt.state),
                format!("/?state={}", attempt.state),
            ] {
                let (status, page) = browser(&format!("{redirect}{target}")).await;
                assert_eq!(status, 400, "{target}");
                assert!(page.contains("This sign-in link is not valid."));
            }
            assert_eq!(
                finish_connect(&h.env, attempt, not_cancelled()).await,
                Err(YouTubeError::StateMismatch)
            );
            assert!(requests(&state).is_empty());
            assert_eq!(h.secrets.peek(), None);
            assert_eq!(h.connections.current(), None);
        });
    }

    #[test]
    fn no_callback_times_out() {
        rt().block_on(async {
            let h = harness("http://127.0.0.1:9", None);
            let mut attempt = begin_connect(&h.env, None, pages()).unwrap();
            attempt.timeout = Duration::from_millis(250);
            let (status, _) = browser(&format!("{}/favicon.ico", attempt.redirect_uri)).await;
            assert_eq!(status, 404);
            assert_eq!(
                finish_connect(&h.env, attempt, not_cancelled()).await,
                Err(YouTubeError::TimedOut)
            );
        });
    }

    #[test]
    fn wrong_state_then_right_state_still_connects() {
        rt().block_on(async {
            let (google, _state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, None);
            let attempt = begin_connect(&h.env, None, pages()).unwrap();
            let redirect = attempt.redirect_uri.clone();
            let (status, _) = browser(&format!("{redirect}/?code=evil&state=nope")).await;
            assert_eq!(status, 400);
            let (status, _) = browser(&format!("{redirect}/?code=c&state={}", attempt.state)).await;
            assert_eq!(status, 200);
            assert!(
                finish_connect(&h.env, attempt, not_cancelled())
                    .await
                    .is_ok()
            );
        });
    }

    #[test]
    fn access_denied_at_the_loopback_is_reported() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, None);
            let attempt = begin_connect(&h.env, None, pages()).unwrap();
            let (status, page) = browser(&format!(
                "{}/?error=access_denied&state={}",
                attempt.redirect_uri, attempt.state
            ))
            .await;
            assert_eq!(status, 200);
            assert!(page.contains("cancelled"));
            assert_eq!(
                finish_connect(&h.env, attempt, not_cancelled()).await,
                Err(YouTubeError::AccessDenied)
            );
            assert!(requests(&state).is_empty());
            assert_eq!(h.secrets.peek(), None);
        });
    }

    #[test]
    fn cancel_stops_the_wait_and_drop_closes_the_listener() {
        rt().block_on(async {
            let h = harness("http://127.0.0.1:9", None);
            let attempt = begin_connect(&h.env, None, pages()).unwrap();
            let redirect = attempt.redirect_uri.clone();
            let cancel = Arc::new(AtomicBool::new(true));
            assert_eq!(
                finish_connect(&h.env, attempt, cancel).await,
                Err(YouTubeError::Cancelled)
            );
            tokio::time::sleep(Duration::from_millis(300)).await;
            let refused = reqwest::Client::new()
                .get(format!("{redirect}/?code=c&state=x"))
                .timeout(Duration::from_secs(2))
                .send()
                .await;
            assert!(refused.is_err());
        });
    }

    #[test]
    fn missing_refresh_token_fails_without_a_keychain_write() {
        rt().block_on(async {
            let (google, _state) = FakeGoogle::start(Script {
                token_fault: Some(TokenFault::NoRefreshToken),
                ..Script::default()
            })
            .await;
            let h = harness(&google.url, None);
            let error = connect_with_code(&h).await.unwrap_err();
            assert_eq!(error, no_refresh_token());
            assert_eq!(h.secrets.peek(), None);
            assert_eq!(h.connections.current(), None);
        });
    }

    #[test]
    fn account_without_a_channel_is_refused_and_its_token_revoked() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script {
                channels_empty: true,
                ..Script::default()
            })
            .await;
            let h = harness(&google.url, None);
            assert_eq!(connect_with_code(&h).await, Err(YouTubeError::NoChannel));
            assert_eq!(h.secrets.peek(), None);
            assert_eq!(h.connections.current(), None);
            assert_eq!(fake::lock(&state).revoked, vec!["refresh-1".to_string()]);
        });
    }

    #[test]
    fn keychain_denied_is_reported() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, None);
            h.secrets.deny();
            assert_eq!(
                connect_with_code(&h).await,
                Err(YouTubeError::Keychain(KeychainError::AccessDenied))
            );
            assert_eq!(h.connections.current(), None);
            assert_eq!(fake::lock(&state).revoked, vec!["refresh-1".to_string()]);
        });
    }

    #[test]
    fn switch_channel_replaces_the_secret_and_revokes_the_old_one() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, Some("refresh-old"));
            let mut old = testing::connection();
            old.channel_title = "Old channel".to_string();
            old.needs_reconnect = true;
            h.connections.save(&old);
            let connection = connect_with_code(&h).await.unwrap();
            assert_eq!(h.secrets.peek().as_deref(), Some("refresh-1"));
            assert_eq!(connection.channel_title, fake::FAKE_CHANNEL_TITLE);
            assert_eq!(h.connections.current(), Some(connection));
            assert_eq!(fake::lock(&state).revoked, vec!["refresh-old".to_string()]);
        });
    }

    #[test]
    fn refresh_maps_invalid_grant_and_other_errors() {
        rt().block_on(async {
            let (google, _state) = FakeGoogle::start(Script {
                token_fault: Some(TokenFault::InvalidGrant),
                ..Script::default()
            })
            .await;
            let h = harness(&google.url, None);
            assert_eq!(
                refresh(&h.env, "refresh-x").await,
                Err(YouTubeError::ReconnectRequired)
            );
            let (google, _state) = FakeGoogle::start(Script {
                token_fault: Some(TokenFault::Status(500)),
                ..Script::default()
            })
            .await;
            let h = harness(&google.url, None);
            let error = refresh(&h.env, "refresh-x").await.unwrap_err();
            assert!(matches!(error, YouTubeError::Http { status: 500, .. }));
            assert!(error.is_retryable());
        });
    }

    #[test]
    fn token_reply_without_access_token_is_an_error() {
        rt().block_on(async {
            let mock = MockHttp::start(|_| Reply::json(200, serde_json::json!({ "expires_in": 10 })))
                .await;
            let h = harness(&mock.url, None);
            let error = refresh(&h.env, "refresh-x").await.unwrap_err();
            assert!(matches!(
                error,
                YouTubeError::Http { status: 200, ref reason, .. } if reason.as_deref() == Some("no_access_token")
            ));
        });
    }

    #[test]
    fn email_is_read_from_the_id_token_payload() {
        assert_eq!(
            email_from_id_token(&fake::id_token("ana@cosmoxyn.com")).as_deref(),
            Some("ana@cosmoxyn.com")
        );
        assert_eq!(email_from_id_token("garbage"), None);
        assert_eq!(email_from_id_token("a.!!!.c"), None);
        assert_eq!(email_from_id_token(&fake::id_token("")), None);
    }

    #[test]
    fn disconnect_revokes_deletes_and_clears() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, Some("refresh-saved"));
            h.connections.save(&testing::connection());
            h.env.access_token().await.unwrap();
            disconnect(&h.env).await.unwrap();
            assert_eq!(
                fake::lock(&state).revoked,
                vec!["refresh-saved".to_string()]
            );
            assert_eq!(h.secrets.peek(), None);
            assert_eq!(h.connections.current(), None);
            assert_eq!(h.env.access_token().await, Err(YouTubeError::NotConnected));
        });
    }

    #[test]
    fn disconnect_deletes_locally_when_google_is_unreachable() {
        rt().block_on(async {
            let mock = MockHttp::start(|_| Reply::Reset).await;
            let h = harness(&mock.url, Some("refresh-saved"));
            h.connections.save(&testing::connection());
            disconnect(&h.env).await.unwrap();
            assert_eq!(h.secrets.peek(), None);
            assert_eq!(h.connections.current(), None);
            assert_eq!(mock.count("POST", "/revoke"), 1);
        });
    }

    #[test]
    fn disconnect_clears_the_store_even_when_the_keychain_refuses() {
        rt().block_on(async {
            let mock = MockHttp::start(|_| Reply::status(200)).await;
            let h = harness(&mock.url, Some("refresh-saved"));
            h.connections.save(&testing::connection());
            h.secrets.deny();
            assert_eq!(
                disconnect(&h.env).await,
                Err(YouTubeError::Keychain(KeychainError::AccessDenied))
            );
            assert_eq!(h.connections.current(), None);
            assert_eq!(mock.count("POST", "/revoke"), 0);
        });
    }

    #[test]
    fn revoke_accepts_any_http_answer_but_not_a_dead_server() {
        rt().block_on(async {
            let mock = MockHttp::start(|_| {
                Reply::json(400, serde_json::json!({ "error": "invalid_token" }))
            })
            .await;
            let h = harness(&mock.url, None);
            assert_eq!(revoke(&h.env, "t").await, Ok(()));
            assert_eq!(mock.requests()[0].form()["token"], "t");
            let dead = MockHttp::start(|_| Reply::Reset).await;
            let h = harness(&dead.url, None);
            assert!(matches!(
                revoke(&h.env, "t").await,
                Err(YouTubeError::Network(_))
            ));
        });
    }

    #[test]
    fn callback_classification() {
        assert_eq!(
            classify_callback("/?code=abc&state=s1", "s1"),
            CallbackRequest::Valid(Callback::Code {
                code: "abc".to_string()
            })
        );
        assert_eq!(
            classify_callback("/?error=access_denied&state=s1", "s1"),
            CallbackRequest::Valid(Callback::Error {
                error: "access_denied".to_string()
            })
        );
        assert_eq!(
            classify_callback("/?code=&state=s1", "s1"),
            CallbackRequest::Invalid
        );
        assert_eq!(
            classify_callback("/?code=a&state=s2", "s1"),
            CallbackRequest::Invalid
        );
        assert_eq!(
            classify_callback("/other?code=a&state=s1", "s1"),
            CallbackRequest::NotFound
        );
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
    }

    #[test]
    fn callback_page_escapes_its_text() {
        let page = callback_page("<b>\"Hi\" & 'you'</b>", "x<script>");
        assert!(page.contains("&lt;b&gt;&quot;Hi&quot; &amp; &#39;you&#39;&lt;/b&gt;"));
        assert!(page.contains("x&lt;script&gt;"));
        assert!(!page.contains("<script>"));
    }
}
