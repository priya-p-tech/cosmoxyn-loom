use super::*;

const CAP_NAMES: &[&str] = &["Cap ", "Cap.", "Cap,", "Cap\"", "cap.so", "Cap's"];

const FORMATTED: &[&str] = &[
    "loom.youtube.connected_as",
    "loom.youtube.connected_since",
    "loom.youtube.error.keychain_unavailable",
    "loom.youtube.error.generic",
    "loom.youtube.error.local",
    "loom.share.error.server_refused",
    "loom.recordings.status.uploading",
    "loom.team_api.error.server",
];

pub(super) fn is_loom_surface_key(key: &str) -> bool {
    key.starts_with("loom.")
}

const CATALOGS: &[(&str, &str)] = &[
    ("en", include_str!("../../locales/en.toml")),
    ("de", include_str!("../../locales/de.toml")),
    ("es", include_str!("../../locales/es.toml")),
    ("fr", include_str!("../../locales/fr.toml")),
    ("hi", include_str!("../../locales/hi.toml")),
    ("ja", include_str!("../../locales/ja.toml")),
    ("zh-CN", include_str!("../../locales/zh-CN.toml")),
];

fn loom_block(catalog: &str) -> &str {
    let start = catalog
        .find("\n[loom.")
        .expect("the catalog has [loom.*] tables");
    &catalog[start + 1..]
}

#[test]
fn loom_keys_exist_and_are_used() {
    let loom: Vec<&str> = KEYS
        .iter()
        .copied()
        .filter(|key| is_loom_surface_key(key))
        .collect();
    assert!(!loom.is_empty(), "no loom.* keys in locales/en.toml");
    for key in ["loom.nav.youtube", "loom.nav.team_videos"] {
        assert!(loom.contains(&key), "{key} is missing");
    }
    for key in FORMATTED {
        assert!(loom.contains(key), "{key} is missing");
    }
}

#[test]
fn loom_tables_close_every_catalog() {
    for (code, catalog) in CATALOGS {
        for line in loom_block(catalog).lines() {
            let line = line.trim();
            if line.starts_with('[') {
                assert!(
                    line.starts_with("[loom."),
                    "{code}.toml: {line} sits among the [loom.*] tables"
                );
            }
        }
    }
}

#[test]
fn loom_tables_have_no_comments() {
    for (code, catalog) in CATALOGS {
        for line in loom_block(catalog).lines() {
            assert!(!line.trim_start().starts_with('#'), "{code}.toml: {line}");
        }
    }
}

fn loom_keys_in(catalog: &str) -> std::collections::BTreeSet<String> {
    let mut table = "";
    let mut keys = std::collections::BTreeSet::new();
    for line in loom_block(catalog).lines() {
        let line = line.trim();
        if let Some(name) = line
            .strip_prefix('[')
            .and_then(|line| line.strip_suffix(']'))
        {
            table = name;
        } else if let Some((key, _)) = line.split_once(" = ") {
            keys.insert(format!("{table}.{key}"));
        }
    }
    keys
}

#[test]
fn every_loom_key_is_translated() {
    let english: std::collections::BTreeSet<String> = KEYS
        .iter()
        .filter(|key| is_loom_surface_key(key))
        .map(|key| key.to_string())
        .collect();
    assert_eq!(loom_keys_in(CATALOGS[0].1), english);
    for (code, catalog) in &CATALOGS[1..] {
        let translated = loom_keys_in(catalog);
        let missing: Vec<_> = english.difference(&translated).collect();
        let extra: Vec<_> = translated.difference(&english).collect();
        assert!(
            missing.is_empty() && extra.is_empty(),
            "{code}.toml: missing {missing:?}, not in en.toml {extra:?}"
        );
    }
}

#[test]
fn loom_strings_never_name_cap() {
    for (code, catalog) in CATALOGS {
        let block = loom_block(catalog);
        for banned in CAP_NAMES {
            assert!(
                !block.contains(banned),
                "{code}.toml: the [loom.*] tables name Cap ({banned:?})"
            );
        }
    }
}

