use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const API_KEY: &str = "k_-AZ09";
const USER_ID: &str = "665f1c2e9b1d4a0012345678";
const PLAN_FIXTURE: &str = include_str!("../../../../loom-server/contract/fixtures/plan.json");
const ORGANIZATIONS_FIXTURE: &str =
    include_str!("../../../../loom-server/contract/fixtures/organizations.json");
const UNAUTHORIZED_FIXTURE: &str =
    include_str!("../../../../loom-server/contract/fixtures/error-unauthorized.json");

struct TestStore {
    _directory: tempfile::TempDir,
}

impl TestStore {
    fn new(server: &str) -> Self {
        let directory = tempfile::tempdir().unwrap();
        store::set_test_tauri_store_path(Some(directory.path().join("store")));
        assert!(store::set_store_setting(
            store::GENERAL_SETTINGS,
            "serverUrl",
            server.into()
        ));
        Self {
            _directory: directory,
        }
    }

    fn signed_in(server: &str) -> Self {
        let test_store = Self::new(server);
        assert!(store::set_auth(Some(json!({
            "user_id": USER_ID,
            "secret": { "api_key": API_KEY },
            "plan": null
        }))));
        test_store
    }
}

impl Drop for TestStore {
    fn drop(&mut self) {
        store::set_test_tauri_store_path(None);
    }
}

#[derive(Debug, Clone)]
struct Seen {
    target: String,
    head: String,
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

async fn read_head(stream: &mut TcpStream) -> Option<String> {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        head.push(stream.read_u8().await.ok()?);
    }
    Some(String::from_utf8_lossy(&head).into_owned())
}

fn target_of(head: &str) -> String {
    head.lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or_default()
        .to_string()
}

async fn respond(stream: &mut TcpStream, status: &str, extra_headers: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\n{extra_headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await.unwrap();
    stream.shutdown().await.ok();
}

async fn serve_loom(mut stream: TcpStream, seen: Arc<Mutex<Vec<Seen>>>) {
    let Some(head) = read_head(&mut stream).await else {
        return;
    };
    let target = target_of(&head);
    seen.lock().unwrap().push(Seen {
        target: target.clone(),
        head: head.clone(),
    });
    let json = "Content-Type: application/json\r\n";
    let path = target.split('?').next().unwrap_or_default();
    match path {
        "/healthz" => {
            tokio::time::sleep(Duration::from_secs(1)).await;
            respond(
                &mut stream,
                "200 OK",
                &format!("{json}Cache-Control: no-store\r\n"),
                r#"{"ok":true}"#,
            )
            .await;
        }
        "/api/desktop/session/request" => {
            let request = reqwest::Url::parse(&format!("http://mock{target}")).unwrap();
            let query = query_map(&request);
            let port = query.get("port").and_then(|port| port.parse::<u16>().ok());
            match port {
                Some(port) if query.get("type").map(String::as_str) == Some("api_key") => {
                    let mut location = reqwest::Url::parse("http://127.0.0.1").unwrap();
                    location.set_port(Some(port)).unwrap();
                    location
                        .query_pairs_mut()
                        .append_pair("type", "api_key")
                        .append_pair("api_key", API_KEY)
                        .append_pair("user_id", USER_ID);
                    if let Some(state) = query.get("state") {
                        location.query_pairs_mut().append_pair("state", state);
                    }
                    respond(
                        &mut stream,
                        "302 Found",
                        &format!("Location: {location}\r\n"),
                        "",
                    )
                    .await;
                }
                _ => {
                    respond(
                        &mut stream,
                        "400 Bad Request",
                        json,
                        r#"{"error":"invalid"}"#,
                    )
                    .await
                }
            }
        }
        "/api/desktop/plan" | "/api/desktop/organizations"
            if head.to_ascii_lowercase().contains(&format!(
                "authorization: bearer {}\r\n",
                API_KEY.to_ascii_lowercase()
            )) =>
        {
            let body = if path == "/api/desktop/plan" {
                PLAN_FIXTURE
            } else {
                ORGANIZATIONS_FIXTURE
            };
            respond(&mut stream, "200 OK", json, body).await;
        }
        "/api/desktop/plan" | "/api/desktop/organizations" => {
            respond(&mut stream, "401 Unauthorized", json, UNAUTHORIZED_FIXTURE).await;
        }
        "/api/auth/signout" => respond(&mut stream, "204 No Content", "", "").await,
        _ => {
            respond(
                &mut stream,
                "404 Not Found",
                json,
                r#"{"error":"not_found"}"#,
            )
            .await
        }
    }
}

async fn start_loom_mock() -> (String, Arc<Mutex<Vec<Seen>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    tokio::spawn({
        let seen = seen.clone();
        async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(serve_loom(stream, seen.clone()));
            }
        }
    });
    (origin, seen)
}

