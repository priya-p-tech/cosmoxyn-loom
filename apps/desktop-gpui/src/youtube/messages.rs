use super::{
    core_types::YouTubeError,
    keychain::KeychainError,
    oauth::{CallbackPages, callback_page},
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