#[test]
fn loom_english_matches_literals() {
    let pairs: &[(&str, &str)] = &[
        (tr::loom::nav::youtube(), "YouTube"),
        (tr::loom::nav::team_videos(), "Team videos"),
        (tr::loom::youtube::title(), "YouTube"),
        (
            tr::loom::youtube::description(),
            "Videos you share upload to this channel as Unlisted.",
        ),
        (tr::loom::youtube::connect(), "Connect YouTube"),
        (tr::loom::youtube::waiting(), "Finish in your browser…"),
        (tr::loom::youtube::cancel(), "Cancel"),
        (tr::loom::youtube::switch(), "Switch channel"),
        (tr::loom::youtube::disconnect(), "Disconnect"),
        (
            tr::loom::youtube::disconnect_confirm(),
            "Disconnect YouTube? You can connect again any time.",
        ),
        (tr::loom::youtube::open_studio(), "Open YouTube Studio"),
        (tr::loom::youtube::not_connected(), "Not connected"),
        (tr::loom::youtube::reconnect(), "Reconnect YouTube"),
        (tr::loom::youtube::create_channel(), "Create a channel"),
        (
            tr::loom::youtube::error::not_configured(),
            "This build has no YouTube sign-in configured.",
        ),
        (
            tr::loom::youtube::error::not_connected(),
            "YouTube is not connected. Connect it in Settings → YouTube.",
        ),
        (
            tr::loom::youtube::error::reconnect(),
            "YouTube access was removed. Reconnect YouTube.",
        ),
        (
            tr::loom::youtube::error::keychain_denied(),
            "Allow Cosmoxyn Loom to use the keychain, then try again.",
        ),
        (
            tr::loom::youtube::error::state_mismatch(),
            "That sign-in did not come from this app. Try again.",
        ),
        (
            tr::loom::youtube::error::access_denied(),
            "Google sign-in was cancelled.",
        ),
        (
            tr::loom::youtube::error::timed_out(),
            "Google sign-in took too long. Try again.",
        ),
        (
            tr::loom::youtube::error::no_channel(),
            "This Google account has no YouTube channel yet.",
        ),
        (
            tr::loom::youtube::error::youtube_off(),
            "YouTube is turned off for this account. Ask your admin.",
        ),
        (
            tr::loom::youtube::error::quota(),
            "YouTube's daily upload limit is reached. Try again tomorrow.",
        ),
        (
            tr::loom::youtube::error::upload_limit(),
            "YouTube's upload limit for this channel is reached.",
        ),
        (
            tr::loom::youtube::error::too_long(),
            "Videos over 15 minutes need a verified YouTube channel.",
        ),
        (
            tr::loom::youtube::error::network(),
            "No connection to YouTube. Waiting to retry…",
        ),
        (tr::loom::youtube::callback::title(), "YouTube connected"),
        (
            tr::loom::youtube::callback::body(),
            "You can close this tab and return to Cosmoxyn Loom.",
        ),
        (
            tr::loom::youtube::callback::state_mismatch(),
            "This sign-in link is not valid.",
        ),
        (
            tr::loom::share::reshare_confirm(),
            "Upload a new copy? The current link keeps the current video.",
        ),
        (tr::loom::share::reshare_accept(), "Upload a new copy"),
        (tr::loom::share::copy_link(), "Copy link"),
        (tr::loom::share::share_again(), "Share again"),
        (tr::loom::share::cancel_upload(), "Cancel upload"),
        (
            tr::loom::share::keeps_running(),
            "The upload keeps going if you close this.",
        ),
        (
            tr::loom::share::connect_youtube(),
            "Connect YouTube in Settings → YouTube to share.",
        ),
        (tr::loom::share::phase::transcribing(), "Transcribing…"),
        (
            tr::loom::share::phase::waiting_for_network(),
            "Waiting for network…",
        ),
        (tr::loom::share::phase::saving_link(), "Saving link…"),
        (
            tr::loom::share::error::render_failed(),
            "The video could not be rendered. Try again.",
        ),
        (
            tr::loom::share::error::file_missing(),
            "The rendered video is missing. Share it again.",
        ),
        (
            tr::loom::share::error::disk_space(),
            "There is not enough disk space to render the video.",
        ),
        (
            tr::loom::share::error::server_unavailable(),
            "Can't reach the server. The link is saved when it's back.",
        ),
        (
            tr::loom::share::error::stopped(),
            "This share stopped before it finished. Try again.",
        ),
        (
            tr::loom::share::error::file_changed(),
            "The video changed while it was uploading. Share it again.",
        ),
        (
            tr::loom::share::error::channel_changed(),
            "The YouTube channel changed after this share started. Try again to upload to the connected channel.",
        ),
        (
            tr::loom::share::error::busy(),
            "This recording is already being shared.",
        ),
        (
            tr::loom::share::error::already_shared(),
            "This recording is already shared or uploading.",
        ),
        (
            tr::loom::share::error::no_share(),
            "This recording has no share in progress.",
        ),
        (tr::loom::recordings::status::not_shared(), "Not shared"),
        (tr::loom::recordings::status::rendering(), "Rendering"),
        (tr::loom::recordings::status::queued(), "Waiting to upload"),
        (
            tr::loom::recordings::status::waiting_for_network(),
            "Waiting for network",
        ),
        (tr::loom::recordings::status::paused(), "Paused"),
        (tr::loom::recordings::status::failed(), "Upload failed"),
        (tr::loom::recordings::status::saving_link(), "Saving link"),
        (tr::loom::recordings::status::shared(), "Shared"),
        (tr::loom::recordings::action::share(), "Share"),
        (tr::loom::recordings::action::copy_link(), "Copy link"),
        (tr::loom::recordings::action::copied(), "Link copied"),
        (tr::loom::recordings::action::open(), "Open"),
        (tr::loom::recordings::action::retry(), "Retry"),
        (tr::loom::recordings::action::cancel(), "Cancel upload"),
        (
            tr::loom::recordings::action::connect_youtube(),
            "Connect YouTube",
        ),
        (
            tr::loom::recordings::action::sign_in(),
            "Sign in to finish sharing",
        ),
        (tr::loom::team_videos::title(), "Team videos"),
        (
            tr::loom::team_videos::description(),
            "Everything your team has shared.",
        ),
        (
            tr::loom::team_videos::search(),
            "Search titles and transcripts",
        ),
        (tr::loom::team_videos::empty(), "No videos yet."),
        (tr::loom::team_videos::empty_matching(), "No videos match."),
        (tr::loom::team_videos::waking(), "Waking the server…"),
        (tr::loom::team_videos::load_more(), "Load more"),
        (tr::loom::team_videos::open(), "Open"),
        (tr::loom::team_videos::copy_link(), "Copy link"),
        (tr::loom::team_videos::copied(), "Copied"),
        (tr::loom::team_videos::comments(), "Comments"),
        (tr::loom::team_videos::no_comments(), "No comments yet."),
        (tr::loom::team_videos::comment_deleted(), "Comment deleted"),
        (tr::loom::team_videos::transcript(), "Transcript"),
        (tr::loom::team_videos::no_transcript(), "No transcript."),
        (tr::loom::team_videos::open_watch_page(), "Open watch page"),
        (tr::loom::team_videos::delete(), "Delete"),
        (
            tr::loom::team_videos::delete_confirm(),
            "Delete this video from Team videos? The YouTube video stays on your channel.",
        ),
        (tr::loom::team_videos::retry(), "Retry"),
        (
            tr::loom::team_api::error::signed_out(),
            "Signed out. Sign in again.",
        ),
        (
            tr::loom::team_api::error::forbidden(),
            "You can only change your own videos.",
        ),
        (
            tr::loom::team_api::error::not_found(),
            "This video was deleted.",
        ),
        (
            tr::loom::team_api::error::rate_limited(),
            "Too many requests. Wait a minute.",
        ),
        (
            tr::loom::team_api::error::network(),
            "Can't reach the server.",
        ),
    ];
    for (translated, literal) in pairs {
        assert_eq!(translated, literal);
    }
    let plain_keys = KEYS.iter().filter(|key| is_loom_surface_key(key)).count() - FORMATTED.len();
    assert_eq!(
        pairs.len(),
        plain_keys,
        "every plain loom key has a literal above"
    );
}