fn requests_to(seen: &Mutex<Vec<Seen>>, path: &str) -> Vec<Seen> {
    seen.lock()
        .unwrap()
        .iter()
        .filter(|request| request.target.split('?').next() == Some(path))
        .cloned()
        .collect()
}

#[test]
fn dt05_sign_in_contract_end_to_end() {
    let _deep_link = DEEP_LINK_TEST_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let _shared_client = SHARED_API_CLIENT_TEST_LOCK.blocking_lock();
    reset_shared_api_client();
    runtime().block_on(async {
        let (mock, seen) = start_loom_mock().await;
        let _store = TestStore::new(&mock);

        assert_eq!(server_url(), mock);
        let session = begin_sign_in(&server_url()).unwrap();
        let port = reqwest::Url::parse(&session.url)
            .unwrap()
            .query_pairs()
            .find(|(key, _)| key == "port")
            .and_then(|(_, port)| port.parse::<u16>().ok())
            .expect("loopback port");
        let state = query_map(&reqwest::Url::parse(&session.url).unwrap())
            .remove("state")
            .expect("state");
        assert_eq!(
            session.url,
            format!(
                "{mock}/api/desktop/session/request?type=api_key&port={port}&platform=web&state={state}"
            )
        );

        let woke = tokio::time::timeout(
            Duration::from_secs(20),
            wake_server(&mock, WakeBudget::default()),
        )
        .await
        .unwrap();
        assert!(woke.is_ok(), "{woke:?}");
        let healthz = requests_to(&seen, "/healthz");
        assert_eq!(healthz.len(), 1);
        assert!(
            !healthz[0]
                .head
                .to_ascii_lowercase()
                .contains("authorization:")
        );

        let browser = reqwest::Client::builder().no_proxy().build().unwrap();
        let landing = browser.get(&session.url).send().await.unwrap();
        assert_eq!(landing.status(), reqwest::StatusCode::OK);
        assert_eq!(landing.url().host_str(), Some("127.0.0.1"));
        assert_eq!(landing.url().port(), Some(port));
        assert!(landing.text().await.unwrap().contains("signed in"));
        let request = requests_to(&seen, "/api/desktop/session/request");
        assert_eq!(request.len(), 1);
        assert_eq!(
            request[0].target,
            format!("/api/desktop/session/request?type=api_key&port={port}&platform=web&state={state}")
        );

        let params = session
            .wait(tokio::time::sleep(Duration::from_secs(5)))
            .await
            .unwrap();
        assert_eq!(
            params,
            AuthParams::ApiKey {
                api_key: API_KEY.into(),
                user_id: USER_ID.into(),
            }
        );
        session.mark_completed();
        drop(session);

        process_auth_data(params).unwrap();
        let plan = update_auth_plan().await;
        assert!(plan.is_ok(), "{plan:?}");
        let snapshot = store::auth_snapshot();
        assert_eq!(snapshot.token.as_deref(), Some(API_KEY));
        assert!(snapshot.is_upgraded());
        let auth = store::store_section("auth");
        assert_eq!(auth.get("user_id"), Some(&json!(USER_ID)));
        assert_eq!(
            auth.get("organizations"),
            Some(&serde_json::from_str::<Value>(ORGANIZATIONS_FIXTURE).unwrap())
        );

        let plan_requests = requests_to(&seen, "/api/desktop/plan");
        assert_eq!(plan_requests.len(), 1);
        let head = plan_requests[0].head.to_ascii_lowercase();
        assert!(
            head.contains(&format!(
                "authorization: bearer {}\r\n",
                API_KEY.to_ascii_lowercase()
            )),
            "{head}"
        );
        assert!(
            head.contains(&format!(
                "x-cap-desktop-version: {}\r\n",
                env!("CARGO_PKG_VERSION")
            )),
            "{head}"
        );
        assert_eq!(requests_to(&seen, "/api/desktop/organizations").len(), 1);
    });
    reset_shared_api_client();
}

