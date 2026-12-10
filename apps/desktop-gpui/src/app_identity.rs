pub const APP_ID: &str = "com.cosmoxyn.loom";
pub const APP_NAME: &str = "Cosmoxyn Loom";
pub const MAIN_BINARY_NAME: &str = "CosmoxynLoom";
pub const LINK_SCHEME: &str = "cosmoxyn-loom";

pub const DEFAULT_SERVER_URL: &str = match option_env!("LOOM_SERVER_URL") {
    Some(url) => url,
    None => "http://localhost:8080",
};

pub const REPO_URL: &str = match option_env!("LOOM_REPO_URL") {
    Some(url) => url,
    None => "https://github.com/priya-p-tech/cosmoxyn-loom",
};

pub const RELEASES_URL: &str = match option_env!("LOOM_RELEASES_URL") {
    Some(url) => url,
    None => "https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest",
};

pub const AUTO_UPDATE_ENABLED: bool = false;

pub fn is_app_link(raw: &str) -> bool {
    reqwest::Url::parse(raw).is_ok_and(|url| url.scheme() == LINK_SCHEME)
}

#[cfg(test)]
#[path = "../loom_server_url.rs"]
mod loom_server_url;

#[cfg(test)]
mod tests {
    use super::{
        APP_ID, APP_NAME, DEFAULT_SERVER_URL, LINK_SCHEME, MAIN_BINARY_NAME, RELEASES_URL,
        REPO_URL, is_app_link,
    };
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

