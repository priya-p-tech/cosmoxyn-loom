use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use super::keychain::{KeychainError, SecretStore};

pub(crate) const STORE_SECTION: &str = "youtube";
pub(crate) const KEYCHAIN_SERVICE: &str = "com.cosmoxyn.loom.youtube";
pub(crate) const KEYCHAIN_ACCOUNT: &str = "refresh_token";

const TOKEN_MARGIN: Duration = Duration::from_secs(60);
const DEFAULT_TOKEN_LIFETIME: Duration = Duration::from_secs(3600);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Endpoints {
    pub auth: String,
    pub token: String,
    pub revoke: String,
    pub api: String,
    pub upload: String,
}

impl Endpoints {
    pub(crate) fn google() -> Self {
        Self {
            auth: "https://accounts.google.com/o/oauth2/v2/auth".to_string(),
            token: "https://oauth2.googleapis.com/token".to_string(),
            revoke: "https://oauth2.googleapis.com/revoke".to_string(),
            api: "https://www.googleapis.com/youtube/v3".to_string(),
            upload: "https://www.googleapis.com/upload/youtube/v3".to_string(),
        }
    }

    #[cfg(any(test, feature = "loom-test-endpoints"))]
    pub(crate) fn with_base(base: &str) -> Self {
        let base = base.trim_end_matches('/');
        Self {
            auth: format!("{base}/o/oauth2/v2/auth"),
            token: format!("{base}/token"),
            revoke: format!("{base}/revoke"),
            api: format!("{base}/youtube/v3"),
            upload: format!("{base}/upload/youtube/v3"),
        }
    }

    pub(crate) fn current() -> Result<Self, YouTubeError> {
        #[cfg(feature = "loom-test-endpoints")]
        {
            let api_base = std::env::var("LOOM_TEST_YOUTUBE_API_BASE").ok();
            let token_url = std::env::var("LOOM_TEST_GOOGLE_TOKEN_URL").ok();
            if let Some(endpoints) =
                Self::from_test_values(api_base.as_deref(), token_url.as_deref())?
            {
                return Ok(endpoints);
            }
        }
        Ok(Self::google())
    }

    #[cfg(any(test, feature = "loom-test-endpoints"))]
    pub(crate) fn from_test_values(
        api_base: Option<&str>,
        token_url: Option<&str>,
    ) -> Result<Option<Self>, YouTubeError> {
        let Some(api_base) = api_base.map(str::trim).filter(|value| !value.is_empty()) else {
            return Ok(None);
        };
        let base = loopback_url(api_base, false)?;
        let mut endpoints = Self::with_base(&base);
        if let Some(token_url) = token_url.map(str::trim).filter(|value| !value.is_empty()) {
            endpoints.token = loopback_url(token_url, true)?;
        }
        Ok(Some(endpoints))
    }
}

