pub fn check(url: &str, release: bool) -> Result<(), String> {
    let invalid = || {
        format!(
            "LOOM_SERVER_URL must be an http(s) origin with no path or trailing slash, got {url:?}"
        )
    };
    if !url.chars().all(|c| c.is_ascii_graphic()) {
        return Err(invalid());
    }
    let (secure, authority) = match (url.strip_prefix("https://"), url.strip_prefix("http://")) {
        (Some(authority), _) => (true, authority),
        (None, Some(authority)) => (false, authority),
        (None, None) => return Err(invalid()),
    };
    let host = host_of(authority).ok_or_else(invalid)?;
    if !secure && release && !is_loopback(host) {
        return Err(format!(
            "LOOM_SERVER_URL must be an https:// origin in release builds (only loopback may use http://), got {url:?}"
        ));
    }
    Ok(())
}

fn host_of(authority: &str) -> Option<&str> {
    if authority.contains(['/', '?', '#', '@', '\\']) {
        return None;
    }
    let (host, port) = match authority.strip_prefix('[') {
        Some(bracketed) => {
            let end = bracketed.find(']')?;
            let host = &authority[..end + 2];
            if host.len() < 3 {
                return None;
            }
            (host, &authority[end + 2..])
        }
        None => match authority.split_once(':') {
            Some((host, _)) => (host, &authority[host.len()..]),
            None => (authority, ""),
        },
    };
    if host.is_empty() {
        return None;
    }
    if !port.is_empty() {
        let digits = port.strip_prefix(':')?;
        if digits.is_empty() || digits.len() > 5 || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        if digits.parse::<u32>().ok()? > u32::from(u16::MAX) {
            return None;
        }
    }
    Some(host)
}

fn is_loopback(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "[::1]"
}

#[cfg(test)]
mod tests {
    use super::check;

    #[test]
    fn accepts_bare_origins() {
        for url in [
            "https://loom.example.com",
            "https://loom.example.com:8443",
            "https://loom-abc1.onrender.com",
            "http://localhost:8080",
            "http://127.0.0.1:8080",
            "http://[::1]:8080",
            "http://LOCALHOST",
        ] {
            assert_eq!(check(url, false), Ok(()), "{url}");
            assert_eq!(check(url, true), Ok(()), "{url}");
        }
    }

    #[test]
    fn plain_http_to_a_remote_host_is_dev_only() {
        for url in [
            "http://loom.example.com",
            "http://10.0.0.5:8080",
            "http://localhost.example.com",
            "http://127.0.0.2:8080",
        ] {
            assert_eq!(check(url, false), Ok(()), "{url}");
            let error = check(url, true).unwrap_err();
            assert!(error.contains("must be an https:// origin"), "{error}");
        }
    }

    #[test]
    fn rejects_anything_that_is_not_a_bare_origin() {
        for url in [
            "",
            "loom.example.com",
            "ftp://loom.example.com",
            "https://",
            "https://bad.example/",
            "https://bad.example/api",
            "https://bad.example?x=1",
            "https://bad.example#top",
            "https://user:pass@bad.example",
            "https://bad.example:",
            "https://bad.example:http",
            "https://bad.example:99999",
            "https://bad.example:123456",
            "https://:8080",
            "https://[::1",
            "https://[]",
            "https://bad\\example",
            "https://bad example",
            "https://loom.example.test\n",
            "https://loom.example.test\r\n",
            "\thttps://loom.example.test",
            "https://loom.exa\u{7f}mple.test",
            "https://lööm.example.test",
            " https://loom.example.test",
        ] {
            for release in [false, true] {
                let error = check(url, release).unwrap_err();
                assert!(
                    error.contains("must be an http(s) origin"),
                    "{url:?}: {error}"
                );
            }
        }
    }
}
