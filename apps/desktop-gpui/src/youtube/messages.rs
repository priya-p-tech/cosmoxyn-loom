use super::{
    core_types::YouTubeError,
    keychain::KeychainError,
    oauth::{CallbackPages, callback_page},
    state::StoredError,
};
use crate::i18n::tr;

pub(crate) trait LoomUserMessage {
    fn user_message(&self) -> String;
}

impl LoomUserMessage for YouTubeError {
    fn user_message(&self) -> String {
        match self {
            Self::NotConfigured => tr::loom::youtube::error::not_configured().to_string(),
            Self::NotConnected => tr::loom::youtube::error::not_connected().to_string(),
            Self::ReconnectRequired => tr::loom::youtube::error::reconnect().to_string(),
            Self::Keychain(KeychainError::AccessDenied) => {
                tr::loom::youtube::error::keychain_denied().to_string()
            }
            Self::Keychain(KeychainError::Unavailable(message)) => {
                tr::loom::youtube::error::keychain_unavailable(message)
            }
            Self::StateMismatch => tr::loom::youtube::error::state_mismatch().to_string(),
            Self::AccessDenied | Self::Cancelled => {
                tr::loom::youtube::error::access_denied().to_string()
            }
            Self::TimedOut => tr::loom::youtube::error::timed_out().to_string(),
            Self::NoChannel => tr::loom::youtube::error::no_channel().to_string(),
            Self::YouTubeOff => tr::loom::youtube::error::youtube_off().to_string(),
            Self::QuotaExceeded => tr::loom::youtube::error::quota().to_string(),
            Self::UploadLimitExceeded => tr::loom::youtube::error::upload_limit().to_string(),
            Self::VideoTooLong => tr::loom::youtube::error::too_long().to_string(),
            Self::SessionExpired | Self::Network(_) => {
                tr::loom::youtube::error::network().to_string()
            }
            Self::Http {
                status, message, ..
            } => {
                if message.is_empty() {
                    tr::loom::youtube::error::generic(format!("HTTP {status}"))
                } else {
                    tr::loom::youtube::error::generic(message)
                }
            }
            Self::Io(message) => tr::loom::youtube::error::local(message),
        }
    }
}

pub(crate) fn failure_message(error: &StoredError) -> String {
    let message = error.message.as_str();
    match error.code.as_str() {
        "not_configured" => tr::loom::youtube::error::not_configured().to_string(),
        "not_connected" | "youtube_not_connected" => {
            tr::loom::youtube::error::not_connected().to_string()
        }
        "reconnect_required" => tr::loom::youtube::error::reconnect().to_string(),
        "keychain_denied" => tr::loom::youtube::error::keychain_denied().to_string(),
        "keychain_unavailable" => tr::loom::youtube::error::keychain_unavailable(message),
        "state_mismatch" => tr::loom::youtube::error::state_mismatch().to_string(),
        "access_denied" | "cancelled" => tr::loom::youtube::error::access_denied().to_string(),
        "timed_out" => tr::loom::youtube::error::timed_out().to_string(),
        "no_channel" => tr::loom::youtube::error::no_channel().to_string(),
        "youtube_off" => tr::loom::youtube::error::youtube_off().to_string(),
        "quota_exceeded" => tr::loom::youtube::error::quota().to_string(),
        "upload_limit_exceeded" => tr::loom::youtube::error::upload_limit().to_string(),
        "video_too_long" => tr::loom::youtube::error::too_long().to_string(),
        "network" | "session_expired" => tr::loom::youtube::error::network().to_string(),
        "http" => tr::loom::youtube::error::generic(message),
        "render_failed" | "render_interrupted" => {
            tr::loom::share::error::render_failed().to_string()
        }
        "file_missing" | "no_state" => tr::loom::share::error::file_missing().to_string(),
        "file_changed" => tr::loom::share::error::file_changed().to_string(),
        "channel_changed" => tr::loom::share::error::channel_changed().to_string(),
        "failed" => tr::loom::share::error::stopped().to_string(),
        "disk_space" => tr::loom::share::error::disk_space().to_string(),
        "signed_out" => tr::editor::export::sign_in_required().to_string(),
        "server_unavailable" | "rate_limited" | "server" => {
            tr::loom::share::error::server_unavailable().to_string()
        }
        "conflict" | "validation" | "server_decode" => {
            tr::loom::share::error::server_refused(message)
        }
        _ => tr::loom::youtube::error::local(message),
    }
}