#[test]
fn loom_messages_format_with_their_arguments() {
    assert_eq!(
        tr::loom::youtube::connected_as("ana@cosmoxyn.com"),
        "Google account: ana@cosmoxyn.com"
    );
    assert_eq!(
        tr::loom::youtube::connected_since("Dec 10, 2026"),
        "Connected Dec 10, 2026"
    );
    assert_eq!(
        tr::loom::youtube::error::keychain_unavailable("item busy"),
        "Cosmoxyn Loom could not use the keychain (item busy)."
    );
    assert_eq!(
        tr::loom::youtube::error::generic("Bad title"),
        "YouTube said: Bad title"
    );
    assert_eq!(
        tr::loom::youtube::error::local("disk full"),
        "Cosmoxyn Loom hit a problem: disk full"
    );
    assert_eq!(
        tr::loom::share::error::server_refused("Already shared"),
        "The server refused the video: Already shared"
    );
    for percent in [0_u32, 7, 99] {
        assert_eq!(
            tr::loom::recordings::status::uploading(percent),
            format!("Uploading {percent}%")
        );
    }
    assert_eq!(
        tr::loom::team_api::error::server(500),
        "The server had a problem (500)."
    );
    assert_eq!(
        tr::loom::team_api::error::server("bad_reply"),
        "The server had a problem (bad_reply)."
    );
}