#[cfg(any(test, feature = "loom-test-endpoints"))]
fn loopback_url(value: &str, allow_path: bool) -> Result<String, YouTubeError> {
    let url = reqwest::Url::parse(value).map_err(|_| YouTubeError::NotConfigured)?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "localhost"));
    let plain = url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none();
    let path_ok = allow_path || url.path() == "/";
    if url.scheme() != "http" || !loopback || url.port().is_none() || !plain || !path_ok {
        return Err(YouTubeError::NotConfigured);
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ClientConfig {
    pub client_id: String,
    pub client_secret: String,
}

impl ClientConfig {
    pub(crate) fn from_build() -> Option<Self> {
        Self::from_values(
            option_env!("LOOM_GOOGLE_DESKTOP_CLIENT_ID"),
            option_env!("LOOM_GOOGLE_DESKTOP_CLIENT_SECRET"),
        )
    }

    fn from_values(client_id: Option<&str>, client_secret: Option<&str>) -> Option<Self> {
        let client_id = client_id.map(str::trim).filter(|id| !id.is_empty())?;
        Some(Self {
            client_id: client_id.to_string(),
            client_secret: client_secret.map(str::trim).unwrap_or_default().to_string(),
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Connection {
    pub channel_id: String,
    pub channel_title: String,
    pub channel_thumbnail_url: Option<String>,
    pub account_email: Option<String>,
    pub connected_at: i64,
    #[serde(default)]
    pub needs_reconnect: bool,
}

pub(crate) trait ConnectionStore: Send + Sync {
    fn current(&self) -> Option<Connection>;
    fn save(&self, connection: &Connection) -> bool;
    fn clear(&self) -> bool;
    fn mark_needs_reconnect(&self) -> bool;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum YouTubeError {
    NotConfigured,
    NotConnected,
    ReconnectRequired,
    Keychain(KeychainError),
    StateMismatch,
    AccessDenied,
    TimedOut,
    Cancelled,
    NoChannel,
    YouTubeOff,
    QuotaExceeded,
    UploadLimitExceeded,
    VideoTooLong,
    SessionExpired,
    Network(String),
    Http {
        status: u16,
        reason: Option<String>,
        message: String,
    },
    Io(String),
}

impl YouTubeError {
    pub(crate) fn is_retryable(&self) -> bool {
        match self {
            Self::Network(_) => true,
            Self::Http { status, reason, .. } => {
                matches!(status, 429 | 500..=599)
                    || matches!(
                        reason.as_deref(),
                        Some("rateLimitExceeded" | "userRateLimitExceeded" | "backendError")
                    )
            }
            _ => false,
        }
    }

    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::NotConfigured => "not_configured",
            Self::NotConnected => "not_connected",
            Self::ReconnectRequired => "reconnect_required",
            Self::Keychain(KeychainError::AccessDenied) => "keychain_denied",
            Self::Keychain(KeychainError::Unavailable(_)) => "keychain_unavailable",
            Self::StateMismatch => "state_mismatch",
            Self::AccessDenied => "access_denied",
            Self::TimedOut => "timed_out",
            Self::Cancelled => "cancelled",
            Self::NoChannel => "no_channel",
            Self::YouTubeOff => "youtube_off",
            Self::QuotaExceeded => "quota_exceeded",
            Self::UploadLimitExceeded => "upload_limit_exceeded",
            Self::VideoTooLong => "video_too_long",
            Self::SessionExpired => "session_expired",
            Self::Network(_) => "network",
            Self::Http { .. } => "http",
            Self::Io(_) => "io",
        }
    }

    pub(crate) fn network(error: &reqwest::Error) -> Self {
        let kind = if error.is_timeout() {
            "timed out"
        } else if error.is_connect() {
            "could not connect"
        } else {
            "connection failed"
        };
        Self::Network(kind.to_string())
    }
}

impl From<KeychainError> for YouTubeError {
    fn from(error: KeychainError) -> Self {
        Self::Keychain(error)
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Timeouts {
    pub api: Duration,
    pub chunk: Duration,
    pub revoke: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            api: Duration::from_secs(30),
            chunk: Duration::from_secs(5 * 60),
            revoke: Duration::from_secs(10),
        }
    }
}

struct CachedToken {
    access_token: String,
    expires_at: Instant,
}

pub(crate) struct YouTubeEnv {
    pub endpoints: Endpoints,
    pub client: ClientConfig,
    pub http: reqwest::Client,
    pub secrets: Arc<dyn SecretStore>,
    pub connections: Arc<dyn ConnectionStore>,
    pub timeouts: Timeouts,
    tokens: tokio::sync::Mutex<Option<CachedToken>>,
}

impl YouTubeEnv {
    pub(crate) fn new(
        endpoints: Endpoints,
        client: ClientConfig,
        secrets: Arc<dyn SecretStore>,
        connections: Arc<dyn ConnectionStore>,
    ) -> Self {
        Self {
            endpoints,
            client,
            http: http_client(),
            secrets,
            connections,
            timeouts: Timeouts::default(),
            tokens: tokio::sync::Mutex::new(None),
        }
    }

    pub(crate) async fn access_token(&self) -> Result<String, YouTubeError> {
        let mut cached = self.tokens.lock().await;
        if let Some(token) = cached.as_ref()
            && token.expires_at.saturating_duration_since(Instant::now()) > TOKEN_MARGIN
        {
            return Ok(token.access_token.clone());
        }
        self.refresh_into(&mut cached).await
    }

    pub(crate) async fn force_refresh(&self, rejected: &str) -> Result<String, YouTubeError> {
        let mut cached = self.tokens.lock().await;
        if let Some(token) = cached.as_ref()
            && token.access_token != rejected
            && token.expires_at.saturating_duration_since(Instant::now()) > TOKEN_MARGIN
        {
            return Ok(token.access_token.clone());
        }
        *cached = None;
        self.refresh_into(&mut cached).await
    }

    pub(crate) async fn forget_cached_token(&self) {
        *self.tokens.lock().await = None;
    }

    pub(crate) async fn remember_token(&self, access_token: &str, expires_in: Duration) {
        *self.tokens.lock().await = Some(CachedToken {
            access_token: access_token.to_string(),
            expires_at: Instant::now() + expires_in,
        });
    }

    pub(crate) async fn stored_refresh_token(&self) -> Result<Option<String>, YouTubeError> {
        let secrets = self.secrets.clone();
        blocking(move || secrets.get()).await
    }

    pub(crate) async fn store_refresh_token(&self, token: &str) -> Result<(), YouTubeError> {
        let secrets = self.secrets.clone();
        let token = token.to_string();
        blocking(move || secrets.set(&token)).await
    }

    pub(crate) async fn delete_refresh_token(&self) -> Result<(), YouTubeError> {
        let secrets = self.secrets.clone();
        blocking(move || secrets.delete()).await
    }

    async fn refresh_into(&self, cached: &mut Option<CachedToken>) -> Result<String, YouTubeError> {
        let refresh_token = self
            .stored_refresh_token()
            .await?
            .ok_or(YouTubeError::NotConnected)?;
        let tokens = match super::oauth::refresh(self, &refresh_token).await {
            Ok(tokens) => tokens,
            Err(YouTubeError::ReconnectRequired) => {
                *cached = None;
                let _ = self.delete_refresh_token().await;
                self.connections.mark_needs_reconnect();
                return Err(YouTubeError::ReconnectRequired);
            }
            Err(error) => return Err(error),
        };
        if let Some(rotated) = tokens
            .refresh_token
            .as_deref()
            .filter(|rotated| *rotated != refresh_token)
        {
            self.store_refresh_token(rotated).await?;
        }
        let lifetime = if tokens.expires_in.is_zero() {
            DEFAULT_TOKEN_LIFETIME
        } else {
            tokens.expires_in
        };
        *cached = Some(CachedToken {
            access_token: tokens.access_token.clone(),
            expires_at: Instant::now() + lifetime,
        });
        Ok(tokens.access_token)
    }
}

async fn blocking<T: Send + 'static>(
    call: impl FnOnce() -> Result<T, KeychainError> + Send + 'static,
) -> Result<T, YouTubeError> {
    tokio::task::spawn_blocking(call)
        .await
        .map_err(|_| {
            YouTubeError::Keychain(KeychainError::Unavailable("keychain call stopped".into()))
        })?
        .map_err(YouTubeError::Keychain)
}

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .tcp_keepalive(Duration::from_secs(30))
        .pool_idle_timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

#[cfg(test)]
#[derive(Default)]
pub(crate) struct MemoryConnections {
    pub saved: std::sync::Mutex<Option<Connection>>,
}

#[cfg(test)]
impl ConnectionStore for MemoryConnections {
    fn current(&self) -> Option<Connection> {
        self.saved
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn save(&self, connection: &Connection) -> bool {
        *self
            .saved
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(connection.clone());
        true
    }

    fn clear(&self) -> bool {
        *self
            .saved
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        true
    }

    fn mark_needs_reconnect(&self) -> bool {
        let mut saved = self
            .saved
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match saved.as_mut() {
            Some(connection) => {
                connection.needs_reconnect = true;
                true
            }
            None => false,
        }
    }
}

#[cfg(test)]
pub(crate) mod testing {
    use std::sync::Arc;

    use super::*;
    use crate::youtube::{fake, keychain::MemoryKeychain};

    pub(crate) struct Harness {
        pub env: YouTubeEnv,
        pub secrets: Arc<MemoryKeychain>,
        pub connections: Arc<MemoryConnections>,
    }

    pub(crate) fn client() -> ClientConfig {
        ClientConfig {
            client_id: "loom-test.apps.googleusercontent.com".to_string(),
            client_secret: "loom-test-secret".to_string(),
        }
    }

    pub(crate) fn connection() -> Connection {
        Connection {
            channel_id: fake::FAKE_CHANNEL_ID.to_string(),
            channel_title: fake::FAKE_CHANNEL_TITLE.to_string(),
            channel_thumbnail_url: Some(fake::FAKE_CHANNEL_THUMBNAIL.to_string()),
            account_email: Some(fake::FAKE_EMAIL.to_string()),
            connected_at: 1_765_000_000_000,
            needs_reconnect: false,
        }
    }

    pub(crate) fn harness(base: &str, refresh_token: Option<&str>) -> Harness {
        let secrets = Arc::new(match refresh_token {
            Some(token) => MemoryKeychain::holding(token),
            None => MemoryKeychain::default(),
        });
        let connections = Arc::new(MemoryConnections::default());
        let mut env = YouTubeEnv::new(
            Endpoints::with_base(base),
            client(),
            secrets.clone(),
            connections.clone(),
        );
        env.timeouts = Timeouts {
            api: Duration::from_secs(5),
            chunk: Duration::from_secs(5),
            revoke: Duration::from_secs(2),
        };
        Harness {
            env,
            secrets,
            connections,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{testing::harness, *};
    use crate::{
        loom_mock::rt,
        youtube::fake::{self, FakeGoogle, Script, TokenFault},
    };

    #[test]
    fn google_endpoints_are_the_real_hosts() {
        let google = Endpoints::google();
        assert_eq!(google.auth, "https://accounts.google.com/o/oauth2/v2/auth");
        assert_eq!(google.token, "https://oauth2.googleapis.com/token");
        assert_eq!(google.revoke, "https://oauth2.googleapis.com/revoke");
        assert_eq!(google.api, "https://www.googleapis.com/youtube/v3");
        assert_eq!(
            google.upload,
            "https://www.googleapis.com/upload/youtube/v3"
        );
    }

    #[cfg(not(feature = "loom-test-endpoints"))]
    #[test]
    fn production_endpoints_are_google() {
        assert_eq!(Endpoints::current(), Ok(Endpoints::google()));
    }

    #[test]
    fn with_base_mirrors_google_paths() {
        let endpoints = Endpoints::with_base("http://127.0.0.1:9000/");
        assert_eq!(endpoints.auth, "http://127.0.0.1:9000/o/oauth2/v2/auth");
        assert_eq!(endpoints.token, "http://127.0.0.1:9000/token");
        assert_eq!(endpoints.revoke, "http://127.0.0.1:9000/revoke");
        assert_eq!(endpoints.api, "http://127.0.0.1:9000/youtube/v3");
        assert_eq!(endpoints.upload, "http://127.0.0.1:9000/upload/youtube/v3");
    }

    #[test]
    fn test_endpoints_only_accept_loopback_http_with_a_port() {
        assert_eq!(Endpoints::from_test_values(None, None), Ok(None));
        assert_eq!(Endpoints::from_test_values(Some("  "), None), Ok(None));
        let endpoints = Endpoints::from_test_values(Some("http://127.0.0.1:4100/"), None)
            .unwrap()
            .unwrap();
        assert_eq!(endpoints, Endpoints::with_base("http://127.0.0.1:4100"));
        let endpoints = Endpoints::from_test_values(
            Some("http://localhost:4100"),
            Some("http://127.0.0.1:4200/oauth/token"),
        )
        .unwrap()
        .unwrap();
        assert_eq!(endpoints.api, "http://localhost:4100/youtube/v3");
        assert_eq!(endpoints.token, "http://127.0.0.1:4200/oauth/token");
        for bad in [
            "https://127.0.0.1:4100",
            "http://www.googleapis.com:80",
            "http://127.0.0.1",
            "http://evil.example:4100",
            "http://user@127.0.0.1:4100",
            "http://127.0.0.1:4100/prefix",
            "http://127.0.0.1:4100/?q=1",
            "http://127.0.0.2:4100",
            "not a url",
        ] {
            assert_eq!(
                Endpoints::from_test_values(Some(bad), None),
                Err(YouTubeError::NotConfigured),
                "{bad}"
            );
        }
        assert_eq!(
            Endpoints::from_test_values(Some("http://127.0.0.1:4100"), Some("https://x.test/t")),
            Err(YouTubeError::NotConfigured)
        );
    }

    #[test]
    fn client_config_needs_a_client_id() {
        assert_eq!(ClientConfig::from_values(None, Some("s")), None);
        assert_eq!(ClientConfig::from_values(Some(" \n"), Some("s")), None);
        assert_eq!(
            ClientConfig::from_values(Some("id.apps.googleusercontent.com\r\n"), Some(" s \n")),
            Some(ClientConfig {
                client_id: "id.apps.googleusercontent.com".to_string(),
                client_secret: "s".to_string(),
            })
        );
        assert_eq!(
            ClientConfig::from_values(Some("id"), None).map(|config| config.client_secret),
            Some(String::new())
        );
    }

    #[test]
    fn connection_serializes_camel_case_and_defaults_needs_reconnect() {
        let connection = testing::connection();
        let value = serde_json::to_value(&connection).unwrap();
        assert_eq!(value["channelId"], fake::FAKE_CHANNEL_ID);
        assert_eq!(value["channelTitle"], fake::FAKE_CHANNEL_TITLE);
        assert_eq!(value["channelThumbnailUrl"], fake::FAKE_CHANNEL_THUMBNAIL);
        assert_eq!(value["accountEmail"], fake::FAKE_EMAIL);
        assert_eq!(value["connectedAt"], 1_765_000_000_000_i64);
        assert_eq!(value["needsReconnect"], false);
        let mut without_flag = value.clone();
        without_flag
            .as_object_mut()
            .unwrap()
            .remove("needsReconnect");
        let parsed: Connection = serde_json::from_value(without_flag).unwrap();
        assert_eq!(parsed, connection);
    }

    #[test]
    fn errors_classify_retries_and_codes() {
        let http = |status: u16, reason: Option<&str>| YouTubeError::Http {
            status,
            reason: reason.map(str::to_string),
            message: String::new(),
        };
        assert!(YouTubeError::Network("timed out".into()).is_retryable());
        assert!(http(500, None).is_retryable());
        assert!(http(503, None).is_retryable());
        assert!(http(429, None).is_retryable());
        assert!(http(403, Some("rateLimitExceeded")).is_retryable());
        assert!(!http(400, None).is_retryable());
        assert!(!http(403, Some("forbidden")).is_retryable());
        for error in [
            YouTubeError::QuotaExceeded,
            YouTubeError::UploadLimitExceeded,
            YouTubeError::ReconnectRequired,
            YouTubeError::SessionExpired,
            YouTubeError::VideoTooLong,
        ] {
            assert!(!error.is_retryable(), "{error:?}");
        }
        assert_eq!(YouTubeError::QuotaExceeded.code(), "quota_exceeded");
        assert_eq!(
            YouTubeError::UploadLimitExceeded.code(),
            "upload_limit_exceeded"
        );
        assert_eq!(
            YouTubeError::Keychain(KeychainError::AccessDenied).code(),
            "keychain_denied"
        );
        assert_eq!(YouTubeError::ReconnectRequired.code(), "reconnect_required");
    }

    #[test]
    fn network_errors_never_carry_the_url() {
        rt().block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            drop(listener);
            let error = reqwest::Client::new()
                .put(format!(
                    "http://127.0.0.1:{port}/upload/session/1?upload_id=secret-upload-id"
                ))
                .send()
                .await
                .unwrap_err();
            let mapped = YouTubeError::network(&error);
            assert!(mapped.is_retryable());
            assert!(!format!("{mapped:?}").contains("secret-upload-id"));
        });
    }

    #[test]
    fn expired_access_token_refreshes_once() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, Some("refresh-saved"));
            let first = h.env.access_token().await.unwrap();
            let second = h.env.access_token().await.unwrap();
            assert_eq!(first, "access-1");
            assert_eq!(second, first);
            let state = fake::lock(&state);
            assert_eq!(state.refresh_grants(), 1);
            let form = &state.token_requests[0];
            assert_eq!(form["grant_type"], "refresh_token");
            assert_eq!(form["refresh_token"], "refresh-saved");
            assert_eq!(form["client_id"], testing::client().client_id);
            assert_eq!(form["client_secret"], testing::client().client_secret);
        });
    }

    #[test]
    fn token_inside_the_last_minute_is_refreshed_again() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script {
                expires_in: 30,
                ..Script::default()
            })
            .await;
            let h = harness(&google.url, Some("refresh-saved"));
            assert_eq!(h.env.access_token().await.unwrap(), "access-1");
            assert_eq!(h.env.access_token().await.unwrap(), "access-2");
            assert_eq!(fake::lock(&state).refresh_grants(), 2);
        });
    }

    #[test]
    fn concurrent_callers_share_one_refresh() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, Some("refresh-saved"));
            let (a, b, c) = tokio::join!(
                h.env.access_token(),
                h.env.access_token(),
                h.env.access_token()
            );
            assert_eq!(a.unwrap(), "access-1");
            assert_eq!(b.unwrap(), "access-1");
            assert_eq!(c.unwrap(), "access-1");
            assert_eq!(fake::lock(&state).refresh_grants(), 1);
        });
    }

    #[test]
    fn force_refresh_replaces_only_the_rejected_token() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, Some("refresh-saved"));
            let first = h.env.access_token().await.unwrap();
            let (a, b) = tokio::join!(h.env.force_refresh(&first), h.env.force_refresh(&first));
            assert_eq!(a.unwrap(), "access-2");
            assert_eq!(b.unwrap(), "access-2");
            assert_eq!(fake::lock(&state).refresh_grants(), 2);
            h.env.forget_cached_token().await;
            assert_eq!(h.env.access_token().await.unwrap(), "access-3");
        });
    }

    #[test]
    fn revoked_refresh_token_marks_reconnect() {
        rt().block_on(async {
            let (google, _state) = FakeGoogle::start(Script {
                token_fault: Some(TokenFault::InvalidGrant),
                ..Script::default()
            })
            .await;
            let h = harness(&google.url, Some("refresh-saved"));
            h.connections.save(&testing::connection());
            assert_eq!(
                h.env.access_token().await,
                Err(YouTubeError::ReconnectRequired)
            );
            assert_eq!(h.secrets.peek(), None);
            assert!(h.connections.current().unwrap().needs_reconnect);
            assert_eq!(h.env.access_token().await, Err(YouTubeError::NotConnected));
        });
    }

    #[test]
    fn missing_refresh_token_is_not_connected_without_a_request() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, None);
            assert_eq!(h.env.access_token().await, Err(YouTubeError::NotConnected));
            assert!(fake::lock(&state).token_requests.is_empty());
        });
    }

    #[test]
    fn denied_keychain_is_reported_on_refresh() {
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let h = harness(&google.url, Some("refresh-saved"));
            h.secrets.deny();
            assert_eq!(
                h.env.access_token().await,
                Err(YouTubeError::Keychain(KeychainError::AccessDenied))
            );
            assert!(fake::lock(&state).token_requests.is_empty());
        });
    }

    #[test]
    fn token_server_errors_are_retryable_and_keep_the_refresh_token() {
        rt().block_on(async {
            let (google, _state) = FakeGoogle::start(Script {
                token_fault: Some(TokenFault::Status(503)),
                ..Script::default()
            })
            .await;
            let h = harness(&google.url, Some("refresh-saved"));
            h.connections.save(&testing::connection());
            let error = h.env.access_token().await.unwrap_err();
            assert!(error.is_retryable(), "{error:?}");
            assert_eq!(h.secrets.peek().as_deref(), Some("refresh-saved"));
            assert!(!h.connections.current().unwrap().needs_reconnect);
        });
    }
}