    fn sources_containing(sources: &[PathBuf], needles: &[&str]) -> Vec<String> {
        sources
            .iter()
            .flat_map(|path| {
                let text = std::fs::read_to_string(path)
                    .unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
                needles
                    .iter()
                    .filter(|needle| text.contains(*needle))
                    .map(|needle| format!("{}: {needle}", path.display()))
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    fn app_sources() -> Vec<PathBuf> {
        let mut sources = Vec::new();
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        rust_sources(&manifest.join("src"), &mut sources);
        let app_count = sources.len();
        rust_sources(&manifest.join("../../crates/loom-core/src"), &mut sources);
        assert!(app_count > 0);
        assert!(sources.len() > app_count);
        sources
    }

    #[test]
    fn identity_matches_the_shared_loom_core() {
        assert_eq!(APP_ID, loom_core::config::APP_ID);
        assert_eq!(APP_NAME, loom_core::config::APP_NAME);
        assert_eq!(DEFAULT_SERVER_URL, loom_core::config::default_server_url());
        assert_eq!(RELEASES_URL, loom_core::config::releases_url());
    }

    #[test]
    fn dt01_no_cap_identifier_in_sources() {
        let offenders = sources_containing(&app_sources(), &[concat!("so.cap", ".desktop")]);
        assert!(offenders.is_empty(), "{offenders:?}");
    }

    #[test]
    fn dt04_no_update_host_in_sources() {
        let mut sources = app_sources();
        sources.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json"));
        let offenders = sources_containing(&sources, &[concat!("crab", "nebula")]);
        assert!(offenders.is_empty(), "{offenders:?}");
    }

    #[test]
    fn dt04_releases_url_comes_from_the_build_env() {
        assert_eq!(
            RELEASES_URL,
            option_env!("LOOM_RELEASES_URL")
                .unwrap_or("https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest")
        );
        assert!(RELEASES_URL.starts_with("https://"));
    }

    #[test]
    fn b3_no_cap_service_address_outside_test_files() {
        let sources: Vec<_> = app_sources()
            .into_iter()
            .filter(|path| {
                !path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.ends_with("_tests.rs") || name == "tests.rs")
            })
            .collect();
        let offenders = sources_containing(
            &sources,
            &[
                concat!("cap", ".so"),
                concat!("cap", ".link"),
                concat!("open", "status"),
            ],
        );
        assert!(offenders.is_empty(), "{offenders:#?}");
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

    #[test]
    fn dt01_pidfile_lives_in_the_app_data_dir() {
        let pidfile = crate::single_instance::pidfile();
        let app_data = crate::store::app_data_dir();
        assert_eq!(pidfile.parent(), Some(app_data.as_path()));
        assert_eq!(
            pidfile.file_name().and_then(|name| name.to_str()),
            Some("cap-gpui.pid")
        );
        if env_unset("CAP_GPUI_APP_DATA_DIR") {
            assert!(
                pidfile.parent().unwrap().ends_with(APP_ID),
                "{}",
                pidfile.display()
            );
        }
    }

    #[test]
    fn dt01_packaging_matches_the_identity() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        assert_eq!(config["identifier"], APP_ID);
        assert_eq!(config["productName"], APP_NAME);
        assert_eq!(config["mainBinaryName"], MAIN_BINARY_NAME);
        assert_eq!(MAIN_BINARY_NAME, "CosmoxynLoom");
        assert_eq!(
            config["plugins"]["deep-link"]["desktop"]["schemes"],
            serde_json::json!([LINK_SCHEME])
        );
        assert!(config["plugins"].get("updater").is_none());
        assert_eq!(config["bundle"]["createUpdaterArtifacts"], false);
        assert!(config["bundle"].get("fileAssociations").is_none());

        let info_plist = include_str!("../Info.plist");
        assert!(info_plist.contains("Cosmoxyn Loom uses your camera"));
        assert!(!info_plist.contains("Cap uses"));
        assert!(!info_plist.contains("Cap captures"));
        assert!(info_plist.contains("<string>Alternate</string>"));
    }

    #[test]
    fn dt01_every_macos_localization_names_the_app() {
        let languages = ["en", "de", "es", "fr", "hi", "ja", "zh-Hans"];
        let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("macos");
        for language in languages {
            let path = directory
                .join(format!("{language}.lproj"))
                .join("InfoPlist.strings");
            let strings = std::fs::read_to_string(&path)
                .unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
            for key in [
                "NSCameraUsageDescription",
                "NSMicrophoneUsageDescription",
                "NSScreenCaptureUsageDescription",
            ] {
                let line = strings
                    .lines()
                    .find(|line| line.starts_with(key))
                    .unwrap_or_else(|| panic!("{language}: missing {key}"));
                assert!(line.contains(APP_NAME), "{language}: {line}");
                assert!(!line.contains("Cap "), "{language}: {line}");
            }
        }
    }

    #[test]
    fn dt02_only_the_app_scheme_is_an_app_link() {
        for accepted in [
            "cosmoxyn-loom://signin?api_key=k&user_id=u",
            "COSMOXYN-LOOM://signin?api_key=k&user_id=u",
            "cosmoxyn-loom://action?value=%7B%7D",
        ] {
            assert!(is_app_link(accepted), "{accepted}");
        }
        for rejected in [
            "cap-desktop://signin?api_key=k&user_id=u",
            "cap://action?value=x",
            "cosmoxyn-loom-evil://signin?api_key=k&user_id=u",
            "https://cosmoxyn-loom/",
            "",
            "cosmoxyn-loom",
            "file:///tmp/recording.cap",
        ] {
            assert!(!is_app_link(rejected), "{rejected}");
        }
    }

    #[test]
    fn dt03_default_server_url_comes_from_the_build_env() {
        assert_eq!(
            DEFAULT_SERVER_URL,
            option_env!("LOOM_SERVER_URL").unwrap_or("http://localhost:8080")
        );
        if let Ok(runtime) = std::env::var("LOOM_SERVER_URL") {
            assert_eq!(DEFAULT_SERVER_URL, runtime);
        }
    }

    #[test]
    fn dt03_default_server_url_is_a_bare_origin() {
        let url = reqwest::Url::parse(DEFAULT_SERVER_URL).expect("DEFAULT_SERVER_URL");
        assert!(matches!(url.scheme(), "http" | "https"));
        assert_eq!(url.path(), "/");
        assert!(!DEFAULT_SERVER_URL.ends_with('/'));
        assert!(url.query().is_none() && url.fragment().is_none());
    }

    #[test]
    fn dt03_default_server_url_passes_the_build_check() {
        assert_eq!(
            super::loom_server_url::check(DEFAULT_SERVER_URL, !cfg!(debug_assertions)),
            Ok(())
        );
        assert!(
            !DEFAULT_SERVER_URL
                .chars()
                .any(|c| c.is_ascii_control() || c.is_whitespace()),
            "{DEFAULT_SERVER_URL:?}"
        );
    }

    #[test]
    fn dt03_the_build_script_runs_the_server_url_check() {
        let build = include_str!("../build.rs");
        assert!(build.contains("#[path = \"loom_server_url.rs\"]"));
        assert!(build.contains("loom_server_url::check(&url, release)"));
        assert!(build.contains("cargo:rerun-if-env-changed=LOOM_SERVER_URL"));
    }

    #[test]
    fn every_test_that_starts_a_sign_in_takes_the_deep_link_lock() {
        let needles = [
            concat!(".start(SignIn", "Origin"),
            concat!("begin_sign", "_in("),
            concat!("submit_deep", "_link("),
        ];
        let offenders: Vec<String> = app_sources()
            .into_iter()
            .filter_map(|path| {
                let text = std::fs::read_to_string(&path).ok()?;
                let is_test_file = path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.ends_with("_tests.rs"));
                let tests = if is_test_file {
                    text.as_str()
                } else {
                    &text[text.find("mod tests {")?..]
                };
                (needles.iter().any(|needle| tests.contains(needle))
                    && !tests.contains(concat!("DEEP_LINK", "_TEST_LOCK")))
                .then(|| path.display().to_string())
            })
            .collect();
        assert!(offenders.is_empty(), "{offenders:#?}");
    }

    #[test]
    fn repo_url_is_an_https_link() {
        assert!(REPO_URL.starts_with("https://"));
        assert!(!REPO_URL.ends_with('/'));
    }
}
