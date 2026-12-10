use std::collections::HashMap;
use std::future::Future;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::pin::pin;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::future::{Either, select};
use serde_json::{Value, json};

use crate::store::{self, DEFAULT_SERVER_URL};

pub const PRICING_URL: &str = crate::app_identity::REPO_URL;

const CALLBACK_HTML: &str = r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Cache-Control" content="no-store, no-cache, must-revalidate">
  <title>Signed in — Cosmoxyn Loom</title>
  <style>
    html { height: 100%; }
    body { min-height: 100%; margin: 0; padding: 24px; box-sizing: border-box; display: flex; align-items: center; justify-content: center; text-align: center; font-family: system-ui, sans-serif; background: #f8f9fa; color: #12161f; }
    main { width: 100%; max-width: 400px; }
    h1 { margin: 0 0 12px; font-size: 24px; line-height: 32px; font-weight: 600; letter-spacing: -0.02em; }
    p { margin: 0; font-size: 15px; line-height: 24px; color: #5d6470; }
    @media (prefers-color-scheme: dark) {
      body { background: #18181b; color: #f4f4f5; }
      p { color: #a1a1aa; }
    }
  </style>
</head>
<body>
  <main>
    <h1>You’re signed in</h1>
    <p>You can close this tab and return to Cosmoxyn Loom.</p>
  </main>
</body>
</html>
"#;

pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(15 * 60);
pub const SERVER_WAKE_TIMEOUT: Duration = Duration::from_secs(90);
const SERVER_WAKE_RETRY: Duration = Duration::from_secs(2);
const SERVER_REQUEST_TIMEOUT: Duration = Duration::from_secs(90);
const UPLOAD_CLIENT_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WakeBudget {
    pub budget: Duration,
    pub retry: Duration,
}

impl Default for WakeBudget {
    fn default() -> Self {
        Self {
            budget: SERVER_WAKE_TIMEOUT,
            retry: SERVER_WAKE_RETRY,
        }
    }
}

/// How long the loopback server keeps answering after sign-in completes. The
/// web's desktop redirect page tries the deep link first and then navigates to
/// the loopback URL ~1.8s later whether or not the deep link worked, so a
/// server that closed on the deep link would leave the browser on a
/// "connection refused" page.
const CALLBACK_LINGER: Duration = Duration::from_secs(30);

const NOT_FOUND_HTML: &str = "<!DOCTYPE html><html><body>Not found</body></html>";

const STATE_MISMATCH_HTML: &str = r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Sign-in not accepted — Cosmoxyn Loom</title>
</head>
<body>
  <h1>This sign-in link is not for this app</h1>
  <p>Start sign-in again from Cosmoxyn Loom.</p>
</body>
</html>
"#;

const SIGN_IN_STATE_BYTES: usize = 32;

static DEEP_LINK: OnceLock<Mutex<Option<DeepLinkSlot>>> = OnceLock::new();
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

struct DeepLinkSlot {
    session: u64,
    tx: flume::Sender<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthParams {
    ApiKey {
        api_key: String,
        user_id: String,
    },
    Session {
        token: String,
        user_id: String,
        expires: i64,
    },
}

#[derive(Debug)]
pub enum AuthApiError {
    InvalidAuthentication,
    UpgradeRequired,
    Timeout,
    Status(reqwest::StatusCode, String),
    Other(String),
}

impl AuthApiError {
    pub fn message(&self) -> String {
        match self {
            Self::InvalidAuthentication => {
                "User is not authenticated or credentials have expired!".into()
            }
            Self::UpgradeRequired => {
                "User needs to upgrade their account to use this feature!".into()
            }
            Self::Timeout => "The request has timed out".into(),
            Self::Status(_, message) | Self::Other(message) => message.clone(),
        }
    }
}

impl std::fmt::Display for AuthApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

pub struct SignInSession {
    pub url: String,
    id: u64,
    local: Option<flume::Receiver<AuthParams>>,
    deep: flume::Receiver<String>,
    callback: Arc<CallbackControl>,
}

struct CallbackControl {
    stop: AtomicBool,
    completed: AtomicBool,
    expected_state: Mutex<Option<String>>,
}

impl CallbackControl {
    fn new(state: String) -> Self {
        Self {
            stop: AtomicBool::new(false),
            completed: AtomicBool::new(false),
            expected_state: Mutex::new(Some(state)),
        }
    }

    fn expected_state(&self) -> Option<String> {
        self.expected_state
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    fn clear_state(&self) {
        *self
            .expected_state
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = None;
    }

    fn accepts(&self, url: &str) -> bool {
        callback_state_matches(url, self.expected_state().as_deref())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignInWaitError {
    TimedOut,
}

/// Start one sign-in attempt: a loopback callback server, a deep-link slot,
/// and the browser URL that leads back to either. Dropping the session tears
/// both down. Call it only once the server is awake and the browser is about
/// to open: until then nothing legitimate can call back, and an armed
/// callback would accept another account's key from any local page. Both
/// callbacks also need the attempt's random `state`, which the server echoes
/// (D141), so a planted callback without it is refused.
pub fn begin_sign_in(server: &str) -> std::io::Result<SignInSession> {
    let state = loom_core::youtube::oauth::random_urlsafe(SIGN_IN_STATE_BYTES)
        .map_err(|_| std::io::Error::other("no secure random source"))?;
    let local_only = should_use_local_server_session(server);
    let id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    let callback = Arc::new(CallbackControl::new(state.clone()));

    // Without a port the server redirects straight to the app link scheme's
    // deep link, so a failed bind degrades to the deep-link path instead of
    // failing sign-in outright.
    let local = match start_local_callback(callback.clone()) {
        Ok(local) => Some(local),
        Err(error) => {
            tracing::warn!(
                "sign-in loopback server unavailable, using the deep link only: {error}"
            );
            None
        }
    };

    let (deep_tx, deep_rx) = flume::bounded(8);
    *deep_link_slot()
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = Some(DeepLinkSlot {
        session: id,
        tx: deep_tx,
    });

    Ok(SignInSession {
        url: sign_in_request_url(
            server,
            local.as_ref().map(|local| local.port),
            local_only,
            &state,
        ),
        id,
        local: local.map(|local| local.complete),
        deep: deep_rx,
        callback,
    })
}

fn sign_in_request_url(server: &str, port: Option<u16>, local_only: bool, state: &str) -> String {
    let mut url = format!("{server}/api/desktop/session/request?type=api_key");
    if let Some(port) = port {
        url.push_str(&format!("&port={port}"));
    }
    url.push_str(if local_only {
        "&platform=web"
    } else {
        "&platform=desktop"
    });
    url.push_str(&format!("&state={state}"));
    url
}

impl SignInSession {
    /// Resolve with whichever callback arrives first -- the loopback request or
    /// the app link scheme's deep link -- or time out.
    pub async fn wait(
        &self,
        timeout: impl Future<Output = ()>,
    ) -> Result<AuthParams, SignInWaitError> {
        let local = async {
            match &self.local {
                Some(local) => match local.recv_async().await {
                    Ok(params) => params,
                    Err(_) => std::future::pending().await,
                },
                None => std::future::pending().await,
            }
        };
        let deep = async {
            loop {
                match self.deep.recv_async().await {
                    Ok(url) => {
                        if let Some(params) = parse_auth_params(&url) {
                            if self.callback.accepts(&url) {
                                break params;
                            }
                            tracing::warn!(
                                "sign-in deep link ignored: its state is missing or does not match"
                            );
                        }
                    }
                    Err(_) => std::future::pending::<()>().await,
                }
            }
        };
        let local = pin!(local);
        let deep = pin!(deep);
        let timeout = pin!(timeout);
        match select(select(local, deep), timeout).await {
            Either::Left((Either::Left((params, _)) | Either::Right((params, _)), _)) => Ok(params),
            Either::Right(_) => Err(SignInWaitError::TimedOut),
        }
    }

    pub fn mark_completed(&self) {
        self.callback.completed.store(true, Ordering::Release);
    }
}

impl Drop for SignInSession {
    fn drop(&mut self) {
        self.callback.clear_state();
        if !self.callback.completed.load(Ordering::Acquire) {
            self.callback.stop.store(true, Ordering::Release);
        }
        let mut slot = deep_link_slot()
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if slot.as_ref().is_some_and(|slot| slot.session == self.id) {
            *slot = None;
        }
    }
}

pub fn submit_deep_link(url: &str) {
    if !crate::app_identity::is_app_link(url) {
        return;
    }
    let slot = deep_link_slot();
    let guard = slot.lock().unwrap_or_else(|error| error.into_inner());
    if let Some(slot) = guard.as_ref() {
        let _ = slot.tx.try_send(url.to_string());
    }
}

pub fn sign_out() -> bool {
    store::set_auth(None)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WakeProbe {
    Ready,
    NotReady,
    TimedOut,
}

pub(crate) async fn wake_with<F, Fut>(
    budget: Duration,
    retry: Duration,
    mut probe: F,
) -> Result<(), AuthApiError>
where
    F: FnMut(Duration) -> Fut,
    Fut: Future<Output = WakeProbe>,
{
    let deadline = tokio::time::Instant::now() + budget;
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err(AuthApiError::Timeout);
        }
        match probe(remaining).await {
            WakeProbe::Ready => return Ok(()),
            WakeProbe::TimedOut => return Err(AuthApiError::Timeout),
            WakeProbe::NotReady => tokio::time::sleep(retry.min(remaining)).await,
        }
    }
}

pub(crate) async fn healthz_probe(
    client: &reqwest::Client,
    server: &str,
    remaining: Duration,
) -> WakeProbe {
    let started = tokio::time::Instant::now();
    match client
        .get(format!("{server}/healthz"))
        .timeout(remaining)
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => WakeProbe::Ready,
        Ok(response) => {
            tracing::debug!("server wake: /healthz returned {}", response.status());
            WakeProbe::NotReady
        }
        Err(error) if error.is_timeout() && started.elapsed() >= remaining => {
            tracing::debug!("server wake: /healthz timed out");
            WakeProbe::TimedOut
        }
        Err(error) => {
            tracing::debug!("server wake: /healthz failed: {}", error.without_url());
            WakeProbe::NotReady
        }
    }
}

pub async fn wake_server(server: &str, wake: WakeBudget) -> Result<(), AuthApiError> {
    let client = api_client_builder(wake.budget)
        .build()
        .map_err(|error| AuthApiError::Other(error.to_string()))?;
    wake_with(wake.budget, wake.retry, |remaining| {
        healthz_probe(&client, server, remaining)
    })
    .await
}

/// Render answers 502/503 while a sleeping instance spins up and then holds
/// requests for up to a minute, so the revoke wakes the server first and
/// waits as long as any API call; with a shorter budget a sign-out after 15
/// idle minutes never reached the server and the key stayed valid.
pub async fn revoke_api_key(server: String, token: String) -> bool {
    if let Err(error) = wake_server(&server, WakeBudget::default()).await {
        tracing::warn!("sign-out revoke: server did not wake: {error}");
        return false;
    }
    let client = match api_client_builder(SERVER_REQUEST_TIMEOUT).build() {
        Ok(client) => client,
        Err(error) => {
            tracing::warn!("sign-out revoke: {}", error.without_url());
            return false;
        }
    };
    let request =
        apply_desktop_headers(client.post(format!("{server}/api/auth/signout"))).bearer_auth(token);
    match request.send().await {
        Ok(response) if response.status().is_success() => true,
        Ok(response) => {
            tracing::warn!("sign-out revoke returned {}", response.status());
            false
        }
        Err(error) => {
            tracing::warn!("sign-out revoke failed: {}", error.without_url());
            false
        }
    }
}

pub fn apply_desktop_headers(mut request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    request = request
        .header("X-Cap-Desktop-Version", env!("CARGO_PKG_VERSION"))
        .header("X-Cap-Desktop-Features", "googleDriveUpload,gpui");
    if let Ok(secret) = std::env::var("VITE_VERCEL_AUTOMATION_BYPASS_SECRET")
        && !secret.is_empty()
    {
        request = request.header("x-vercel-protection-bypass", secret);
    }
    request
}

pub fn server_url() -> String {
    normalize_server_url(&store::GeneralSettings::load().server_url)
}

fn normalize_server_url(url: &str) -> String {
    let url = url.trim();
    if url.is_empty() {
        DEFAULT_SERVER_URL.to_string()
    } else {
        url.trim_end_matches('/').to_string()
    }
}

pub fn is_server_url_custom() -> bool {
    !has_same_origin(&server_url(), DEFAULT_SERVER_URL)
}

#[derive(Clone)]
pub(crate) struct UploadRequestContext {
    server_url: String,
    owner_id: String,
}

tokio::task_local! {
    static UPLOAD_REQUEST: UploadRequestContext;
}

impl UploadRequestContext {
    pub(crate) fn for_upload(
        server_url: &str,
        owner_id: Option<&str>,
    ) -> Result<Self, AuthApiError> {
        let context = Self {
            server_url: server_url.to_string(),
            owner_id: owner_id
                .filter(|id| !id.is_empty())
                .ok_or(AuthApiError::InvalidAuthentication)?
                .to_string(),
        };
        context.credentials()?;
        Ok(context)
    }

    fn credentials_from(
        &self,
        current_server: &str,
        current_auth: &serde_json::Map<String, Value>,
    ) -> Result<String, AuthApiError> {
        if !has_same_origin(current_server, &self.server_url)
            || current_auth.get("user_id").and_then(Value::as_str) != Some(self.owner_id.as_str())
        {
            return Err(AuthApiError::InvalidAuthentication);
        }
        current_auth
            .get("secret")
            .and_then(Value::as_object)
            .and_then(|secret| secret.get("api_key").or_else(|| secret.get("token")))
            .and_then(Value::as_str)
            .filter(|token| !token.is_empty())
            .map(str::to_string)
            .ok_or(AuthApiError::InvalidAuthentication)
    }

    fn credentials(&self) -> Result<String, AuthApiError> {
        self.credentials_from(&server_url(), &store::store_section("auth"))
    }

    pub(crate) async fn run<F: std::future::Future>(self, future: F) -> F::Output {
        UPLOAD_REQUEST.scope(self, future).await
    }
}

/// Idle API connections are dropped after 4 s, before the 5 s keep-alive
/// timeout of a self-hosted Node server, so a request is never sent on a
/// connection the server is closing.
pub(crate) const API_POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(4);
/// The shared API client is rebuilt this often, so system proxy changes still
/// apply. It is wall clock time, which counts a sleep where the pool's idle
/// clock does not, so calls after a longer sleep start on new connections.
const API_CLIENT_MAX_AGE: Duration = Duration::from_secs(30);

fn api_client_builder(timeout: Duration) -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(timeout)
}

/// Multipart uploads hold their own client and drop it when the upload ends,
/// so a later upload never starts on a pooled connection from an earlier
/// network (#2522).
pub fn api_client() -> Result<reqwest::Client, AuthApiError> {
    api_client_builder(UPLOAD_CLIENT_TIMEOUT)
        .build()
        .map_err(|error| AuthApiError::Other(error.to_string()))
}

static SHARED_API_CLIENT: Mutex<Option<(std::time::SystemTime, reqwest::Client)>> =
    Mutex::new(None);

#[cfg(test)]
pub(crate) static DEEP_LINK_TEST_LOCK: Mutex<()> = Mutex::new(());

/// A Tokio runtime whose threads read and write the given test store: the
/// store override is thread-local, so without it work spawned through
/// `gpui_tokio` (plan refresh, profile fetch) reads the real user store and
/// can send the real API key.
#[cfg(test)]
pub(crate) fn store_isolated_runtime(store: std::path::PathBuf) -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .on_thread_start(move || store::set_test_tauri_store_path(Some(store.clone())))
        .build()
        .unwrap()
}

#[cfg(test)]
pub(crate) fn deep_link_armed() -> bool {
    deep_link_slot()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .is_some()
}

/// Held by every test that resets the shared client or counts its
/// connections, so a reset on one thread cannot land in another's count.
#[cfg(test)]
pub(crate) static SHARED_API_CLIENT_TEST_LOCK: tokio::sync::Mutex<()> =
    tokio::sync::Mutex::const_new(());

/// Drops the shared client, as quitting the app does, for tests that model a
/// relaunch.
#[cfg(test)]
pub(crate) fn reset_shared_api_client() {
    *SHARED_API_CLIENT
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = None;
}

/// The client `authed_request` uses. Calls close together, like Instant
/// presigns about once a second or the requests after a recording stops,
/// reuse its open connections instead of each paying a TCP and TLS handshake.
fn shared_api_client() -> Result<reqwest::Client, AuthApiError> {
    let mut shared = SHARED_API_CLIENT
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if let Some((built, client)) = shared.as_ref()
        && built.elapsed().is_ok_and(|age| age < API_CLIENT_MAX_AGE)
    {
        return Ok(client.clone());
    }
    let client = api_client_builder(SERVER_REQUEST_TIMEOUT)
        .pool_idle_timeout(API_POOL_IDLE_TIMEOUT)
        .build()
        .map_err(|error| AuthApiError::Other(error.to_string()))?;
    *shared = Some((std::time::SystemTime::now(), client.clone()));
    Ok(client)
}

pub async fn authed_request(
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<reqwest::Response, AuthApiError> {
    authed_request_with(&shared_api_client()?, method, path, body).await
}

pub async fn authed_request_with(
    client: &reqwest::Client,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<reqwest::Response, AuthApiError> {
    let (server, token) = if let Ok(context) = UPLOAD_REQUEST.try_with(Clone::clone) {
        let token = context.credentials()?;
        (context.server_url, token)
    } else {
        let auth = store::auth_snapshot();
        (
            normalize_server_url(&auth.server_url),
            auth.token.ok_or(AuthApiError::InvalidAuthentication)?,
        )
    };
    let url = format!("{server}{path}");
    let mut request = client.request(method, url);
    request = apply_desktop_headers(request).bearer_auth(token);
    if let Some(body) = body {
        request = request
            .header("Content-Type", "application/json")
            .json(&body);
    }
    let response = request.send().await.map_err(|error| {
        if error.is_timeout() {
            AuthApiError::Timeout
        } else {
            AuthApiError::Other(error.to_string())
        }
    })?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(AuthApiError::InvalidAuthentication);
    }
    Ok(response)
}

pub fn process_auth_data(params: AuthParams) -> Result<(), String> {
    let (secret, user_id) = match params {
        AuthParams::ApiKey { api_key, user_id } => (json!({ "api_key": api_key }), user_id),
        AuthParams::Session {
            token,
            user_id,
            expires,
        } => (json!({ "token": token, "expires": expires }), user_id),
    };
    if !store::set_auth(Some(json!({
        "secret": secret,
        "user_id": user_id,
        "plan": null,
    }))) {
        return Err("Failed to persist auth session".into());
    }
    Ok(())
}

pub async fn update_auth_plan() -> Result<(), AuthApiError> {
    let snapshot = store::auth_snapshot();
    if !snapshot.signed_in() {
        return Err(AuthApiError::InvalidAuthentication);
    }
    let account = auth_identity(&store::store_section("auth"));

    let mut plan = None;
    if !snapshot.plan_manual {
        match authed_request(reqwest::Method::GET, "/api/desktop/plan", None).await {
            Ok(response) if response.status().is_success() => {
                if let Ok(body) = response.json::<Value>().await
                    && let Some(upgraded) = body.get("upgraded").and_then(Value::as_bool)
                {
                    plan = Some(json!({
                        "upgraded": upgraded,
                        "manual": false,
                        "last_checked": chrono::Utc::now().timestamp() as i32,
                    }));
                }
            }
            Ok(response) => tracing::warn!("Plan fetch returned {}", response.status()),
            Err(error) => tracing::warn!("Failed to fetch plan: {error}"),
        }
    }

    let mut organizations = None;
    let mut organizations_failed = false;
    match authed_request(reqwest::Method::GET, "/api/desktop/organizations", None).await {
        Ok(response) if response.status().is_success() => {
            if let Ok(orgs) = response.json::<Value>().await {
                organizations = Some(orgs);
            }
        }
        Ok(response) => tracing::warn!("Organizations fetch returned {}", response.status()),
        Err(error) => {
            tracing::warn!("Failed to fetch organizations: {error}");
            organizations_failed = true;
        }
    }

    // Merged into the auth section as it is on disk now, and only if it still
    // belongs to the account these responses are for: a sign-out or account
    // switch during the requests must not be overwritten by the old session.
    let mut stale = false;
    let persisted = store::update_store_section("auth", |auth| {
        if account.is_none() || auth_identity(auth) != account {
            stale = true;
            return false;
        }
        if let Some(plan) = plan {
            auth.insert("plan".into(), plan);
        }
        let now = json!(chrono::Utc::now().timestamp() as i32);
        if let Some(orgs) = organizations {
            auth.insert("organizations".into(), orgs);
            auth.insert("organizations_updated_at".into(), now);
        } else if organizations_failed
            && auth
                .get("organizations")
                .and_then(Value::as_array)
                .is_none_or(Vec::is_empty)
        {
            auth.insert("organizations_updated_at".into(), now);
        }
        true
    });
    if stale {
        return Err(AuthApiError::InvalidAuthentication);
    }
    if !persisted {
        return Err(AuthApiError::Other("Failed to persist auth plan".into()));
    }
    Ok(())
}

fn auth_identity(auth: &serde_json::Map<String, Value>) -> Option<(Value, Value)> {
    Some((auth.get("user_id")?.clone(), auth.get("secret")?.clone()))
}

struct LocalCallback {
    port: u16,
    complete: flume::Receiver<AuthParams>,
}

const MAX_CALLBACK_CONNECTIONS: usize = 8;
const CALLBACK_REQUEST_DEADLINE: Duration = Duration::from_secs(30);

fn start_local_callback(control: Arc<CallbackControl>) -> std::io::Result<LocalCallback> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    let (tx, rx) = flume::bounded(1);
    std::thread::Builder::new()
        .name("cap-sign-in-callback".into())
        .spawn(move || serve_local_callback(listener, port, control, &tx))?;
    Ok(LocalCallback { port, complete: rx })
}

fn serve_local_callback(
    listener: TcpListener,
    port: u16,
    control: Arc<CallbackControl>,
    tx: &flume::Sender<AuthParams>,
) {
    let started = Instant::now();
    let mut completed_at = None;
    let active = Arc::new(AtomicUsize::new(0));
    loop {
        if control.stop.load(Ordering::Acquire) {
            return;
        }
        if control.completed.load(Ordering::Acquire)
            && completed_at.get_or_insert_with(Instant::now).elapsed() >= CALLBACK_LINGER
        {
            return;
        }
        if started.elapsed() >= SIGN_IN_TIMEOUT + CALLBACK_LINGER {
            return;
        }
        match listener.accept() {
            Ok((stream, _)) => {
                // A browser needs one or two connections; anything local
                // holding more open must not pin a thread each.
                if active.load(Ordering::Acquire) >= MAX_CALLBACK_CONNECTIONS {
                    drop(stream);
                    continue;
                }
                active.fetch_add(1, Ordering::AcqRel);
                let tx = tx.clone();
                let connection_active = active.clone();
                let control = control.clone();
                let spawned = std::thread::Builder::new()
                    .name("cap-sign-in-request".into())
                    .spawn(move || {
                        handle_callback_connection(stream, port, &control, &tx);
                        connection_active.fetch_sub(1, Ordering::AcqRel);
                    });
                if let Err(error) = spawned {
                    active.fetch_sub(1, Ordering::AcqRel);
                    tracing::warn!("sign-in callback connection thread: {error}");
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(error) => {
                tracing::warn!("sign-in callback accept: {error}");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
}

fn handle_callback_connection(
    mut stream: TcpStream,
    port: u16,
    control: &CallbackControl,
    tx: &flume::Sender<AuthParams>,
) {
    // BSD sockets inherit O_NONBLOCK from the listener, so on macOS a stream
    // accepted from the non-blocking listener reads WouldBlock until the
    // browser's request bytes land. Treating that as a failed read dropped the
    // callback and left sign-in waiting forever.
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
    let url = format!("http://127.0.0.1:{port}{target}");
    let (status, body) = match parse_auth_params(&url) {
        None => ("404 Not Found", NOT_FOUND_HTML),
        Some(_) if !control.accepts(&url) => {
            tracing::warn!("sign-in callback refused: its state is missing or does not match");
            ("400 Bad Request", STATE_MISMATCH_HTML)
        }
        Some(params) => {
            let _ = tx.try_send(params);
            ("200 OK", CALLBACK_HTML)
        }
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store, no-cache, must-revalidate\r\nPragma: no-cache\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
}

/// The request target of an HTTP/1 request, after reading the whole header
/// block: closing a socket with unread request bytes makes the kernel answer
/// with a reset, which browsers show as an error page instead of ours.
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
    let _method = parts.next()?;
    let target = parts.next()?;
    target.starts_with('/').then(|| target.to_string())
}

fn deep_link_slot() -> &'static Mutex<Option<DeepLinkSlot>> {
    DEEP_LINK.get_or_init(|| Mutex::new(None))
}

pub fn should_use_local_server_session(configured: &str) -> bool {
    if cfg!(debug_assertions) {
        return true;
    }
    !has_same_origin(configured, DEFAULT_SERVER_URL)
}

pub fn has_same_origin(left: &str, right: &str) -> bool {
    match (origin_of(left), origin_of(right)) {
        (Some(left), Some(right)) => left == right,
        _ => false,
    }
}

fn origin_of(value: &str) -> Option<String> {
    let url = reqwest::Url::parse(value).ok()?;
    Some(url.origin().ascii_serialization())
}

pub fn parse_auth_params(url: &str) -> Option<AuthParams> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let query = query_map(&parsed);
    if let Some(api_key) = query.get("api_key")
        && let Some(user_id) = query.get("user_id")
    {
        return Some(AuthParams::ApiKey {
            api_key: api_key.clone(),
            user_id: user_id.clone(),
        });
    }
    if let Some(token) = query.get("token")
        && let Some(user_id) = query.get("user_id")
    {
        let expires = query
            .get("expires")
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        return Some(AuthParams::Session {
            token: token.clone(),
            user_id: user_id.clone(),
            expires,
        });
    }
    None
}

fn callback_state_matches(url: &str, expected: Option<&str>) -> bool {
    let Some(expected) = expected else {
        return false;
    };
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return false;
    };
    query_map(&parsed).get("state").is_some_and(|state| {
        loom_core::youtube::oauth::constant_time_eq(state.as_bytes(), expected.as_bytes())
    })
}

fn query_map(url: &reqwest::Url) -> HashMap<String, String> {
    url.query_pairs()
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect()
}

#[cfg(test)]
mod server_change_tests;

#[cfg(test)]
mod sign_in_contract_tests;

#[cfg(test)]
mod tests {
    use super::*;

    const TEST_STATE: &str = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_ABCDE";

    #[test]
    fn parses_api_key_callback() {
        let params =
            parse_auth_params("http://127.0.0.1:4280/?type=api_key&api_key=key-1&user_id=user-1")
                .expect("api key");
        assert_eq!(
            params,
            AuthParams::ApiKey {
                api_key: "key-1".into(),
                user_id: "user-1".into(),
            }
        );
    }

    #[test]
    fn parses_session_deep_link() {
        let params = parse_auth_params("cosmoxyn-loom://auth?token=tok&user_id=user-2&expires=9")
            .expect("session");
        assert_eq!(
            params,
            AuthParams::Session {
                token: "tok".into(),
                user_id: "user-2".into(),
                expires: 9,
            }
        );
    }

    fn request(port: u16, delay: Duration, request: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let (head, tail) = request.split_at(request.len() / 2);
        std::thread::sleep(delay);
        stream.write_all(head.as_bytes()).unwrap();
        std::thread::sleep(delay);
        stream.write_all(tail.as_bytes()).unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
    }

    #[test]
    fn loopback_callback_survives_a_slow_browser_and_keeps_serving() {
        let control = Arc::new(CallbackControl::new(TEST_STATE.into()));
        let local = start_local_callback(control.clone()).unwrap();

        let unrelated = request(
            local.port,
            Duration::ZERO,
            "GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        );
        assert!(unrelated.starts_with("HTTP/1.1 404"), "{unrelated}");
        assert!(local.complete.try_recv().is_err());

        let callback = request(
            local.port,
            Duration::from_millis(300),
            &format!(
                "GET /?type=api_key&api_key=key-1&user_id=user-1&state={TEST_STATE} HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept: text/html\r\n\r\n"
            ),
        );
        assert!(callback.starts_with("HTTP/1.1 200"), "{callback}");
        assert!(callback.contains("signed in"));
        assert_eq!(
            local.complete.recv_timeout(Duration::from_secs(5)).unwrap(),
            AuthParams::ApiKey {
                api_key: "key-1".into(),
                user_id: "user-1".into(),
            }
        );

        control.completed.store(true, Ordering::Release);
        let fallback = request(
            local.port,
            Duration::ZERO,
            &format!(
                "GET /?type=api_key&api_key=key-1&user_id=user-1&state={TEST_STATE} HTTP/1.1\r\n\r\n"
            ),
        );
        assert!(fallback.starts_with("HTTP/1.1 200"), "{fallback}");
        control.stop.store(true, Ordering::Release);
    }

    fn far_future() -> Instant {
        Instant::now() + Duration::from_secs(60)
    }

    #[test]
    fn a_request_past_its_deadline_is_dropped() {
        let mut slow = "GET /?api_key=k HTTP/1.1\r\n\r\n".as_bytes();
        assert_eq!(read_request_target(&mut slow, Instant::now()), None);
    }

    #[test]
    fn request_target_needs_a_path() {
        let mut ok = "GET /?api_key=k HTTP/1.1\r\nHost: x\r\n\r\n".as_bytes();
        assert_eq!(
            read_request_target(&mut ok, far_future()).as_deref(),
            Some("/?api_key=k")
        );
        let mut absolute = "GET http://evil/ HTTP/1.1\r\n\r\n".as_bytes();
        assert_eq!(read_request_target(&mut absolute, far_future()), None);
        let mut empty = "".as_bytes();
        assert_eq!(read_request_target(&mut empty, far_future()), None);
    }

    #[test]
    fn sign_in_url_omits_a_missing_port_and_ends_with_the_state() {
        assert_eq!(
            sign_in_request_url("https://loom.example.test", Some(4280), false, TEST_STATE),
            format!(
                "https://loom.example.test/api/desktop/session/request?type=api_key&port=4280&platform=desktop&state={TEST_STATE}"
            )
        );
        assert_eq!(
            sign_in_request_url("http://localhost:3000", None, true, TEST_STATE),
            format!(
                "http://localhost:3000/api/desktop/session/request?type=api_key&platform=web&state={TEST_STATE}"
            )
        );
    }

    #[test]
    fn a_finished_session_only_clears_its_own_deep_link_slot() {
        let _guard = DEEP_LINK_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let (old_tx, old_rx) = flume::bounded(1);
        let old = SignInSession {
            url: String::new(),
            id: u64::MAX - 1,
            local: None,
            deep: old_rx,
            callback: Arc::new(CallbackControl::new(TEST_STATE.into())),
        };
        drop(old_tx);
        let (new_tx, new_rx) = flume::bounded(1);
        *deep_link_slot().lock().unwrap() = Some(DeepLinkSlot {
            session: u64::MAX,
            tx: new_tx,
        });
        drop(old);
        submit_deep_link("cosmoxyn-loom://signin?api_key=k&user_id=u");
        assert_eq!(
            new_rx.try_recv().unwrap(),
            "cosmoxyn-loom://signin?api_key=k&user_id=u"
        );
        *deep_link_slot().lock().unwrap() = None;
    }

    #[test]
    fn dt02_sign_in_deep_link_accepts_only_the_app_scheme() {
        let _guard = DEEP_LINK_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let (tx, rx) = flume::bounded(8);
        *deep_link_slot().lock().unwrap() = Some(DeepLinkSlot {
            session: u64::MAX - 2,
            tx,
        });
        submit_deep_link("cap-desktop://signin?api_key=bad&user_id=u");
        submit_deep_link("cap://signin?api_key=bad&user_id=u");
        submit_deep_link("cosmoxyn-loom-evil://signin?api_key=bad&user_id=u");
        submit_deep_link("cosmoxyn-loom://signin?api_key=k&user_id=u");
        let received: Vec<String> = rx.try_iter().collect();
        *deep_link_slot().lock().unwrap() = None;
        assert_eq!(received, ["cosmoxyn-loom://signin?api_key=k&user_id=u"]);
        assert_eq!(
            parse_auth_params(&received[0]),
            Some(AuthParams::ApiKey {
                api_key: "k".into(),
                user_id: "u".into(),
            })
        );
    }

    #[test]
    fn dt03_a_custom_server_url_in_settings_wins() {
        let directory = tempfile::tempdir().unwrap();
        store::set_test_tauri_store_path(Some(directory.path().join("store")));
        let empty = server_url();
        assert!(store::set_store_setting(
            store::GENERAL_SETTINGS,
            "serverUrl",
            "https://custom.example.test/".into()
        ));
        let custom = server_url();
        assert!(store::set_store_setting(
            store::GENERAL_SETTINGS,
            "serverUrl",
            "   ".into()
        ));
        let blank = server_url();
        store::set_test_tauri_store_path(None);
        assert_eq!(empty, crate::app_identity::DEFAULT_SERVER_URL);
        assert_eq!(custom, "https://custom.example.test");
        assert_eq!(blank, crate::app_identity::DEFAULT_SERVER_URL);
    }

    #[tokio::test(start_paused = true)]
    async fn dt05_wake_waits_for_a_server_that_answers_after_60_seconds() {
        let start = tokio::time::Instant::now();
        let probes = std::cell::Cell::new(0);
        let woke = wake_with(SERVER_WAKE_TIMEOUT, SERVER_WAKE_RETRY, |_| {
            probes.set(probes.get() + 1);
            let ready = start.elapsed() >= Duration::from_secs(60);
            async move {
                if ready {
                    WakeProbe::Ready
                } else {
                    WakeProbe::NotReady
                }
            }
        })
        .await;
        let elapsed = start.elapsed();
        assert!(woke.is_ok(), "{woke:?}");
        assert!(
            (Duration::from_secs(60)..=Duration::from_secs(62)).contains(&elapsed),
            "{elapsed:?}"
        );
        assert_eq!(probes.get(), 31);
    }

    #[tokio::test(start_paused = true)]
    async fn dt05_wake_gives_up_after_90_seconds() {
        let start = tokio::time::Instant::now();
        let budgets = std::cell::RefCell::new(Vec::new());
        let woke = wake_with(SERVER_WAKE_TIMEOUT, SERVER_WAKE_RETRY, |remaining| {
            budgets.borrow_mut().push(remaining);
            async { WakeProbe::NotReady }
        })
        .await;
        let elapsed = start.elapsed();
        assert!(matches!(woke, Err(AuthApiError::Timeout)), "{woke:?}");
        assert!(
            (Duration::from_secs(90)..=Duration::from_secs(92)).contains(&elapsed),
            "{elapsed:?}"
        );
        let budgets = budgets.into_inner();
        assert_eq!(budgets.first(), Some(&SERVER_WAKE_TIMEOUT));
        assert!(budgets.windows(2).all(|pair| pair[1] < pair[0]));
        assert!(budgets.iter().all(|budget| !budget.is_zero()));
    }

    #[tokio::test(start_paused = true)]
    async fn dt05_wake_stops_when_a_probe_uses_the_whole_budget() {
        let start = tokio::time::Instant::now();
        let probes = std::cell::Cell::new(0);
        let woke = wake_with(SERVER_WAKE_TIMEOUT, SERVER_WAKE_RETRY, |_| {
            probes.set(probes.get() + 1);
            async { WakeProbe::TimedOut }
        })
        .await;
        assert!(matches!(woke, Err(AuthApiError::Timeout)), "{woke:?}");
        assert_eq!(probes.get(), 1);
        assert_eq!(start.elapsed(), Duration::ZERO);
    }

    #[tokio::test]
    async fn dt05_wake_server_retries_until_healthz_is_ok() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        let mock = tokio::spawn(async move {
            let mut heads = Vec::new();
            for status in ["503 Service Unavailable", "502 Bad Gateway", "200 OK"] {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut head = Vec::new();
                while !head.ends_with(b"\r\n\r\n") {
                    head.push(stream.read_u8().await.unwrap());
                }
                let body = if status == "200 OK" {
                    r#"{"ok":true}"#
                } else {
                    "waking"
                };
                stream
                    .write_all(
                        format!(
                            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
                heads.push(String::from_utf8(head).unwrap().to_ascii_lowercase());
            }
            heads
        });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let woke = wake_with(
            Duration::from_secs(10),
            Duration::from_millis(50),
            |remaining| healthz_probe(&client, &server, remaining),
        )
        .await;
        assert!(woke.is_ok(), "{woke:?}");
        let heads = tokio::time::timeout(Duration::from_secs(5), mock)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(heads.len(), 3);
        for head in heads {
            assert!(head.starts_with("get /healthz http/1.1\r\n"), "{head}");
            assert!(!head.contains("authorization:"), "{head}");
            assert!(!head.contains("x-cap-desktop"), "{head}");
        }
    }

    #[tokio::test]
    async fn dt05_healthz_probe_treats_a_refused_connection_as_not_ready() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        assert_eq!(
            healthz_probe(&client, &server, Duration::from_secs(5)).await,
            WakeProbe::NotReady
        );
    }

    #[tokio::test]
    async fn dt05_healthz_probe_times_out_only_at_the_end_of_its_budget() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        let held = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            tokio::time::sleep(Duration::from_secs(5)).await;
            drop(stream);
        });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let start = tokio::time::Instant::now();
        assert_eq!(
            healthz_probe(&client, &server, Duration::from_millis(300)).await,
            WakeProbe::TimedOut
        );
        assert!(start.elapsed() >= Duration::from_millis(300));
        held.abort();
    }

    async fn silent_server() -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        let held = tokio::spawn(async move {
            let mut streams = Vec::new();
            while let Ok((stream, _)) = listener.accept().await {
                streams.push(stream);
            }
        });
        (server, held)
    }

    #[tokio::test]
    async fn dt05_healthz_probe_retries_after_a_timeout_shorter_than_its_budget() {
        let (server, held) = silent_server().await;
        let client = reqwest::Client::builder()
            .no_proxy()
            .read_timeout(Duration::from_millis(100))
            .build()
            .unwrap();
        let start = tokio::time::Instant::now();
        assert_eq!(
            healthz_probe(&client, &server, Duration::from_secs(5)).await,
            WakeProbe::NotReady
        );
        assert!(
            start.elapsed() < Duration::from_secs(1),
            "{:?}",
            start.elapsed()
        );
        held.abort();
    }

    #[tokio::test]
    async fn dt05_wake_keeps_probing_after_early_timeouts_until_its_budget_ends() {
        let (server, held) = silent_server().await;
        let client = reqwest::Client::builder()
            .no_proxy()
            .read_timeout(Duration::from_millis(100))
            .build()
            .unwrap();
        let probes = std::cell::Cell::new(0);
        let start = tokio::time::Instant::now();
        let woke = wake_with(
            Duration::from_millis(600),
            Duration::from_millis(50),
            |remaining| {
                probes.set(probes.get() + 1);
                healthz_probe(&client, &server, remaining)
            },
        )
        .await;
        assert!(matches!(woke, Err(AuthApiError::Timeout)), "{woke:?}");
        assert!(probes.get() > 1, "{}", probes.get());
        assert!(start.elapsed() >= Duration::from_millis(600));
        assert!(start.elapsed() < Duration::from_secs(3));
        held.abort();
    }

    #[tokio::test]
    async fn dt05_wake_server_gives_up_within_a_short_budget() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let start = tokio::time::Instant::now();
        let woke = wake_server(
            &server,
            WakeBudget {
                budget: Duration::from_millis(300),
                retry: Duration::from_millis(50),
            },
        )
        .await;
        assert!(matches!(woke, Err(AuthApiError::Timeout)), "{woke:?}");
        assert!(start.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn dt05_the_default_wake_budget_is_90_seconds_every_2_seconds() {
        assert_eq!(
            WakeBudget::default(),
            WakeBudget {
                budget: Duration::from_secs(90),
                retry: Duration::from_secs(2),
            }
        );
        assert_eq!(SERVER_REQUEST_TIMEOUT, Duration::from_secs(90));
    }

    #[test]
    fn dt05_a_new_session_arms_the_callbacks_and_dropping_it_disarms_them() {
        let _guard = DEEP_LINK_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        *deep_link_slot().lock().unwrap() = None;
        let session = begin_sign_in("http://127.0.0.1:9").unwrap();
        assert!(deep_link_armed());
        let port = reqwest::Url::parse(&session.url)
            .unwrap()
            .query_pairs()
            .find(|(key, _)| key == "port")
            .and_then(|(_, port)| port.parse::<u16>().ok())
            .expect("loopback port");
        assert!(TcpStream::connect(("127.0.0.1", port)).is_ok());
        drop(session);
        assert!(!deep_link_armed());
        let deadline = Instant::now() + Duration::from_secs(5);
        while TcpStream::connect(("127.0.0.1", port)).is_ok() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
    }

    #[test]
    fn dt05_a_session_takes_the_woken_server_as_given() {
        let _guard = DEEP_LINK_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let session = begin_sign_in("https://woken.example.test").unwrap();
        assert!(
            session.url.starts_with(
                "https://woken.example.test/api/desktop/session/request?type=api_key&port="
            ),
            "{}",
            session.url
        );
    }

    #[test]
    fn deep_links_without_a_pending_sign_in_are_dropped() {
        let _guard = DEEP_LINK_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        *deep_link_slot().lock().unwrap() = None;
        submit_deep_link("cosmoxyn-loom://signin?api_key=k&user_id=u");
        assert!(!deep_link_armed());
    }

    #[test]
    fn parse_auth_params_needs_a_user_id_and_a_credential() {
        assert_eq!(parse_auth_params("cosmoxyn-loom://signin?api_key=k"), None);
        assert_eq!(parse_auth_params("cosmoxyn-loom://signin?user_id=u"), None);
        assert_eq!(parse_auth_params("cosmoxyn-loom://signin?token=t"), None);
        assert_eq!(parse_auth_params("not a url"), None);
        assert_eq!(
            parse_auth_params("cosmoxyn-loom://signin?api_key=k&token=t&user_id=u"),
            Some(AuthParams::ApiKey {
                api_key: "k".into(),
                user_id: "u".into(),
            })
        );
        assert_eq!(
            parse_auth_params("cosmoxyn-loom://auth?token=t&user_id=u&expires=soon"),
            Some(AuthParams::Session {
                token: "t".into(),
                user_id: "u".into(),
                expires: 0,
            })
        );
        assert_eq!(
            parse_auth_params("http://127.0.0.1:1/?api_key=a%2Bb%3D&user_id=u%201"),
            Some(AuthParams::ApiKey {
                api_key: "a+b=".into(),
                user_id: "u 1".into(),
            })
        );
    }

    #[test]
    fn the_loopback_callback_answers_404_without_credentials_and_stays_open() {
        let control = Arc::new(CallbackControl::new(TEST_STATE.into()));
        let local = start_local_callback(control.clone()).unwrap();
        for target in ["/", "/?api_key=k", "/?user_id=u", "/?state=x"] {
            let response = request(
                local.port,
                Duration::ZERO,
                &format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"),
            );
            assert!(response.starts_with("HTTP/1.1 404"), "{target}: {response}");
            assert!(response.contains("Cache-Control: no-store"), "{response}");
        }
        assert!(local.complete.try_recv().is_err());
        control.stop.store(true, Ordering::Release);
    }

    #[test]
    fn the_signed_in_page_is_not_cached_and_names_the_app() {
        assert!(CALLBACK_HTML.contains("Cosmoxyn Loom"));
        assert!(!CALLBACK_HTML.contains("Cap"));
        assert!(CALLBACK_HTML.contains("no-store"));
    }

    #[test]
    fn server_urls_are_normalized_without_a_trailing_slash() {
        assert_eq!(
            normalize_server_url("https://loom.example.test///"),
            "https://loom.example.test"
        );
        assert_eq!(
            normalize_server_url("  https://loom.example.test/  "),
            "https://loom.example.test"
        );
        assert_eq!(normalize_server_url(""), DEFAULT_SERVER_URL);
    }

    #[test]
    fn plan_refresh_identity_tracks_account_and_credential() {
        let signed_in = json!({"user_id":"u","secret":{"api_key":"k"},"plan":null});
        let refreshed_plan =
            json!({"user_id":"u","secret":{"api_key":"k"},"plan":{"upgraded":true}});
        let other_key = json!({"user_id":"u","secret":{"api_key":"k2"}});
        let identity = |value: &Value| auth_identity(value.as_object().unwrap());
        assert!(identity(&signed_in).is_some());
        assert_eq!(identity(&signed_in), identity(&refreshed_plan));
        assert_ne!(identity(&signed_in), identity(&other_key));
        assert_eq!(identity(&json!({})), None);
    }

    #[test]
    fn ignores_unrelated_urls() {
        assert!(parse_auth_params("http://127.0.0.1:1/health").is_none());
    }

    fn state_of(url: &str) -> String {
        reqwest::Url::parse(url)
            .unwrap()
            .query_pairs()
            .find(|(key, _)| key == "state")
            .map(|(_, state)| state.into_owned())
            .expect("state")
    }

    fn port_of(url: &str) -> u16 {
        reqwest::Url::parse(url)
            .unwrap()
            .query_pairs()
            .find(|(key, _)| key == "port")
            .and_then(|(_, port)| port.parse().ok())
            .expect("loopback port")
    }

    fn get(port: u16, target: &str) -> String {
        request(
            port,
            Duration::ZERO,
            &format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"),
        )
    }

    #[test]
    fn each_sign_in_attempt_sends_its_own_256_bit_state() {
        let _guard = DEEP_LINK_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let first = begin_sign_in("http://127.0.0.1:9").unwrap();
        let first_state = state_of(&first.url);
        drop(first);
        let second = begin_sign_in("http://127.0.0.1:9").unwrap();
        let second_state = state_of(&second.url);
        drop(second);
        for state in [&first_state, &second_state] {
            assert_eq!(state.len(), 43, "{state}");
            assert!(
                state
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'),
                "{state}"
            );
        }
        assert_ne!(first_state, second_state);
    }

    #[test]
    fn callback_state_is_compared_exactly() {
        let state = Some(TEST_STATE);
        let url = |query: &str| format!("http://127.0.0.1:1/?api_key=k&user_id=u{query}");
        assert!(callback_state_matches(
            &url(&format!("&state={TEST_STATE}")),
            state
        ));
        assert!(!callback_state_matches(&url(""), state));
        assert!(!callback_state_matches(&url("&state="), state));
        assert!(!callback_state_matches(
            &url(&format!("&state={}", &TEST_STATE[1..])),
            state
        ));
        assert!(!callback_state_matches(
            &url(&format!("&state={TEST_STATE}x")),
            state
        ));
        let mut flipped = TEST_STATE.to_string();
        flipped.replace_range(0..1, "B");
        assert!(!callback_state_matches(
            &url(&format!("&state={flipped}")),
            state
        ));
        assert!(!callback_state_matches(
            &url(&format!("&state={TEST_STATE}")),
            None
        ));
        assert!(!callback_state_matches("not a url", state));
    }

    #[test]
    fn the_loopback_refuses_a_missing_or_wrong_state_and_keeps_waiting() {
        let control = Arc::new(CallbackControl::new(TEST_STATE.into()));
        let local = start_local_callback(control.clone()).unwrap();
        let (logs, _logs_guard) = crate::loom_mock::LogCapture::start();
        for target in [
            "/?type=api_key&api_key=planted-key&user_id=planted-user".to_string(),
            "/?type=api_key&api_key=planted-key&user_id=planted-user&state=".to_string(),
            "/?type=api_key&api_key=planted-key&user_id=planted-user&state=wrong-state-value-000000000000000000000000".to_string(),
            format!("/?type=api_key&api_key=planted-key&user_id=planted-user&state={TEST_STATE}x"),
        ] {
            let response = get(local.port, &target);
            assert!(response.starts_with("HTTP/1.1 400"), "{target}: {response}");
            assert!(response.contains("Cache-Control: no-store"), "{response}");
            assert!(!response.contains("signed in"), "{response}");
        }
        assert!(local.complete.try_recv().is_err());

        let accepted = get(
            local.port,
            &format!("/?type=api_key&api_key=key-1&user_id=user-1&state={TEST_STATE}"),
        );
        assert!(accepted.starts_with("HTTP/1.1 200"), "{accepted}");
        assert_eq!(
            local.complete.recv_timeout(Duration::from_secs(5)).unwrap(),
            AuthParams::ApiKey {
                api_key: "key-1".into(),
                user_id: "user-1".into(),
            }
        );
        control.stop.store(true, Ordering::Release);
        logs.assert_never_logged(&[
            "planted-key".into(),
            "planted-user".into(),
            "wrong-state-value".into(),
            TEST_STATE.into(),
        ]);
    }

    #[test]
    fn a_session_accepts_only_its_own_state_on_the_loopback() {
        let _guard = DEEP_LINK_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let session = begin_sign_in("http://127.0.0.1:9").unwrap();
        let port = port_of(&session.url);
        let state = state_of(&session.url);
        let refused = get(port, "/?type=api_key&api_key=planted&user_id=u");
        assert!(refused.starts_with("HTTP/1.1 400"), "{refused}");
        let accepted = get(
            port,
            &format!("/?type=api_key&api_key=own&user_id=u&state={state}"),
        );
        assert!(accepted.starts_with("HTTP/1.1 200"), "{accepted}");
        let params = wait_for(&session, Duration::from_secs(5));
        assert_eq!(
            params,
            Ok(AuthParams::ApiKey {
                api_key: "own".into(),
                user_id: "u".into(),
            })
        );
        session.mark_completed();
        drop(session);
        let after = get(
            port,
            &format!("/?type=api_key&api_key=own&user_id=u&state={state}"),
        );
        assert!(after.starts_with("HTTP/1.1 400"), "{after}");
    }

    #[test]
    fn a_session_ignores_a_deep_link_with_a_missing_or_wrong_state() {
        let _guard = DEEP_LINK_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let session = begin_sign_in("http://127.0.0.1:9").unwrap();
        let state = state_of(&session.url);
        let (logs, _logs_guard) = crate::loom_mock::LogCapture::start();
        submit_deep_link("cosmoxyn-loom://signin?api_key=planted-key&user_id=planted-user");
        submit_deep_link(
            "cosmoxyn-loom://signin?api_key=planted-key&user_id=planted-user&state=wrong-state-value",
        );
        let waited = wait_for(&session, Duration::from_millis(300));
        assert_eq!(waited, Err(SignInWaitError::TimedOut));
        let text = logs.text();
        assert!(text.contains("sign-in deep link ignored"), "{text}");
        logs.assert_never_logged(&[
            "planted-key".into(),
            "planted-user".into(),
            "wrong-state-value".into(),
            state.clone(),
        ]);

        submit_deep_link(&format!(
            "cosmoxyn-loom://signin?api_key=own&user_id=u&state={state}"
        ));
        let waited = wait_for(&session, Duration::from_secs(5));
        assert_eq!(
            waited,
            Ok(AuthParams::ApiKey {
                api_key: "own".into(),
                user_id: "u".into(),
            })
        );
    }

    #[test]
    fn ending_an_attempt_clears_its_state() {
        let _guard = DEEP_LINK_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let session = begin_sign_in("http://127.0.0.1:9").unwrap();
        let control = session.callback.clone();
        assert!(control.expected_state().is_some());
        drop(session);
        assert_eq!(control.expected_state(), None);
    }

    fn wait_for(session: &SignInSession, timeout: Duration) -> Result<AuthParams, SignInWaitError> {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async { session.wait(tokio::time::sleep(timeout)).await })
    }

    #[test]
    fn local_session_for_custom_origin() {
        assert!(should_use_local_server_session("http://localhost:3000"));
        assert!(has_same_origin(
            "https://loom.example.test/",
            "https://loom.example.test"
        ));
        assert!(!has_same_origin(
            "https://loom.example.test",
            "http://localhost:3000"
        ));
    }
}

#[cfg(test)]
mod upload_context_tests {
    use super::*;

    #[test]
    fn upload_credentials_refresh_only_for_the_same_account_and_server() {
        let context = UploadRequestContext {
            server_url: "https://original.invalid".into(),
            owner_id: "owner".into(),
        };
        let original = json!({"user_id":"owner","secret":{"api_key":"original-credential"}})
            .as_object()
            .unwrap()
            .clone();
        assert_eq!(
            context
                .credentials_from("https://original.invalid", &original)
                .unwrap(),
            "original-credential"
        );
        let refreshed = json!({"user_id":"owner","secret":{"api_key":"refreshed-credential"}})
            .as_object()
            .unwrap()
            .clone();
        assert_eq!(
            context
                .credentials_from("https://original.invalid", &refreshed)
                .unwrap(),
            "refreshed-credential"
        );
        assert_eq!(
            context
                .credentials_from("https://original.invalid:443", &refreshed)
                .unwrap(),
            "refreshed-credential"
        );
        assert!(
            context
                .credentials_from("https://changed.invalid", &refreshed)
                .is_err()
        );
        let different_owner =
            json!({"user_id":"another-owner","secret":{"api_key":"different-credential"}})
                .as_object()
                .unwrap()
                .clone();
        assert!(
            context
                .credentials_from("https://original.invalid", &different_owner)
                .is_err()
        );
        assert!(
            context
                .credentials_from("https://original.invalid", &serde_json::Map::new())
                .is_err()
        );
    }
}