#[test]
fn dt05_sign_out_revokes_the_key_on_the_server() {
    runtime().block_on(async {
        let (mock, seen) = start_loom_mock().await;
        tokio::time::timeout(
            Duration::from_secs(5),
            revoke_api_key(mock.clone(), API_KEY.into()),
        )
        .await
        .unwrap();
        let signout = requests_to(&seen, "/api/auth/signout");
        assert_eq!(signout.len(), 1);
        let head = signout[0].head.to_ascii_lowercase();
        assert!(
            head.starts_with("post /api/auth/signout http/1.1\r\n"),
            "{head}"
        );
        assert!(
            head.contains(&format!(
                "authorization: bearer {}\r\n",
                API_KEY.to_ascii_lowercase()
            )),
            "{head}"
        );
        assert!(head.contains("x-cap-desktop-version:"), "{head}");
        assert!(!head.contains("content-type:"), "{head}");
    });
}

async fn start_signout_mock(
    signout_hold: Duration,
    signout_status: &'static str,
) -> (
    String,
    Arc<Mutex<Vec<Seen>>>,
    tokio::sync::mpsc::UnboundedReceiver<()>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (received_tx, received_rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn({
        let seen = seen.clone();
        async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let seen = seen.clone();
                let received_tx = received_tx.clone();
                tokio::spawn(async move {
                    let Some(head) = read_head(&mut stream).await else {
                        return;
                    };
                    let target = target_of(&head);
                    seen.lock().unwrap().push(Seen {
                        target: target.clone(),
                        head,
                    });
                    if target == "/api/auth/signout" {
                        received_tx.send(()).ok();
                        tokio::time::sleep(signout_hold).await;
                        respond(&mut stream, signout_status, "", "").await;
                    } else {
                        respond(&mut stream, "200 OK", "", r#"{"ok":true}"#).await;
                    }
                });
            }
        }
    });
    (origin, seen, received_rx)
}

#[test]
fn dt05_sign_out_revoke_survives_a_waking_server() {
    runtime().block_on(async {
        let (mock, seen, mut received) =
            start_signout_mock(Duration::from_secs(30), "204 No Content").await;
        let mut revoke = pin!(revoke_api_key(mock, API_KEY.into()));
        tokio::select! {
            _ = &mut revoke => panic!("the revoke ended before the server answered"),
            _ = received.recv() => {}
        }
        tokio::time::pause();
        let held_from = tokio::time::Instant::now();
        let revoked = revoke.await;
        let held_for = held_from.elapsed();
        tokio::time::resume();
        assert!(revoked);
        assert!(held_for >= Duration::from_secs(30), "{held_for:?}");
        let signout = requests_to(&seen, "/api/auth/signout");
        assert_eq!(signout.len(), 1);
        assert!(
            signout[0].head.to_ascii_lowercase().contains(&format!(
                "authorization: bearer {}\r\n",
                API_KEY.to_ascii_lowercase()
            )),
            "{}",
            signout[0].head
        );
    });
}

#[test]
fn dt05_sign_out_revoke_wakes_the_server_before_posting() {
    runtime().block_on(async {
        let (mock, seen, _received) = start_signout_mock(Duration::ZERO, "204 No Content").await;
        let revoked = tokio::time::timeout(
            Duration::from_secs(10),
            revoke_api_key(mock, API_KEY.into()),
        )
        .await
        .unwrap();
        assert!(revoked);
        let targets: Vec<String> = seen
            .lock()
            .unwrap()
            .iter()
            .map(|request| request.target.clone())
            .collect();
        assert_eq!(targets, ["/healthz", "/api/auth/signout"]);
        let healthz = seen.lock().unwrap()[0].head.to_ascii_lowercase();
        assert!(!healthz.contains("authorization:"), "{healthz}");
    });
}

