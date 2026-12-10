use super::core_types::{KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeychainError {
    AccessDenied,
    Unavailable(String),
}

pub trait SecretStore: Send + Sync {
    fn get(&self) -> Result<Option<String>, KeychainError>;
    fn set(&self, secret: &str) -> Result<(), KeychainError>;
    fn delete(&self) -> Result<(), KeychainError>;
}

pub struct OsKeychain {
    service: String,
    account: String,
}

impl OsKeychain {
    pub fn youtube() -> Self {
        Self::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
    }

    pub fn new(service: &str, account: &str) -> Self {
        Self {
            service: service.to_string(),
            account: account.to_string(),
        }
    }

    fn entry(&self) -> Result<keyring::Entry, KeychainError> {
        keyring::Entry::new(&self.service, &self.account).map_err(map_error)
    }
}

impl SecretStore for OsKeychain {
    fn get(&self) -> Result<Option<String>, KeychainError> {
        match self.entry()?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(map_error(error)),
        }
    }

    fn set(&self, secret: &str) -> Result<(), KeychainError> {
        self.entry()?.set_password(secret).map_err(map_error)
    }

    fn delete(&self) -> Result<(), KeychainError> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(map_error(error)),
        }
    }
}

fn map_error(error: keyring::Error) -> KeychainError {
    match error {
        keyring::Error::NoStorageAccess(_) => KeychainError::AccessDenied,
        keyring::Error::PlatformFailure(error) => KeychainError::Unavailable(error.to_string()),
        keyring::Error::BadEncoding(_) => {
            KeychainError::Unavailable("stored secret is not UTF-8".to_string())
        }
        keyring::Error::BadDataFormat(_, _) => {
            KeychainError::Unavailable("stored secret is malformed".to_string())
        }
        keyring::Error::NoDefaultStore => {
            KeychainError::Unavailable("no credential store on this system".to_string())
        }
        keyring::Error::Ambiguous(_) => {
            KeychainError::Unavailable("more than one keychain item matches".to_string())
        }
        other => KeychainError::Unavailable(other.to_string()),
    }
}

#[cfg(any(test, feature = "testing"))]
#[derive(Default)]
pub struct MemoryKeychain {
    secret: std::sync::Mutex<Option<String>>,
    denied: std::sync::atomic::AtomicBool,
}

#[cfg(any(test, feature = "testing"))]
impl MemoryKeychain {
    pub fn holding(secret: &str) -> Self {
        let keychain = Self::default();
        *keychain.lock() = Some(secret.to_string());
        keychain
    }

    pub fn deny(&self) {
        self.denied.store(true, std::sync::atomic::Ordering::SeqCst);
    }

    pub fn peek(&self) -> Option<String> {
        self.lock().clone()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.secret
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn check(&self) -> Result<(), KeychainError> {
        if self.denied.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(KeychainError::AccessDenied);
        }
        Ok(())
    }
}

#[cfg(any(test, feature = "testing"))]
impl SecretStore for MemoryKeychain {
    fn get(&self) -> Result<Option<String>, KeychainError> {
        self.check()?;
        Ok(self.lock().clone())
    }

    fn set(&self, secret: &str) -> Result<(), KeychainError> {
        self.check()?;
        *self.lock() = Some(secret.to_string());
        Ok(())
    }

    fn delete(&self) -> Result<(), KeychainError> {
        self.check()?;
        *self.lock() = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_keychain_round_trip() {
        let keychain = MemoryKeychain::default();
        assert_eq!(keychain.get(), Ok(None));
        keychain.set("refresh-1").unwrap();
        assert_eq!(keychain.get(), Ok(Some("refresh-1".to_string())));
        keychain.set("refresh-2").unwrap();
        assert_eq!(keychain.get(), Ok(Some("refresh-2".to_string())));
        keychain.delete().unwrap();
        assert_eq!(keychain.get(), Ok(None));
        assert_eq!(keychain.delete(), Ok(()));
    }

    #[test]
    fn denied_memory_keychain_refuses_every_call() {
        let keychain = MemoryKeychain::holding("refresh-1");
        keychain.deny();
        assert_eq!(keychain.get(), Err(KeychainError::AccessDenied));
        assert_eq!(keychain.set("x"), Err(KeychainError::AccessDenied));
        assert_eq!(keychain.delete(), Err(KeychainError::AccessDenied));
        assert_eq!(keychain.peek().as_deref(), Some("refresh-1"));
    }

    #[test]
    fn keyring_errors_map_without_the_secret() {
        let denied = keyring::Error::NoStorageAccess("locked".into());
        assert_eq!(map_error(denied), KeychainError::AccessDenied);
        let platform = keyring::Error::PlatformFailure("item busy".into());
        assert_eq!(
            map_error(platform),
            KeychainError::Unavailable("item busy".to_string())
        );
        let bad = keyring::Error::BadEncoding(b"refresh-secret\xff".to_vec());
        let KeychainError::Unavailable(message) = map_error(bad) else {
            panic!("bad encoding is unavailable");
        };
        assert!(!message.contains("refresh-secret"));
        let malformed = keyring::Error::BadDataFormat(b"refresh-secret".to_vec(), "x".into());
        let KeychainError::Unavailable(message) = map_error(malformed) else {
            panic!("bad data is unavailable");
        };
        assert!(!message.contains("refresh-secret"));
    }

    #[test]
    fn youtube_item_uses_the_shared_service_and_account() {
        let keychain = OsKeychain::youtube();
        assert_eq!(keychain.service, "com.cosmoxyn.loom.youtube");
        assert_eq!(keychain.account, "refresh_token");
    }

    #[test]
    #[ignore = "touches the real OS keychain; run once by hand on each OS"]
    fn os_keychain_round_trip() {
        let keychain = OsKeychain::new(KEYCHAIN_SERVICE, "loom-selftest");
        keychain.delete().unwrap();
        assert_eq!(keychain.get(), Ok(None));
        keychain.set("loom-selftest-secret").unwrap();
        assert_eq!(keychain.get(), Ok(Some("loom-selftest-secret".to_string())));
        keychain.delete().unwrap();
        assert_eq!(keychain.get(), Ok(None));
    }
}
