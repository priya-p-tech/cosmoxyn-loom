use super::*;
use std::io::{BufRead, BufReader, Write};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct TestStore {
    directory: tempfile::TempDir,
    runtime: Option<tokio::runtime::Runtime>,
}

impl TestStore {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let store_path = directory.path().join("store");
        store::set_test_tauri_store_path(Some(store_path.clone()));
        assert!(store::set_auth(Some(serde_json::json!({
            "user_id": "original-user",
            "secret": { "api_key": "original-token" },
            "plan": { "upgraded": true }
        }))));
        assert!(store::set_store_value(
            "user_profile",
            serde_json::json!({
                "userId": "original-user",
                "profile": { "name": "Original user", "email": null, "imageUrl": null }
            })
        ));
        Self {
            directory,
            runtime: Some(crate::auth::store_isolated_runtime(store_path)),
        }
    }

    fn with_server(server: &str) -> Self {
        let test_store = Self::new();
        assert!(store::set_store_setting(
            store::GENERAL_SETTINGS,
            "serverUrl",
            server.into()
        ));
        test_store
    }

    fn path(&self) -> std::path::PathBuf {
        self.directory.path().join("store")
    }
}

impl Drop for TestStore {
    fn drop(&mut self) {
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_background();
        }
        store::set_test_tauri_store_path(None);
    }
}

struct RecordingServer {
    origin: String,
    heads: Arc<Mutex<Vec<String>>>,
}

impl RecordingServer {
    fn start(profile_status: &'static str) -> Self {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let heads = Arc::new(Mutex::new(Vec::new()));
        std::thread::spawn({
            let heads = heads.clone();
            move || {
                for stream in listener.incoming() {
                    let Ok(stream) = stream else {
                        return;
                    };
                    let heads = heads.clone();
                    std::thread::spawn(move || serve(stream, &heads, profile_status));
                }
            }
        });
        Self { origin, heads }
    }

    fn requests(&self, method_and_path: &str) -> Vec<String> {
        self.heads
            .lock()
            .unwrap()
            .iter()
            .filter(|head| {
                head.lines()
                    .next()
                    .is_some_and(|line| line.starts_with(&format!("{method_and_path} ")))
            })
            .cloned()
            .collect()
    }

    fn paths(&self) -> Vec<String> {
        self.heads
            .lock()
            .unwrap()
            .iter()
            .filter_map(|head| head.lines().next()?.split_whitespace().nth(1))
            .map(str::to_string)
            .collect()
    }
}

fn serve(stream: std::net::TcpStream, heads: &Mutex<Vec<String>>, profile_status: &str) {
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut reader = BufReader::new(stream);
    let mut head = String::new();
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        head.push_str(&line);
        if line == "\r\n" {
            break;
        }
    }
    let path = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or_default()
        .to_string();
    heads.lock().unwrap().push(head);
    let (status, body) = match path.as_str() {
        "/healthz" => ("200 OK", r#"{"ok":true}"#),
        "/api/auth/signout" => ("204 No Content", ""),
        "/api/desktop/user/profile" => (profile_status, r#"{"error":"unauthorized"}"#),
        _ => ("404 Not Found", r#"{"error":"not_found"}"#),
    };
    let mut stream = reader.into_inner();
    let _ = stream.write_all(
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .as_bytes(),
    );
}

fn refused_origin() -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    format!("http://{}", listener.local_addr().unwrap())
}

fn settings<'a>(
    cx: &'a mut gpui::TestAppContext,
    test_store: &TestStore,
) -> (Entity<SettingsWindow>, &'a mut gpui::VisualTestContext) {
    cx.executor().allow_parking();
    let handle = test_store.runtime.as_ref().unwrap().handle().clone();
    cx.update(|cx| gpui_tokio::init_from_handle(cx, handle));
    cx.update(SignIn::init);
    let cx = cx.add_empty_window();
    let settings = cx.update(|window, cx| {
        cx.new(|cx| SettingsWindow::new_with_theme(Page::General, Theme::light(), window, cx))
    });
    (settings, cx)
}

