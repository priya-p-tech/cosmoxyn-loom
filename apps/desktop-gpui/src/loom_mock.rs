use std::path::PathBuf;

use serde_json::{Value, json};

pub(crate) use loom_core::loom_mock::*;

pub(crate) struct TempStore(tempfile::TempDir);

impl TempStore {
    pub fn signed_out() -> Self {
        Self::with_contents(json!({
            "general_settings": { "hasCompletedOnboarding": true },
        }))
    }

    pub fn signed_in(server_url: &str, api_key: &str, user_id: &str) -> Self {
        Self::with_contents(json!({
            "general_settings": {
                "serverUrl": server_url,
                "enableNotifications": false,
                "hasCompletedOnboarding": true,
            },
            "auth": {
                "secret": { "api_key": api_key },
                "user_id": user_id,
                "plan": { "upgraded": true, "manual": true },
                "organizations": [],
            },
        }))
    }

    fn with_contents(contents: Value) -> Self {
        let dir = tempfile::Builder::new()
            .prefix("loom-store-")
            .tempdir()
            .unwrap();
        let store = Self(dir);
        std::fs::write(store.file(), serde_json::to_vec(&contents).unwrap()).unwrap();
        crate::store::set_test_tauri_store_path(Some(store.file()));
        store
    }

    pub fn file(&self) -> PathBuf {
        self.0.path().join("store.json")
    }

    pub fn dir(&self) -> PathBuf {
        self.0.path().to_path_buf()
    }
}

impl Drop for TempStore {
    fn drop(&mut self) {
        crate::store::set_test_tauri_store_path(None);
    }
}

#[derive(Clone, Default)]
pub(crate) struct LogCapture {
    bytes: std::sync::Arc<std::sync::Mutex<Vec<u8>>>,
}

pub(crate) struct LogWriter(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for LogWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Process-wide default for test threads without a capture. tracing-core
/// computes a callsite's cached interest from the current thread's default
/// alone while exactly one scoped dispatcher is alive, so without this a
/// callsite first hit on another test's thread was cached as `never` and a
/// later capture missed it (about one full `cap-gpui` run in five).
struct UncapturedThreads;

impl tracing::Subscriber for UncapturedThreads {
    fn register_callsite(
        &self,
        _: &'static tracing::Metadata<'static>,
    ) -> tracing::subscriber::Interest {
        tracing::subscriber::Interest::sometimes()
    }

    fn max_level_hint(&self) -> Option<tracing::level_filters::LevelFilter> {
        Some(tracing::level_filters::LevelFilter::TRACE)
    }

    fn enabled(&self, _: &tracing::Metadata<'_>) -> bool {
        false
    }

    fn new_span(&self, _: &tracing::span::Attributes<'_>) -> tracing::span::Id {
        tracing::span::Id::from_u64(1)
    }

    fn record(&self, _: &tracing::span::Id, _: &tracing::span::Record<'_>) {}

    fn record_follows_from(&self, _: &tracing::span::Id, _: &tracing::span::Id) {}

    fn event(&self, _: &tracing::Event<'_>) {}

    fn enter(&self, _: &tracing::span::Id) {}

    fn exit(&self, _: &tracing::span::Id) {}
}

impl LogCapture {
    pub fn start() -> (Self, tracing::subscriber::DefaultGuard) {
        static UNCAPTURED: std::sync::Once = std::sync::Once::new();
        UNCAPTURED.call_once(|| {
            if tracing::subscriber::set_global_default(UncapturedThreads).is_ok() {
                tracing::callsite::rebuild_interest_cache();
            }
        });
        let capture = Self::default();
        let bytes = capture.bytes.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::TRACE)
            .with_ansi(false)
            .with_writer(move || LogWriter(bytes.clone()))
            .finish();
        (capture, tracing::subscriber::set_default(subscriber))
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(
            &self
                .bytes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        )
        .into_owned()
    }

    pub fn assert_never_logged(&self, secrets: &[String]) {
        let text = self.text();
        for secret in secrets.iter().filter(|secret| !secret.is_empty()) {
            assert!(
                !text.contains(secret.as_str()),
                "the log holds a secret ({} chars)",
                secret.len()
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temp_store_signs_the_thread_in_and_resets_on_drop() {
        let store = TempStore::signed_in("http://127.0.0.1:9", "k-123", "user-1");
        assert!(store.dir().is_dir());
        assert_eq!(crate::store::tauri_store_path(), store.file());
        let snapshot = crate::store::auth_snapshot();
        assert_eq!(snapshot.server_url, "http://127.0.0.1:9");
        assert_eq!(snapshot.token.as_deref(), Some("k-123"));
        assert_eq!(
            crate::store::store_section("auth")["user_id"],
            json!("user-1")
        );
        let file = store.file();
        drop(store);
        assert_ne!(crate::store::tauri_store_path(), file);
        assert!(!file.exists());

        let signed_out = TempStore::signed_out();
        assert!(!crate::store::auth_snapshot().signed_in());
        drop(signed_out);
    }

    #[test]
    fn log_capture_sees_events_on_this_thread_and_finds_a_logged_secret() {
        let (capture, guard) = LogCapture::start();
        tracing::warn!(code = "network", "YouTube connect failed");
        tracing::debug!("token refresh-should-show");
        drop(guard);
        tracing::warn!("after the guard: refresh-after");
        let text = capture.text();
        assert!(text.contains("YouTube connect failed") && text.contains("code=\"network\""));
        assert!(!text.contains("refresh-after"));
        capture.assert_never_logged(&["refresh-after".into(), String::new()]);
        let leak = std::panic::catch_unwind(|| {
            capture.assert_never_logged(&["refresh-should-show".into()]);
        })
        .unwrap_err();
        let message = leak.downcast_ref::<String>().unwrap();
        assert!(!message.contains("refresh-should-show"), "{message}");
    }
}
