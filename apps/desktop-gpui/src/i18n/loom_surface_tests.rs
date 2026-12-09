use super::*;

const LOOM_MARKER: &str = "# === Cosmoxyn Loom";
const CAP_NAMES: &[&str] = &["Cap ", "Cap.", "Cap,", "Cap\"", "cap.so", "Cap's"];

pub(super) fn is_loom_surface_key(key: &str) -> bool {
    key.starts_with("loom.")
}

fn loom_block() -> &'static str {
    let catalog = include_str!("../../locales/en.toml");
    let start = catalog
        .find(LOOM_MARKER)
        .expect("locales/en.toml keeps the Cosmoxyn Loom marker");
    &catalog[start..]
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
    assert_eq!(tr::loom::nav::youtube(), "YouTube");
    assert_eq!(tr::loom::nav::team_videos(), "Team videos");
}

#[test]
fn loom_keys_live_below_the_loom_marker() {
    let catalog = include_str!("../../locales/en.toml");
    let marker = catalog.find(LOOM_MARKER).unwrap();
    assert!(
        !catalog[..marker].contains("[loom."),
        "loom tables must sit inside the Cosmoxyn Loom block"
    );
    assert!(loom_block().contains("[loom.nav]"));
}

#[test]
fn loom_strings_never_name_cap() {
    let block = loom_block();
    for banned in CAP_NAMES {
        assert!(
            !block.contains(banned),
            "the Cosmoxyn Loom block names Cap ({banned:?})"
        );
    }
}