/// W22: tables whose screens Loom hides (D44, D82: the CLI, Feedback,
/// License and Integrations pages, Instant Mode's quality row) and Instant's
/// own crash message. Their strings may still name Cap; nothing else may.
const HIDDEN_SURFACES: &[&str] = &[
    "settings.cli.",
    "settings.feedback.",
    "settings.license.",
    "settings.integrations.",
    "settings.quality.instant.",
    "message.recording.crashed_before_capture",
];

/// "Cap" as a word: not inside "Capture", "Caps" or "escape".
fn names_cap(text: &str) -> bool {
    text.match_indices("Cap").any(|(at, _)| {
        let before = text[..at].chars().next_back();
        let after = text[at + 3..].chars().next();
        !before.is_some_and(|c| c.is_ascii_alphabetic())
            && !after.is_some_and(|c| c.is_ascii_alphabetic())
    }) || text.contains("cap.so")
}

#[test]
fn names_cap_finds_the_word_only() {
    for named in [
        "Cap",
        "Allow Cap in",
        "Cap-CLI",
        "Capの",
        "Cap CLI",
        "cap.so/pricing",
        "(Cap)",
    ] {
        assert!(names_cap(named), "{named}");
    }
    for clean in [
        "Capture",
        "Captions",
        "Caps Lock",
        "escape",
        "Cosmoxyn Loom",
    ] {
        assert!(!names_cap(clean), "{clean}");
    }
}

#[test]
fn w22_visible_strings_never_name_cap() {
    for (code, catalog) in CATALOGS {
        let mut table = "";
        for line in catalog.lines() {
            let line = line.trim();
            if line.starts_with('#') {
                continue;
            }
            if let Some(name) = line
                .strip_prefix('[')
                .and_then(|line| line.strip_suffix(']'))
            {
                table = name;
                continue;
            }
            let Some((key, value)) = line.split_once(" = ") else {
                continue;
            };
            let path = format!("{table}.{key}");
            if HIDDEN_SURFACES
                .iter()
                .any(|hidden| path.starts_with(hidden))
            {
                continue;
            }
            let shown = value.split_once("text = \"").map_or(value, |(_, text)| {
                text.split_once("\", context")
                    .map_or(text, |(text, _)| text)
            });
            assert!(!names_cap(shown), "{code}.toml {path} names Cap: {shown}");
        }
    }
}

#[test]
fn w22_loom_english_literals() {
    let pairs: &[(&str, &str)] = &[
        (
            tr::onboarding::overview::subtitle(),
            "Record in studio quality or grab a quick screenshot — Cosmoxyn Loom has a mode for both.",
        ),
        (tr::editor::export::destination::link(), "YouTube"),
        (tr::editor::export::cta::create_link(), "Share to YouTube"),
    ];
    for (actual, expected) in pairs {
        assert_eq!(actual, expected);
    }
}