pub(crate) fn callback_pages() -> CallbackPages {
    CallbackPages {
        connected: callback_page(
            tr::loom::youtube::callback::title(),
            tr::loom::youtube::callback::body(),
        ),
        cancelled: callback_page(
            tr::loom::youtube::error::access_denied(),
            tr::loom::youtube::callback::body(),
        ),
        invalid: callback_page(
            tr::loom::youtube::callback::state_mismatch(),
            tr::loom::youtube::error::state_mismatch(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keychain_denied_message_names_the_keychain() {
        let message = YouTubeError::Keychain(KeychainError::AccessDenied).user_message();
        assert_eq!(
            message,
            "Allow Cosmoxyn Loom to use the keychain, then try again."
        );
        assert!(
            YouTubeError::Keychain(KeychainError::Unavailable("busy".into()))
                .user_message()
                .contains("keychain")
        );
    }

    #[test]
    fn every_error_has_a_message_without_cap() {
        let errors = [
            YouTubeError::NotConfigured,
            YouTubeError::NotConnected,
            YouTubeError::ReconnectRequired,
            YouTubeError::Keychain(KeychainError::AccessDenied),
            YouTubeError::Keychain(KeychainError::Unavailable("busy".into())),
            YouTubeError::StateMismatch,
            YouTubeError::AccessDenied,
            YouTubeError::TimedOut,
            YouTubeError::Cancelled,
            YouTubeError::NoChannel,
            YouTubeError::YouTubeOff,
            YouTubeError::QuotaExceeded,
            YouTubeError::UploadLimitExceeded,
            YouTubeError::VideoTooLong,
            YouTubeError::SessionExpired,
            YouTubeError::Network("timed out".into()),
            YouTubeError::Http {
                status: 400,
                reason: None,
                message: "Bad title".into(),
            },
            YouTubeError::Http {
                status: 500,
                reason: None,
                message: String::new(),
            },
            YouTubeError::Io("disk full".into()),
        ];
        for error in errors {
            let message = error.user_message();
            assert!(!message.trim().is_empty(), "{error:?}");
            assert!(!message.contains("Cap "), "{error:?}: {message}");
        }
    }

    #[test]
    fn specific_errors_use_their_own_strings() {
        assert_eq!(
            YouTubeError::QuotaExceeded.user_message(),
            tr::loom::youtube::error::quota()
        );
        assert_eq!(
            YouTubeError::UploadLimitExceeded.user_message(),
            tr::loom::youtube::error::upload_limit()
        );
        assert_eq!(
            YouTubeError::ReconnectRequired.user_message(),
            "YouTube access was removed. Reconnect YouTube."
        );
        assert_eq!(
            YouTubeError::Http {
                status: 400,
                reason: None,
                message: "Bad title".into(),
            }
            .user_message(),
            "YouTube said: Bad title"
        );
        assert_eq!(
            YouTubeError::Http {
                status: 502,
                reason: None,
                message: String::new(),
            }
            .user_message(),
            "YouTube said: HTTP 502"
        );
    }

    #[test]
    fn share_failures_are_localized_from_their_code() {
        let message = |code: &str, text: &str| failure_message(&StoredError::new(code, text));
        assert_eq!(
            message("quota_exceeded", "ignored"),
            tr::loom::youtube::error::quota()
        );
        assert_eq!(
            message("upload_limit_exceeded", ""),
            tr::loom::youtube::error::upload_limit()
        );
        assert_eq!(
            message("youtube_not_connected", ""),
            tr::loom::youtube::error::not_connected()
        );
        assert_eq!(
            message("signed_out", ""),
            tr::editor::export::sign_in_required()
        );
        assert_eq!(message("http", "Bad title"), "YouTube said: Bad title");
        assert_eq!(
            message("conflict", "Already shared"),
            "The server refused the video: Already shared"
        );
        assert_eq!(
            message("render_interrupted", ""),
            tr::loom::share::error::render_failed()
        );
        assert_eq!(
            message("io", "disk full"),
            "Cosmoxyn Loom hit a problem: disk full"
        );
        for code in [
            "file_missing",
            "disk_space",
            "server_unavailable",
            "network",
            "reconnect_required",
            "no_channel",
            "youtube_off",
            "video_too_long",
            "not_configured",
            "keychain_denied",
        ] {
            let text = message(code, "x");
            assert!(!text.trim().is_empty() && !text.contains("Cap "), "{code}");
        }
    }

    #[test]
    fn stopped_and_changed_shares_have_their_own_strings() {
        let message = |code: &str| failure_message(&StoredError::new(code, "English detail"));
        assert_eq!(message("failed"), tr::loom::share::error::stopped());
        assert_eq!(
            message("file_changed"),
            tr::loom::share::error::file_changed()
        );
        assert_eq!(
            message("channel_changed"),
            tr::loom::share::error::channel_changed()
        );
        assert_eq!(
            message("state_mismatch"),
            tr::loom::youtube::error::state_mismatch()
        );
        assert_eq!(
            message("access_denied"),
            tr::loom::youtube::error::access_denied()
        );
        assert_eq!(
            message("cancelled"),
            tr::loom::youtube::error::access_denied()
        );
        assert_eq!(message("timed_out"), tr::loom::youtube::error::timed_out());
        for code in [
            "failed",
            "file_changed",
            "channel_changed",
            "state_mismatch",
            "access_denied",
            "cancelled",
            "timed_out",
        ] {
            assert!(!message(code).contains("English detail"), "{code}");
        }
    }

    #[test]
    fn callback_pages_are_localized_html() {
        let pages = callback_pages();
        assert!(pages.connected.contains("YouTube connected"));
        assert!(
            pages
                .connected
                .contains("You can close this tab and return to Cosmoxyn Loom.")
        );
        assert!(pages.cancelled.contains("Google sign-in was cancelled."));
        assert!(pages.invalid.contains("This sign-in link is not valid."));
        for page in [&pages.connected, &pages.cancelled, &pages.invalid] {
            assert!(page.starts_with("<!DOCTYPE html>"));
            assert!(!page.contains("Cap"));
        }
    }
}
