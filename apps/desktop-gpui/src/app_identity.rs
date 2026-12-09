pub const APP_ID: &str = "com.cosmoxyn.loom";

#[cfg(test)]
mod tests {
    use super::APP_ID;
    use std::path::{Path, PathBuf};

    fn rust_sources(directory: &Path, found: &mut Vec<PathBuf>) {
        let entries = std::fs::read_dir(directory)
            .unwrap_or_else(|error| panic!("read {}: {error}", directory.display()));
        for entry in entries {
            let path = entry.expect("directory entry").path();
            if path.is_dir() {
                rust_sources(&path, found);
            } else if path.extension().is_some_and(|extension| extension == "rs") {
                found.push(path);
            }
        }
    }

    fn env_unset(name: &str) -> bool {
        std::env::var(name).map_or(true, |value| value.trim().is_empty())
    }

    #[test]
    fn dt01_no_cap_identifier_in_sources() {
        let cap_identifier = concat!("so.cap", ".desktop");
        let mut sources = Vec::new();
        rust_sources(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut sources,
        );
        assert!(!sources.is_empty());
        let offenders: Vec<_> = sources
            .iter()
            .filter(|path| {
                std::fs::read_to_string(path)
                    .unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
                    .contains(cap_identifier)
            })
            .collect();
        assert!(offenders.is_empty(), "{offenders:?}");
    }

    #[test]
    fn dt01_app_id_is_not_caps() {
        assert_eq!(APP_ID, "com.cosmoxyn.loom");
    }

    #[test]
    fn dt01_data_log_and_model_dirs_use_the_app_id() {
        if env_unset("CAP_GPUI_APP_DATA_DIR") {
            let app_data = crate::store::app_data_dir();
            assert!(app_data.ends_with(APP_ID), "{}", app_data.display());
        }
        if env_unset("CAP_GPUI_LOG_DIR") {
            let logs = crate::diagnostics::logs_dir();
            let expected = if cfg!(target_os = "macos") {
                PathBuf::from(APP_ID)
            } else {
                Path::new(APP_ID).join("logs")
            };
            assert!(logs.ends_with(&expected), "{}", logs.display());
        }
        let models = crate::transcription::models_dir();
        assert!(
            models.ends_with(Path::new(APP_ID).join("transcription_models")),
            "{}",
            models.display()
        );
    }
}
