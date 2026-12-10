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
}
