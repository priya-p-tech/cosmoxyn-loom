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

    /// W22 (D143): every app icon is the Cosmoxyn Loom logo, a purple tile,
    /// not Cap's white-and-blue rings. The mean colour of the opaque pixels
    /// tells them apart: Cap's is about (210, 225, 255), Loom's (117, 76, 185).
    fn assert_loom_art(label: &str, png: &[u8], size: u32) {
        let image = image::load_from_memory_with_format(png, image::ImageFormat::Png)
            .unwrap_or_else(|error| panic!("{label}: {error}"))
            .to_rgba8();
        assert_eq!(image.dimensions(), (size, size), "{label}");
        let (mut red, mut green, mut blue, mut count) = (0u64, 0u64, 0u64, 0u64);
        for pixel in image.pixels().filter(|pixel| pixel[3] > 200) {
            red += u64::from(pixel[0]);
            green += u64::from(pixel[1]);
            blue += u64::from(pixel[2]);
            count += 1;
        }
        assert!(count > 0, "{label}: no opaque pixels");
        let (red, green, blue) = (red / count, green / count, blue / count);
        assert!(
            green < 120 && blue > green + 60 && red > green,
            "{label}: mean colour ({red}, {green}, {blue}) is not the Loom logo"
        );
    }

    #[test]
    fn w22_app_icons_are_the_loom_logo() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        for (path, size) in [
            ("icons/32x32.png", 32),
            ("icons/128x128.png", 128),
            ("icons/128x128@2x.png", 256),
            ("icons/icon.png", 512),
            ("icons/Square310x310Logo.png", 310),
            ("assets/dock-icon.png", 512),
            // The Windows tray shows this one in colour; the macOS tray uses
            // the monochrome mode glyphs, which stay.
            ("assets/tray/tray-default-icon.png", 424),
        ] {
            let bytes = std::fs::read(root.join(path)).expect(path);
            assert_loom_art(path, &bytes, size);
        }
    }

    #[test]
    fn w22_windows_icon_frames_are_the_loom_logo() {
        let ico = std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/icon.ico"))
            .expect("icon.ico");
        let count = u16::from_le_bytes([ico[4], ico[5]]) as usize;
        let mut sizes = Vec::new();
        for index in 0..count {
            let entry = &ico[6 + 16 * index..22 + 16 * index];
            let size = if entry[0] == 0 {
                256
            } else {
                u32::from(entry[0])
            };
            let length = u32::from_le_bytes(entry[8..12].try_into().unwrap()) as usize;
            let offset = u32::from_le_bytes(entry[12..16].try_into().unwrap()) as usize;
            assert_loom_art(
                &format!("icon.ico {size}"),
                &ico[offset..offset + length],
                size,
            );
            sizes.push(size);
        }
        sizes.sort_unstable();
        assert_eq!(sizes, [16, 24, 32, 48, 64, 256]);
    }

    #[test]
    fn w22_macos_icon_frames_are_the_loom_logo() {
        let icns =
            std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/macos/icon.icns"))
                .expect("icon.icns");
        assert_eq!(&icns[..4], b"icns");
        let mut offset = 8;
        let mut checked = Vec::new();
        let mut kinds = Vec::new();
        while offset + 8 <= icns.len() {
            let kind = std::str::from_utf8(&icns[offset..offset + 4])
                .unwrap()
                .to_string();
            let length =
                u32::from_be_bytes(icns[offset + 4..offset + 8].try_into().unwrap()) as usize;
            let body = &icns[offset + 8..offset + length];
            let size = match kind.as_str() {
                "ic04" => Some(16),
                "ic05" | "ic11" => Some(32),
                "ic12" => Some(64),
                "ic07" => Some(128),
                "ic08" | "ic13" => Some(256),
                "ic09" | "ic14" => Some(512),
                "ic10" => Some(1024),
                _ => None,
            };
            kinds.push(kind.clone());
            if let Some(size) = size
                && body.starts_with(b"\x89PNG")
            {
                assert_loom_art(&format!("icon.icns {kind}"), body, size);
                checked.push(size);
            }
            offset += length;
        }
        checked.sort_unstable();
        checked.dedup();
        // iconutil stores 16x16 (`ic04`) as raw ARGB, not PNG.
        assert_eq!(checked, [32, 64, 128, 256, 512, 1024]);
        assert!(kinds.iter().any(|kind| kind == "ic04"), "{kinds:?}");
    }

    /// The in-app mark is the server's favicon with a 1x display size, so
    /// there is one source for the logo.
    #[test]
    fn w22_in_app_mark_is_the_loom_favicon() {
        let favicon = include_str!("../../../loom-server/public/favicon.svg");
        let mark = include_str!("../assets/icons/logo-mark.svg");
        let sized = favicon.replacen(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox",
            "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"40\" height=\"40\" viewBox",
            1,
        );
        assert_ne!(sized, favicon, "favicon root element changed");
        assert_eq!(mark, sized);
    }

    /// W22: Cap's lockups (the header's logo with the "Cap" wordmark, the
    /// onboarding wordmark) are gone; the one mark left is Loom's.
    #[test]
    fn w22_no_cap_lockup_is_embedded() {
        use gpui::AssetSource;
        let assets = crate::assets::Assets;
        for gone in [
            "icons/logo-full.svg",
            "icons/logo-full-dark.svg",
            "onboarding/wordmark.svg",
        ] {
            assert!(assets.load(gone).unwrap().is_none(), "{gone}");
        }
        let mark = assets.load("icons/logo-mark.svg").unwrap().expect("mark");
        assert!(
            std::str::from_utf8(&mark)
                .unwrap()
                .contains("aria-label=\"Cosmoxyn Loom\"")
        );
    }

    /// W22: English text a Loom user can see that is built in code rather
    /// than read from a catalog. Window titles keep "Cap" (D10) and are not
    /// listed here.
    #[test]
    fn w22_visible_code_text_never_names_cap() {
        let offenders = sources_containing(
            &app_sources(),
            &[
                concat!("recover the recording in ", "Cap."),
                concat!("could not hide ", "Cap windows"),
                concat!("Allow ", "Cap in System Settings"),
                concat!("\"", "Cap Recording\""),
                concat!(".with_tooltip(\"", "Cap\")"),
                concat!("} else {\n        \"", "Cap\"\n    };"),
            ],
        );
        assert!(offenders.is_empty(), "{offenders:#?}");
        let main_window = include_str!("main_window.rs");
        assert!(
            !main_window.contains(concat!("confirm_dialog(\n                \"", "Cap\",")),
            "a main-window dialog is titled Cap"
        );
    }
}