#[test]
fn dt05_sign_out_revoke_reports_a_rejected_key_without_retrying() {
    runtime().block_on(async {
        let (mock, seen, _received) = start_signout_mock(Duration::ZERO, "401 Unauthorized").await;
        let revoked = tokio::time::timeout(
            Duration::from_secs(10),
            revoke_api_key(mock, API_KEY.into()),
        )
        .await
        .unwrap();
        assert!(!revoked);
        assert_eq!(requests_to(&seen, "/api/auth/signout").len(), 1);
    });
}

#[test]
fn dt05_sign_out_revoke_never_posts_to_a_server_that_stays_down() {
    runtime().block_on(async {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        tokio::time::pause();
        let started = std::time::Instant::now();
        let revoked = revoke_api_key(origin, API_KEY.into()).await;
        tokio::time::resume();
        assert!(!revoked);
        assert!(started.elapsed() < Duration::from_secs(10));
    });
}

async fn held_request(
    send: impl Future<Output = Result<reqwest::Response, AuthApiError>>,
    hold: Duration,
) -> (Result<reqwest::Response, AuthApiError>, Duration) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (received_tx, received_rx) = tokio::sync::oneshot::channel();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        read_head(&mut stream).await.unwrap();
        received_tx.send(()).unwrap();
        tokio::time::sleep(hold).await;
        respond(&mut stream, "200 OK", "", "").await;
    });
    let _store = TestStore::signed_in(&origin);
    let mut send = pin!(send);
    let result = tokio::select! {
        result = &mut send => return (result, Duration::ZERO),
        received = received_rx => received,
    };
    result.unwrap();
    tokio::time::pause();
    let held_from = tokio::time::Instant::now();
    let response = send.await;
    let held_for = held_from.elapsed();
    tokio::time::resume();
    server.abort();
    (response, held_for)
}

#[test]
fn dt05_api_requests_wait_up_to_90_seconds_for_a_waking_server() {
    let _shared_client = SHARED_API_CLIENT_TEST_LOCK.blocking_lock();
    reset_shared_api_client();
    runtime().block_on(async {
        let (slow, held_for) = held_request(
            authed_request(reqwest::Method::GET, "/api/desktop/plan", None),
            Duration::from_secs(80),
        )
        .await;
        assert_eq!(slow.unwrap().status(), reqwest::StatusCode::OK);
        assert!(held_for >= Duration::from_secs(80), "{held_for:?}");

        reset_shared_api_client();
        let (stuck, held_for) = held_request(
            authed_request(reqwest::Method::GET, "/api/desktop/plan", None),
            Duration::from_secs(600),
        )
        .await;
        assert!(matches!(stuck, Err(AuthApiError::Timeout)), "{stuck:?}");
        assert!(
            (Duration::from_secs(85)..=SERVER_REQUEST_TIMEOUT + Duration::from_secs(1))
                .contains(&held_for),
            "{held_for:?}"
        );
    });
    reset_shared_api_client();
}

#[test]
fn dt05_upload_client_keeps_its_45_second_timeout() {
    runtime().block_on(async {
        let client = api_client().unwrap();
        let (stuck, held_for) = held_request(
            async {
                let auth = store::auth_snapshot();
                client
                    .get(format!(
                        "{}/api/upload/signed",
                        normalize_server_url(&auth.server_url)
                    ))
                    .send()
                    .await
                    .map_err(|error| {
                        if error.is_timeout() {
                            AuthApiError::Timeout
                        } else {
                            AuthApiError::Other(error.to_string())
                        }
                    })
            },
            Duration::from_secs(600),
        )
        .await;
        assert!(matches!(stuck, Err(AuthApiError::Timeout)), "{stuck:?}");
        assert!(
            (Duration::from_secs(40)..=Duration::from_secs(46)).contains(&held_for),
            "{held_for:?}"
        );
    });
}