fn run_for(cx: &mut gpui::VisualTestContext, duration: Duration, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + duration;
    loop {
        cx.run_until_parked();
        if done() || Instant::now() >= deadline {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[gpui::test]
fn server_change_signs_out_before_using_the_new_server(cx: &mut gpui::TestAppContext) {
    let server = RecordingServer::start("404 Not Found");
    let test_store = TestStore::with_server(&server.origin);
    let (settings, cx) = settings(cx, &test_store);
    settings.update_in(cx, |settings, window, cx| {
        assert!(settings.has_cap_pro);
        assert!(settings.user_profile.is_some());
        settings.confirm_server_url("https://other.example.com".into(), window, cx);
    });
    cx.simulate_prompt_answer(tr::common::ok());
    cx.run_until_parked();

    assert_eq!(crate::auth::server_url(), "https://other.example.com");
    assert!(!store::auth_snapshot().signed_in());
    assert!(store::store_section("user_profile").is_empty());
    settings.read_with(cx, |settings, _| {
        assert!(!settings.has_cap_pro);
        assert!(settings.user_profile.is_none());
    });
    run_for(cx, Duration::from_millis(400), || false);
    assert!(
        server.requests("POST /api/auth/signout").is_empty(),
        "{:?}",
        server.paths()
    );
}

#[gpui::test]
fn server_change_cancels_a_pending_browser_sign_in(cx: &mut gpui::TestAppContext) {
    let _deep_link = crate::auth::DEEP_LINK_TEST_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let test_store = TestStore::with_server(&refused_origin());
    assert!(crate::auth::sign_out());
    let (settings, cx) = settings(cx, &test_store);
    settings.update_in(cx, |settings, window, cx| {
        SignIn::global(cx).update(cx, |sign_in, cx| sign_in.start(SignInOrigin::Settings, cx));
        assert!(SignIn::global(cx).read(cx).is_waking());
        settings.confirm_server_url("https://other.example.com".into(), window, cx);
    });
    cx.simulate_prompt_answer(tr::common::ok());
    cx.run_until_parked();

    settings.read_with(cx, |_, cx| {
        assert!(!SignIn::global(cx).read(cx).is_pending())
    });
    assert!(!crate::auth::deep_link_armed());
    assert_eq!(crate::auth::server_url(), "https://other.example.com");
    assert!(!store::auth_snapshot().signed_in());
}

#[gpui::test]
fn cancelling_a_server_change_keeps_the_account(cx: &mut gpui::TestAppContext) {
    let server = RecordingServer::start("404 Not Found");
    let test_store = TestStore::with_server(&server.origin);
    let (settings, cx) = settings(cx, &test_store);
    settings.update_in(cx, |settings, window, cx| {
        settings.confirm_server_url("https://other.example.com".into(), window, cx);
    });
    cx.simulate_prompt_answer(tr::common::cancel());
    cx.run_until_parked();

    assert_eq!(crate::auth::server_url(), server.origin);
    assert!(store::auth_snapshot().signed_in());
    settings.read_with(cx, |settings, _| {
        assert!(settings.has_cap_pro);
        assert!(settings.user_profile.is_some());
    });
}

#[gpui::test]
fn server_change_stops_when_sign_out_cannot_be_saved(cx: &mut gpui::TestAppContext) {
    let server = RecordingServer::start("404 Not Found");
    let test_store = TestStore::with_server(&server.origin);
    let (settings, cx) = settings(cx, &test_store);
    settings.update_in(cx, |settings, window, cx| {
        settings.confirm_server_url("https://other.example.com".into(), window, cx);
    });
    std::fs::write(test_store.path(), "corrupt settings").unwrap();
    cx.simulate_prompt_answer(tr::common::ok());
    cx.run_until_parked();

    settings.read_with(cx, |settings, _| {
        assert_eq!(settings.server_url, server.origin);
        assert_eq!(settings.settings.server_url, server.origin);
        assert!(settings.has_cap_pro);
        assert!(settings.user_profile.is_some());
    });
    assert_eq!(
        std::fs::read_to_string(test_store.path()).unwrap(),
        "corrupt settings"
    );
}

#[gpui::test]
fn dt05_user_sign_out_revokes_the_key_once(cx: &mut gpui::TestAppContext) {
    let server = RecordingServer::start("404 Not Found");
    let test_store = TestStore::with_server(&server.origin);
    let (settings, cx) = settings(cx, &test_store);
    settings.update_in(cx, |settings, window, cx| {
        settings.toggle_sign_in(window, cx)
    });
    assert!(!store::auth_snapshot().signed_in());
    settings.read_with(cx, |settings, cx| {
        assert!(settings.user_profile.is_none());
        assert!(!settings.has_cap_pro);
        assert!(!SignIn::global(cx).read(cx).is_pending());
    });

    run_for(cx, Duration::from_secs(10), || {
        !server.requests("POST /api/auth/signout").is_empty()
    });
    run_for(cx, Duration::from_millis(300), || false);
    let signout = server.requests("POST /api/auth/signout");
    assert_eq!(signout.len(), 1, "{:?}", server.paths());
    let head = signout[0].to_ascii_lowercase();
    assert!(
        head.contains("authorization: bearer original-token\r\n"),
        "{head}"
    );
    assert!(head.contains("x-cap-desktop-version:"), "{head}");
    let paths = server.paths();
    let healthz = paths.iter().position(|path| path == "/healthz");
    let revoke = paths.iter().position(|path| path == "/api/auth/signout");
    assert!(healthz.is_some() && healthz < revoke, "{paths:?}");
}

#[gpui::test]
fn dt05_a_rejected_key_signs_out_locally_without_revoking(cx: &mut gpui::TestAppContext) {
    let server = RecordingServer::start("401 Unauthorized");
    let test_store = TestStore::with_server(&server.origin);
    let (settings, cx) = settings(cx, &test_store);
    settings.update_in(cx, |settings, window, cx| {
        settings.refresh_user_profile(window, cx)
    });
    run_for(cx, Duration::from_secs(10), || {
        !store::auth_snapshot().signed_in()
    });
    assert!(!store::auth_snapshot().signed_in());
    assert_eq!(
        server.requests("GET /api/desktop/user/profile").len(),
        1,
        "{:?}",
        server.paths()
    );
    run_for(cx, Duration::from_millis(400), || false);
    assert!(
        server.requests("POST /api/auth/signout").is_empty(),
        "{:?}",
        server.paths()
    );
}

#[gpui::test]
fn the_sign_in_button_cancels_while_the_server_wakes(cx: &mut gpui::TestAppContext) {
    let _deep_link = crate::auth::DEEP_LINK_TEST_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let test_store = TestStore::with_server(&refused_origin());
    assert!(crate::auth::sign_out());
    let (settings, cx) = settings(cx, &test_store);
    settings.update_in(cx, |settings, window, cx| {
        settings.toggle_sign_in(window, cx);
        let sign_in = SignIn::global(cx);
        assert!(sign_in.read(cx).is_waking());
        assert_eq!(
            sign_in.read(cx).pending_origin(),
            Some(SignInOrigin::Settings)
        );
        settings.toggle_sign_in(window, cx);
        assert!(!SignIn::global(cx).read(cx).is_pending());
    });
    cx.run_until_parked();
    assert_eq!(cx.opened_url(), None);
    assert!(!crate::auth::deep_link_armed());
    assert!(!store::auth_snapshot().signed_in());
}
