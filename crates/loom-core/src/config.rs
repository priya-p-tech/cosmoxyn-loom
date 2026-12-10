pub use crate::youtube::core_types::{KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE};

pub const APP_ID: &str = "com.cosmoxyn.loom";
pub const APP_NAME: &str = "Cosmoxyn Loom";

const BUILD_SERVER_URL: &str = match option_env!("LOOM_SERVER_URL") {
    Some(url) => url,
    None => "http://localhost:8080",
};

const BUILD_RELEASES_URL: &str = match option_env!("LOOM_RELEASES_URL") {
    Some(url) => url,
    None => "https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest",
};

pub fn default_server_url() -> &'static str {
    BUILD_SERVER_URL
}

pub fn releases_url() -> &'static str {
    BUILD_RELEASES_URL
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_is_cosmoxyn_loom() {
        assert_eq!(APP_ID, "com.cosmoxyn.loom");
        assert_eq!(KEYCHAIN_SERVICE, "com.cosmoxyn.loom.youtube");
        assert_eq!(KEYCHAIN_ACCOUNT, "refresh_token");
    }

    #[test]
    fn defaults_never_name_cap() {
        for url in [default_server_url(), releases_url()] {
            assert!(url.starts_with("http"), "{url}");
            assert!(!url.contains(concat!("cap", ".so")), "{url}");
            assert!(!url.contains(concat!("cap", ".link")), "{url}");
            assert!(!url.ends_with('/'), "{url}");
        }
        if option_env!("LOOM_SERVER_URL").is_none() {
            assert_eq!(default_server_url(), "http://localhost:8080");
        }
        if option_env!("LOOM_RELEASES_URL").is_none() {
            assert!(releases_url().ends_with("/releases/latest"));
        }
    }
}
