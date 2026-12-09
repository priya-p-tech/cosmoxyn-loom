use std::sync::{Arc, OnceLock};

use serde_json::Value;

use super::{
    core_types::{
        ClientConfig, Connection, ConnectionStore, Endpoints, STORE_SECTION, YouTubeEnv,
        YouTubeError,
    },
    keychain::OsKeychain,
};
use crate::store;

pub(crate) struct StoreConnections;

impl ConnectionStore for StoreConnections {
    fn save(&self, connection: &Connection) -> bool {
        save_connection(connection)
    }

    fn clear(&self) -> bool {
        clear_connection()
    }

    fn mark_needs_reconnect(&self) -> bool {
        mark_needs_reconnect()
    }
}

pub(crate) fn connection() -> Option<Connection> {
    serde_json::from_value(Value::Object(store::store_section(STORE_SECTION))).ok()
}

pub(crate) fn save_connection(connection: &Connection) -> bool {
    serde_json::to_value(connection).is_ok_and(|value| store::set_store_value(STORE_SECTION, value))
}

pub(crate) fn clear_connection() -> bool {
    store::set_store_value(STORE_SECTION, Value::Null)
}

pub(crate) fn mark_needs_reconnect() -> bool {
    store::update_store_section(STORE_SECTION, |section| {
        if section.is_empty() {
            return false;
        }
        section.insert("needsReconnect".into(), Value::Bool(true));
        true
    })
}

pub(crate) fn live_env() -> Result<Arc<YouTubeEnv>, YouTubeError> {
    static LIVE: OnceLock<Result<Arc<YouTubeEnv>, YouTubeError>> = OnceLock::new();
    LIVE.get_or_init(|| {
        let client = ClientConfig::from_build().ok_or(YouTubeError::NotConfigured)?;
        let endpoints = Endpoints::current()?;
        Ok(Arc::new(YouTubeEnv::new(
            endpoints,
            client,
            Arc::new(OsKeychain::youtube()),
            Arc::new(StoreConnections),
        )))
    })
    .clone()
}

#[cfg(test)]
mod tests {
    use std::{sync::atomic::AtomicBool, time::Duration};

    use super::*;
    use crate::{
        loom_mock::{TempStore, rt},
        youtube::{
            core_types::{KEYCHAIN_SERVICE, Timeouts, testing},
            fake::{self, FakeGoogle, Script, TokenFault},
            keychain::MemoryKeychain,
            messages, oauth,
        },
    };

    fn store_env(base: &str, secrets: Arc<MemoryKeychain>) -> YouTubeEnv {
        let mut env = YouTubeEnv::new(
            Endpoints::with_base(base),
            testing::client(),
            secrets,
            Arc::new(StoreConnections),
        );
        env.timeouts = Timeouts {
            api: Duration::from_secs(5),
            chunk: Duration::from_secs(5),
            revoke: Duration::from_secs(2),
        };
        env
    }

    #[test]
    fn keychain_service_is_the_app_id_plus_youtube() {
        assert_eq!(
            KEYCHAIN_SERVICE,
            format!("{}.youtube", crate::app_identity::APP_ID)
        );
        assert_eq!(oauth::CONNECT_TIMEOUT, crate::auth::SIGN_IN_TIMEOUT);
    }

    #[test]
    fn connection_round_trips_through_the_store_section() {
        let store = TempStore::signed_out();
        assert_eq!(connection(), None);
        assert!(!mark_needs_reconnect());
        assert_eq!(connection(), None);
        let saved = testing::connection();
        assert!(save_connection(&saved));
        assert_eq!(connection(), Some(saved.clone()));
        let raw: Value = serde_json::from_slice(&std::fs::read(store.file()).unwrap()).unwrap();
        assert_eq!(raw["youtube"]["channelTitle"], fake::FAKE_CHANNEL_TITLE);
        assert_eq!(raw["general_settings"]["hasCompletedOnboarding"], true);
        assert!(mark_needs_reconnect());
        assert!(connection().unwrap().needs_reconnect);
        assert!(clear_connection());
        assert_eq!(connection(), None);
        let raw: Value = serde_json::from_slice(&std::fs::read(store.file()).unwrap()).unwrap();
        assert!(raw.get("youtube").is_none());
    }

    #[test]
    fn connect_never_writes_tokens_to_store() {
        let store = TempStore::signed_out();
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            let secrets = Arc::new(MemoryKeychain::default());
            let env = store_env(&google.url, secrets.clone());
            let attempt = oauth::begin_connect(&env, None, messages::callback_pages()).unwrap();
            let callback = reqwest::Url::parse_with_params(
                &format!("{}/", attempt.redirect_uri),
                &[("code", "c"), ("state", &query_state(&attempt.browser_url))],
            )
            .unwrap();
            let page = reqwest::get(callback).await.unwrap().text().await.unwrap();
            assert!(page.contains(crate::i18n::tr::loom::youtube::callback::title()));
            oauth::finish_connect(&env, attempt, Arc::new(AtomicBool::new(false)))
                .await
                .unwrap();
            assert_eq!(secrets.peek().as_deref(), Some("refresh-1"));
            assert_eq!(
                connection().map(|connection| connection.channel_title),
                Some(fake::FAKE_CHANNEL_TITLE.to_string())
            );
            let bytes = String::from_utf8(std::fs::read(store.file()).unwrap()).unwrap();
            let state = fake::lock(&state);
            for token in state
                .access_tokens
                .iter()
                .chain(["refresh-1".to_string()].iter())
            {
                assert!(!bytes.contains(token.as_str()), "store holds {token}");
            }
            assert!(!bytes.contains("refresh_token") && !bytes.contains("accessToken"));
        });
    }

    #[test]
    fn revoked_refresh_token_marks_the_store_connection() {
        let _store = TempStore::signed_out();
        rt().block_on(async {
            let (google, _state) = FakeGoogle::start(Script {
                token_fault: Some(TokenFault::InvalidGrant),
                ..Script::default()
            })
            .await;
            assert!(save_connection(&testing::connection()));
            let secrets = Arc::new(MemoryKeychain::holding("refresh-saved"));
            let env = store_env(&google.url, secrets.clone());
            assert_eq!(
                env.access_token().await,
                Err(YouTubeError::ReconnectRequired)
            );
            assert_eq!(secrets.peek(), None);
            assert!(connection().unwrap().needs_reconnect);
        });
    }

    #[test]
    fn disconnect_clears_the_store_section() {
        let _store = TempStore::signed_out();
        rt().block_on(async {
            let (google, state) = FakeGoogle::start(Script::default()).await;
            assert!(save_connection(&testing::connection()));
            let secrets = Arc::new(MemoryKeychain::holding("refresh-saved"));
            let env = store_env(&google.url, secrets.clone());
            oauth::disconnect(&env).await.unwrap();
            assert_eq!(connection(), None);
            assert_eq!(secrets.peek(), None);
            assert_eq!(
                fake::lock(&state).revoked,
                vec!["refresh-saved".to_string()]
            );
        });
    }

    fn query_state(url: &str) -> String {
        reqwest::Url::parse(url)
            .unwrap()
            .query_pairs()
            .find(|(name, _)| name == "state")
            .map(|(_, value)| value.into_owned())
            .unwrap()
    }
}