async fn play_browser(url: &str) -> (reqwest::Url, String) {
    let browser = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let mut jar: std::collections::BTreeMap<String, String> = Default::default();
    let mut next = reqwest::Url::parse(url).unwrap();
    for _ in 0..10 {
        let cookie = jar
            .iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; ");
        let mut request = browser.get(next.clone());
        if !cookie.is_empty() {
            request = request.header(reqwest::header::COOKIE, cookie);
        }
        let response = request.send().await.unwrap();
        for value in response.headers().get_all(reqwest::header::SET_COOKIE) {
            let pair = value
                .to_str()
                .unwrap()
                .split(';')
                .next()
                .unwrap_or_default();
            if let Some((name, value)) = pair.split_once('=') {
                if value.is_empty() {
                    jar.remove(name.trim());
                } else {
                    jar.insert(name.trim().to_string(), value.to_string());
                }
            }
        }
        let Some(location) = response.headers().get(reqwest::header::LOCATION) else {
            assert_eq!(response.status(), reqwest::StatusCode::OK, "{next}");
            let cookie = jar
                .iter()
                .map(|(name, value)| format!("{name}={value}"))
                .collect::<Vec<_>>()
                .join("; ");
            return (next, cookie);
        };
        next = next.join(location.to_str().unwrap()).unwrap();
    }
    panic!("the sign-in redirect chain did not end");
}

#[test]
#[ignore = "needs a running loom-server: node scripts/loom-e2e-real-server.mjs"]
fn real_server_sign_in_mints_a_key_that_works_on_api_me() {
    let server = std::env::var("LOOM_E2E_REAL_SERVER").expect("LOOM_E2E_REAL_SERVER");
    let email = std::env::var("LOOM_E2E_EMAIL").expect("LOOM_E2E_EMAIL");
    let out = std::env::var("LOOM_E2E_IDENTITY_OUT").expect("LOOM_E2E_IDENTITY_OUT");
    let _deep_link = DEEP_LINK_TEST_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let _shared_client = SHARED_API_CLIENT_TEST_LOCK.blocking_lock();
    reset_shared_api_client();
    runtime().block_on(async {
        let _store = TestStore::new(&server);
        assert_eq!(server_url(), server);
        wake_server(&server_url(), WakeBudget::default())
            .await
            .unwrap();
        let session = begin_sign_in(&server_url()).unwrap();
        let state = query_map(&reqwest::Url::parse(&session.url).unwrap())
            .remove("state")
            .expect("the sign-in URL carries a state");
        let port = query_map(&reqwest::Url::parse(&session.url).unwrap())
            .remove("port")
            .expect("loopback port");
        let browser = reqwest::Client::builder().no_proxy().build().unwrap();
        let planted = browser
            .get(format!(
                "http://127.0.0.1:{port}/?type=api_key&api_key=planted&user_id=planted"
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(planted.status(), reqwest::StatusCode::BAD_REQUEST);
        let (landing, cookie) = play_browser(&session.url).await;
        assert_eq!(landing.host_str(), Some("127.0.0.1"));
        assert_ne!(landing.port(), reqwest::Url::parse(&server).unwrap().port());
        assert_eq!(
            query_map(&landing).get("state"),
            Some(&state),
            "the server echoes the app's state on the loopback"
        );
        let params = session
            .wait(tokio::time::sleep(Duration::from_secs(30)))
            .await
            .unwrap();
        process_auth_data(params).unwrap();
        session.mark_completed();
        drop(session);

        let snapshot = store::auth_snapshot();
        let api_key = snapshot
            .token
            .clone()
            .expect("the store holds the minted key");
        assert!(api_key.len() >= 32, "{} chars", api_key.len());
        let response = authed_request(reqwest::Method::GET, "/api/me", None)
            .await
            .unwrap();
        assert_eq!(response.status(), reqwest::StatusCode::OK);
        let me: Value = response.json().await.unwrap();
        assert_eq!(me["email"], email.as_str());
        let user_id = store::store_section("auth")["user_id"].clone();
        assert!(user_id.as_str().is_some_and(|id| !id.is_empty()));
        assert!(!cookie.is_empty(), "the browser holds a web session cookie");
        std::fs::write(
            &out,
            serde_json::to_vec(&json!({
                "apiKey": api_key,
                "userId": user_id,
                "cookie": cookie,
            }))
            .unwrap(),
        )
        .unwrap();
    });
}
