use std::{
    path::Path,
    sync::{Arc, OnceLock},
};

use serde_json::Value;

use super::{
    core_types::{
        ClientConfig, Connection, ConnectionStore, Endpoints, STORE_SECTION, YouTubeEnv,
        YouTubeError,
    },
    job::Progress,
    keychain::OsKeychain,
    state::{self, Phase},
};
use crate::{i18n::tr, store};

pub(crate) struct StoreConnections;

impl ConnectionStore for StoreConnections {
    fn current(&self) -> Option<Connection> {
        connection()
    }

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

pub(crate) fn connected() -> bool {
    connection().is_some_and(|connection| !connection.needs_reconnect)
}

pub(crate) fn probe_duration_secs(path: &Path) -> Option<f64> {
    let input = ffmpeg::format::input(path).ok()?;
    let seconds = input.duration() as f64 / f64::from(ffmpeg::ffi::AV_TIME_BASE);
    (seconds.is_finite() && seconds > 0.0).then_some(seconds)
}

pub(crate) fn recording_length_secs(project: &Path) -> Option<f64> {
    let seconds = cap_project::ProjectConfiguration::load(project)
        .ok()?
        .timeline?
        .duration();
    (seconds.is_finite() && seconds > 0.0).then_some(seconds)
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum ShareStatus {
    NotShared,
    Rendering { fraction: Option<f32> },
    Queued,
    Uploading { percent: u8 },
    WaitingForNetwork { percent: u8 },
    Paused { percent: u8 },
    Failed { code: String, message: String },
    SavingLink { pending: Option<String> },
    Shared { watch_url: String },
}

impl ShareStatus {
    pub(crate) fn from_state(
        upload: &state::LoomUpload,
        live: Option<&Progress>,
        meta_sharing: Option<&str>,
    ) -> Self {
        let total = upload.file.as_ref().map_or(0, |file| file.size);
        let saved = Progress {
            phase: upload.phase,
            bytes: upload.youtube.bytes_confirmed,
            total,
        };
        let live = live.filter(|progress| progress.phase == upload.phase);
        let percent = live.unwrap_or(&saved).percent();
        match upload.phase {
            Phase::Rendering => Self::Rendering {
                fraction: live.filter(|progress| progress.total > 0).map(|progress| {
                    (progress.bytes as f32 / progress.total as f32).clamp(0.0, 1.0)
                }),
            },
            Phase::Queued => Self::Queued,
            Phase::Uploading => Self::Uploading { percent },
            Phase::WaitingForNetwork => Self::WaitingForNetwork { percent },
            Phase::Paused => Self::Paused { percent },
            Phase::Failed => {
                let error = upload
                    .last_error
                    .clone()
                    .unwrap_or_else(|| state::StoredError::new("unknown", ""));
                Self::Failed {
                    message: super::messages::failure_message(&error),
                    code: error.code,
                }
            }
            Phase::SavingLink => Self::SavingLink {
                pending: upload.last_error.as_ref().map(|error| error.code.clone()),
            },
            Phase::Shared => match upload
                .server
                .watch_url
                .clone()
                .or_else(|| meta_sharing.map(str::to_string))
            {
                Some(watch_url) => Self::Shared { watch_url },
                None => Self::SavingLink { pending: None },
            },
        }
    }

    pub(crate) fn with_live(&self, live: Option<&Progress>) -> Self {
        let Some(live) = live else {
            return self.clone();
        };
        match (self, live.phase) {
            (Self::Rendering { .. }, Phase::Rendering) => Self::Rendering {
                fraction: (live.total > 0)
                    .then(|| (live.bytes as f32 / live.total as f32).clamp(0.0, 1.0)),
            },
            (
                Self::Queued | Self::Uploading { .. } | Self::WaitingForNetwork { .. },
                Phase::Uploading,
            ) => Self::Uploading {
                percent: live.percent(),
            },
            (
                Self::Queued | Self::Uploading { .. } | Self::WaitingForNetwork { .. },
                Phase::WaitingForNetwork,
            ) => Self::WaitingForNetwork {
                percent: live.percent(),
            },
            _ => self.clone(),
        }
    }

    pub(crate) fn label(&self) -> String {
        match self {
            Self::NotShared => tr::loom::recordings::status::not_shared().to_string(),
            Self::Rendering { .. } => tr::loom::recordings::status::rendering().to_string(),
            Self::Queued => tr::loom::recordings::status::queued().to_string(),
            Self::Uploading { percent } => tr::loom::recordings::status::uploading(percent),
            Self::WaitingForNetwork { .. } => {
                tr::loom::recordings::status::waiting_for_network().to_string()
            }
            Self::Paused { .. } => tr::loom::recordings::status::paused().to_string(),
            Self::Failed { .. } => tr::loom::recordings::status::failed().to_string(),
            Self::SavingLink { .. } => tr::loom::recordings::status::saving_link().to_string(),
            Self::Shared { .. } => tr::loom::recordings::status::shared().to_string(),
        }
    }

    pub(crate) fn reason(&self) -> Option<String> {
        match self {
            Self::Failed { message, .. } => Some(message.clone()),
            Self::SavingLink {
                pending: Some(code),
            } => Some(super::messages::failure_message(&state::StoredError::new(
                code, "",
            ))),
            _ => None,
        }
    }

    pub(crate) fn is_live(&self) -> bool {
        matches!(
            self,
            Self::Queued | Self::Uploading { .. } | Self::WaitingForNetwork { .. }
        )
    }

    pub(crate) fn can_retry(&self) -> bool {
        matches!(self, Self::Failed { .. } | Self::Paused { .. })
    }

    pub(crate) fn can_cancel(&self) -> bool {
        matches!(
            self,
            Self::Queued | Self::Uploading { .. } | Self::WaitingForNetwork { .. }
        )
    }

    pub(crate) fn can_share(&self) -> bool {
        match self {
            Self::NotShared => true,
            Self::Failed { code, .. } => code.starts_with("render_"),
            _ => false,
        }
    }

    pub(crate) fn link(&self) -> Option<&str> {
        match self {
            Self::Shared { watch_url } => Some(watch_url),
            _ => None,
        }
    }
}

pub(crate) fn share_status(project: &Path, meta_sharing: Option<&str>) -> ShareStatus {
    match state::read(project) {
        Ok(Some(upload)) => ShareStatus::from_state(
            &upload,
            super::upload::snapshot(project).as_ref(),
            meta_sharing,
        ),
        Ok(None) => match meta_sharing {
            Some(link) => ShareStatus::Shared {
                watch_url: link.to_string(),
            },
            None => ShareStatus::NotShared,
        },
        Err(error) => ShareStatus::Failed {
            message: super::messages::failure_message(&state::StoredError::new("bad_state", error)),
            code: "bad_state".to_string(),
        },
    }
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

    fn upload_in(phase: Phase) -> state::LoomUpload {
        let mut upload = state::LoomUpload::rendering(
            state::Origin::Library,
            "Demo",
            "UC1",
            "Channel",
            "https://loom.example",
            "user-1",
        );
        upload.phase = phase;
        upload.file = Some(state::FileIdentity {
            relative_path: "output/result.mp4".into(),
            size: 1_000,
            modified_ms: 1,
        });
        upload.youtube.bytes_confirmed = 420;
        upload
    }

    fn progress(phase: Phase, bytes: u64, total: u64) -> Progress {
        Progress {
            phase,
            bytes,
            total,
        }
    }

    #[test]
    fn every_saved_phase_maps_to_a_scope_status() {
        let cases = [
            (Phase::Rendering, ShareStatus::Rendering { fraction: None }),
            (Phase::Queued, ShareStatus::Queued),
            (Phase::Uploading, ShareStatus::Uploading { percent: 42 }),
            (
                Phase::WaitingForNetwork,
                ShareStatus::WaitingForNetwork { percent: 42 },
            ),
            (Phase::Paused, ShareStatus::Paused { percent: 42 }),
            (Phase::SavingLink, ShareStatus::SavingLink { pending: None }),
            (Phase::Shared, ShareStatus::SavingLink { pending: None }),
        ];
        for (phase, expected) in cases {
            assert_eq!(
                ShareStatus::from_state(&upload_in(phase), None, None),
                expected,
                "{phase:?}"
            );
        }
    }

    #[test]
    fn shared_uses_the_saved_watch_link_before_the_meta_link() {
        let mut upload = upload_in(Phase::Shared);
        assert_eq!(
            ShareStatus::from_state(&upload, None, Some("https://loom.example/v/meta")),
            ShareStatus::Shared {
                watch_url: "https://loom.example/v/meta".into()
            }
        );
        upload.server.watch_url = Some("https://loom.example/v/w1".into());
        let status = ShareStatus::from_state(&upload, None, Some("https://loom.example/v/meta"));
        assert_eq!(status.link(), Some("https://loom.example/v/w1"));
        assert_eq!(status.label(), "Shared");
    }

    #[test]
    fn failed_keeps_the_code_and_a_localized_reason() {
        let mut upload = upload_in(Phase::Failed);
        upload.last_error = Some(state::StoredError::new("quota_exceeded", "raw"));
        let status = ShareStatus::from_state(&upload, None, None);
        assert_eq!(status.label(), "Upload failed");
        assert_eq!(
            status.reason().as_deref(),
            Some(crate::i18n::tr::loom::youtube::error::quota())
        );
        assert!(status.can_retry());
        assert!(!status.can_share());
        upload.last_error = None;
        assert!(matches!(
            ShareStatus::from_state(&upload, None, None),
            ShareStatus::Failed { code, .. } if code == "unknown"
        ));
    }

    #[test]
    fn saving_link_keeps_the_pending_server_reason() {
        let mut upload = upload_in(Phase::SavingLink);
        upload.last_error = Some(state::StoredError::new("signed_out", ""));
        let status = ShareStatus::from_state(&upload, None, None);
        assert_eq!(
            status,
            ShareStatus::SavingLink {
                pending: Some("signed_out".into())
            }
        );
        assert_eq!(status.label(), "Saving link");
        assert_eq!(
            status.reason().as_deref(),
            Some(crate::i18n::tr::editor::export::sign_in_required())
        );
        upload.last_error = Some(state::StoredError::new("server", ""));
        assert_eq!(
            ShareStatus::from_state(&upload, None, None)
                .reason()
                .as_deref(),
            Some(crate::i18n::tr::loom::share::error::server_unavailable())
        );
        assert_eq!(ShareStatus::SavingLink { pending: None }.reason(), None);
    }

    #[test]
    fn labels_name_every_scope_status() {
        let labels = [
            (ShareStatus::NotShared, "Not shared"),
            (
                ShareStatus::Rendering {
                    fraction: Some(0.5),
                },
                "Rendering",
            ),
            (ShareStatus::Queued, "Waiting to upload"),
            (ShareStatus::Uploading { percent: 7 }, "Uploading 7%"),
            (
                ShareStatus::WaitingForNetwork { percent: 7 },
                "Waiting for network",
            ),
            (ShareStatus::Paused { percent: 7 }, "Paused"),
            (
                ShareStatus::Failed {
                    code: "network".into(),
                    message: "m".into(),
                },
                "Upload failed",
            ),
            (ShareStatus::SavingLink { pending: None }, "Saving link"),
            (
                ShareStatus::Shared {
                    watch_url: "https://loom.example/v/a".into(),
                },
                "Shared",
            ),
        ];
        for (status, label) in labels {
            assert_eq!(status.label(), label);
        }
    }

    #[test]
    fn live_progress_moves_the_percent_and_the_phase() {
        let saved = ShareStatus::from_state(&upload_in(Phase::Uploading), None, None);
        assert_eq!(
            saved.with_live(Some(&progress(Phase::Uploading, 870, 1_000))),
            ShareStatus::Uploading { percent: 87 }
        );
        assert_eq!(
            ShareStatus::Queued.with_live(Some(&progress(Phase::Uploading, 10, 1_000))),
            ShareStatus::Uploading { percent: 1 }
        );
        assert_eq!(
            saved.with_live(Some(&progress(Phase::WaitingForNetwork, 500, 1_000))),
            ShareStatus::WaitingForNetwork { percent: 50 }
        );
        assert_eq!(
            ShareStatus::Rendering { fraction: None }.with_live(Some(&progress(
                Phase::Rendering,
                30,
                120
            ))),
            ShareStatus::Rendering {
                fraction: Some(0.25)
            }
        );
        assert_eq!(saved.with_live(None), saved);
        let shared = ShareStatus::Shared {
            watch_url: "https://loom.example/v/a".into(),
        };
        assert_eq!(
            shared.with_live(Some(&progress(Phase::Uploading, 1, 2))),
            shared
        );
        assert_eq!(
            ShareStatus::Paused { percent: 3 }.with_live(Some(&progress(
                Phase::Uploading,
                900,
                1_000
            ))),
            ShareStatus::Paused { percent: 3 }
        );
    }

    #[test]
    fn only_moving_uploads_need_live_ticks() {
        assert!(ShareStatus::Queued.is_live());
        assert!(ShareStatus::Uploading { percent: 1 }.is_live());
        assert!(ShareStatus::WaitingForNetwork { percent: 1 }.is_live());
        assert!(!ShareStatus::NotShared.is_live());
        assert!(!ShareStatus::Rendering { fraction: None }.is_live());
        assert!(!ShareStatus::Paused { percent: 1 }.is_live());
        assert!(!ShareStatus::SavingLink { pending: None }.is_live());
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
