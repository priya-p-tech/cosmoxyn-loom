use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
};

#[derive(Debug, Clone)]
pub(crate) struct Request {
    pub method: String,
    pub target: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Request {
    pub fn path(&self) -> &str {
        self.target
            .split_once('?')
            .map_or(self.target.as_str(), |(path, _)| path)
    }

    pub fn query(&self, key: &str) -> Option<String> {
        let (_, query) = self.target.split_once('?')?;
        form_pairs(query.as_bytes())
            .into_iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value)
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(header, _)| header.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }

    pub fn form(&self) -> HashMap<String, String> {
        form_pairs(&self.body).into_iter().collect()
    }

    pub fn bearer(&self) -> Option<&str> {
        self.header("authorization")?.strip_prefix("Bearer ")
    }
}

fn form_pairs(bytes: &[u8]) -> Vec<(String, String)> {
    reqwest::Url::parse("http://form.invalid/")
        .map(|mut url| {
            url.set_query(Some(&String::from_utf8_lossy(bytes)));
            url.query_pairs()
                .map(|(name, value)| (name.into_owned(), value.into_owned()))
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Debug, Clone)]
pub(crate) enum Reply {
    Http {
        status: u16,
        headers: Vec<(String, String)>,
        body: Vec<u8>,
    },
    Reset,
    Hang,
    Delay(Duration, Box<Reply>),
}

impl Reply {
    pub fn status(status: u16) -> Self {
        Self::Http {
            status,
            headers: Vec::new(),
            body: Vec::new(),
        }
    }

    pub fn json(status: u16, value: Value) -> Self {
        Self::Http {
            status,
            headers: vec![("Content-Type".into(), "application/json".into())],
            body: value.to_string().into_bytes(),
        }
    }

    pub fn text(status: u16, body: &str) -> Self {
        Self::Http {
            status,
            headers: vec![("Content-Type".into(), "text/plain; charset=utf-8".into())],
            body: body.as_bytes().to_vec(),
        }
    }

    pub fn header(self, name: &str, value: &str) -> Self {
        match self {
            Self::Http {
                status,
                mut headers,
                body,
            } => {
                headers.push((name.into(), value.into()));
                Self::Http {
                    status,
                    headers,
                    body,
                }
            }
            Self::Delay(delay, reply) => Self::Delay(delay, Box::new(reply.header(name, value))),
            other => other,
        }
    }
}

type Handler = dyn Fn(&Request) -> Reply + Send + Sync;

#[derive(Default)]
struct Shared {
    log: Vec<Request>,
    connections: Vec<JoinHandle<()>>,
}

pub(crate) struct MockHttp {
    pub url: String,
    shared: Arc<Mutex<Shared>>,
    accept: JoinHandle<()>,
}

impl MockHttp {
    pub async fn start(handler: impl Fn(&Request) -> Reply + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let shared = Arc::new(Mutex::new(Shared::default()));
        let handler: Arc<Handler> = Arc::new(handler);
        let accept = tokio::spawn(accept_loop(listener, handler, shared.clone()));
        Self {
            url,
            shared,
            accept,
        }
    }

    fn lock(&self) -> MutexGuard<'_, Shared> {
        lock(&self.shared)
    }

    pub fn requests(&self) -> Vec<Request> {
        self.lock().log.clone()
    }

    pub fn count(&self, method: &str, path_prefix: &str) -> usize {
        self.lock()
            .log
            .iter()
            .filter(|request| request.method == method && request.path().starts_with(path_prefix))
            .count()
    }

    pub fn body_bytes(&self, method: &str, path_prefix: &str) -> u64 {
        self.lock()
            .log
            .iter()
            .filter(|request| request.method == method && request.path().starts_with(path_prefix))
            .map(|request| request.body.len() as u64)
            .sum()
    }
}

impl Drop for MockHttp {
    fn drop(&mut self) {
        self.accept.abort();
        for connection in self.lock().connections.drain(..) {
            connection.abort();
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

async fn accept_loop(listener: TcpListener, handler: Arc<Handler>, shared: Arc<Mutex<Shared>>) {
    while let Ok((stream, _)) = listener.accept().await {
        let connection = tokio::spawn(serve(stream, handler.clone(), shared.clone()));
        let mut shared = lock(&shared);
        shared.connections.retain(|task| !task.is_finished());
        shared.connections.push(connection);
    }
}

async fn serve(mut stream: TcpStream, handler: Arc<Handler>, shared: Arc<Mutex<Shared>>) {
    let mut pending = Vec::new();
    while let Some(request) = read_request(&mut stream, &mut pending).await {
        lock(&shared).log.push(request.clone());
        let mut reply = handler(&request);
        loop {
            match reply {
                Reply::Delay(delay, next) => {
                    tokio::time::sleep(delay).await;
                    reply = *next;
                }
                Reply::Reset => return,
                Reply::Hang => std::future::pending::<()>().await,
                Reply::Http {
                    status,
                    headers,
                    body,
                } => {
                    if write_reply(&mut stream, status, &headers, &body)
                        .await
                        .is_err()
                    {
                        return;
                    }
                    break;
                }
            }
        }
    }
}

async fn read_request(stream: &mut TcpStream, pending: &mut Vec<u8>) -> Option<Request> {
    let mut buffer = [0u8; 16 * 1024];
    let end = loop {
        if let Some(end) = pending.windows(4).position(|window| window == b"\r\n\r\n") {
            break end;
        }
        match stream.read(&mut buffer).await {
            Ok(0) | Err(_) => return None,
            Ok(read) => pending.extend_from_slice(&buffer[..read]),
        }
    };
    let text = String::from_utf8_lossy(&pending[..end]).into_owned();
    pending.drain(..end + 4);
    let mut lines = text.split("\r\n");
    let mut start = lines.next()?.split(' ');
    let method = start.next()?.to_string();
    let target = start.next()?.to_string();
    let headers: Vec<(String, String)> = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_string()))
        .collect();
    let length = headers
        .iter()
        .find(|(name, _)| name == "content-length")
        .and_then(|(_, value)| value.parse::<usize>().ok())
        .unwrap_or(0);
    while pending.len() < length {
        match stream.read(&mut buffer).await {
            Ok(0) | Err(_) => return None,
            Ok(read) => pending.extend_from_slice(&buffer[..read]),
        }
    }
    let body = pending.drain(..length).collect();
    Some(Request {
        method,
        target,
        headers,
        body,
    })
}

async fn write_reply(
    stream: &mut TcpStream,
    status: u16,
    headers: &[(String, String)],
    body: &[u8],
) -> std::io::Result<()> {
    let mut head = format!(
        "HTTP/1.1 {status} Mock\r\nContent-Length: {}\r\n",
        body.len()
    );
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    let mut bytes = head.into_bytes();
    bytes.extend_from_slice(body);
    stream.write_all(&bytes).await?;
    stream.flush().await
}

pub(crate) fn rt() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

pub(crate) struct TempStore(tempfile::TempDir);

impl TempStore {
    pub fn signed_out() -> Self {
        Self::with_contents(json!({
            "general_settings": { "hasCompletedOnboarding": true },
        }))
    }

    pub fn signed_in(server_url: &str, api_key: &str, user_id: &str) -> Self {
        Self::with_contents(json!({
            "general_settings": {
                "serverUrl": server_url,
                "enableNotifications": false,
                "hasCompletedOnboarding": true,
            },
            "auth": {
                "secret": { "api_key": api_key },
                "user_id": user_id,
                "plan": { "upgraded": true, "manual": true },
                "organizations": [],
            },
        }))
    }

    fn with_contents(contents: Value) -> Self {
        let dir = tempfile::Builder::new()
            .prefix("loom-store-")
            .tempdir()
            .unwrap();
        let store = Self(dir);
        std::fs::write(store.file(), serde_json::to_vec(&contents).unwrap()).unwrap();
        crate::store::set_test_tauri_store_path(Some(store.file()));
        store
    }

    pub fn file(&self) -> PathBuf {
        self.0.path().join("store.json")
    }

    pub fn dir(&self) -> PathBuf {
        self.0.path().to_path_buf()
    }
}

impl Drop for TempStore {
    fn drop(&mut self) {
        crate::store::set_test_tauri_store_path(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client() -> reqwest::Client {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap()
    }

    #[test]
    fn request_helpers_split_target_query_headers_and_bodies() {
        let request = Request {
            method: "POST".into(),
            target: "/token?grant=a%20b&empty=&plus=1+2".into(),
            headers: vec![
                ("content-type".into(), "application/json".into()),
                ("authorization".into(), "Bearer abc".into()),
            ],
            body: br#"{"code":"c"}"#.to_vec(),
        };
        assert_eq!(request.path(), "/token");
        assert_eq!(request.query("grant").as_deref(), Some("a b"));
        assert_eq!(request.query("plus").as_deref(), Some("1 2"));
        assert_eq!(request.query("empty").as_deref(), Some(""));
        assert_eq!(request.query("missing"), None);
        assert_eq!(request.header("Content-Type"), Some("application/json"));
        assert_eq!(request.bearer(), Some("abc"));
        assert_eq!(request.json(), json!({ "code": "c" }));

        let form = Request {
            body: b"code=a%2Fb&redirect_uri=http%3A%2F%2F127.0.0.1%3A5&scope=x+y".to_vec(),
            ..request
        };
        let fields = form.form();
        assert_eq!(fields["code"], "a/b");
        assert_eq!(fields["redirect_uri"], "http://127.0.0.1:5");
        assert_eq!(fields["scope"], "x y");
        assert_eq!(form.json(), Value::Null);
    }

    #[test]
    fn replies_keep_status_headers_and_body() {
        let Reply::Http {
            status,
            headers,
            body,
        } = Reply::json(201, json!({ "id": "w1" })).header("Location", "/v/w1")
        else {
            panic!("json builds an HTTP reply");
        };
        assert_eq!(status, 201);
        assert!(headers.contains(&("Location".into(), "/v/w1".into())));
        assert!(headers.contains(&("Content-Type".into(), "application/json".into())));
        assert_eq!(body, br#"{"id":"w1"}"#);

        let Reply::Delay(delay, inner) =
            Reply::Delay(Duration::from_millis(1), Box::new(Reply::status(204))).header("X", "1")
        else {
            panic!("a delay stays a delay");
        };
        assert_eq!(delay, Duration::from_millis(1));
        assert!(
            matches!(*inner, Reply::Http { status: 204, ref headers, .. } if headers == &[("X".to_string(), "1".to_string())])
        );
        assert!(matches!(Reply::Reset.header("X", "1"), Reply::Reset));
    }

    #[test]
    fn serves_scripted_replies_over_keep_alive_and_logs_every_request() {
        rt().block_on(async {
            let mock = MockHttp::start(|request| match (request.method.as_str(), request.path()) {
                ("POST", "/echo") => Reply::Http {
                    status: 200,
                    headers: vec![("X-Seen".into(), request.body.len().to_string())],
                    body: request.body.clone(),
                },
                ("GET", "/text") => Reply::text(418, "teapot"),
                _ => Reply::status(404),
            })
            .await;
            assert!(mock.url.starts_with("http://127.0.0.1:"));
            let client = client();

            let body = vec![7u8; 300_000];
            let echoed = client
                .post(format!("{}/echo?x=1", mock.url))
                .body(body.clone())
                .send()
                .await
                .unwrap();
            assert_eq!(echoed.status(), 200);
            assert_eq!(echoed.headers()["x-seen"], "300000");
            assert_eq!(echoed.bytes().await.unwrap().as_ref(), body.as_slice());

            let text = client
                .get(format!("{}/text", mock.url))
                .send()
                .await
                .unwrap();
            assert_eq!(text.status(), 418);
            assert_eq!(text.text().await.unwrap(), "teapot");

            let missing = client
                .put(format!("{}/nope", mock.url))
                .body("abc")
                .send()
                .await
                .unwrap();
            assert_eq!(missing.status(), 404);

            let requests = mock.requests();
            assert_eq!(requests.len(), 3);
            assert_eq!(requests[0].target, "/echo?x=1");
            assert_eq!(mock.count("POST", "/echo"), 1);
            assert_eq!(mock.count("GET", "/"), 1);
            assert_eq!(mock.count("PUT", "/"), 1);
            assert_eq!(mock.body_bytes("POST", "/echo"), 300_000);
            assert_eq!(mock.body_bytes("PUT", "/nope"), 3);
            assert_eq!(mock.body_bytes("GET", "/"), 0);
        });
    }

    #[test]
    fn reset_drops_the_connection_without_an_answer() {
        rt().block_on(async {
            let mock = MockHttp::start(|_| Reply::Reset).await;
            let error = client()
                .put(format!("{}/upload/session/1", mock.url))
                .body(vec![1u8; 1024])
                .send()
                .await
                .unwrap_err();
            assert!(!error.is_timeout(), "{error:?}");
            assert!(mock.count("PUT", "/upload/session/1") >= 1);
        });
    }

    #[test]
    fn hang_never_answers_and_delay_answers_late() {
        rt().block_on(async {
            let mock = MockHttp::start(|request| match request.path() {
                "/hang" => Reply::Hang,
                _ => Reply::Delay(Duration::from_millis(150), Box::new(Reply::status(204))),
            })
            .await;
            let client = client();

            let error = client
                .get(format!("{}/hang", mock.url))
                .timeout(Duration::from_millis(200))
                .send()
                .await
                .unwrap_err();
            assert!(error.is_timeout(), "{error:?}");

            let started = std::time::Instant::now();
            let late = client
                .get(format!("{}/late", mock.url))
                .send()
                .await
                .unwrap();
            assert_eq!(late.status(), 204);
            assert!(started.elapsed() >= Duration::from_millis(150));
        });
    }

    #[test]
    fn dropping_the_mock_closes_its_port() {
        rt().block_on(async {
            let mock = MockHttp::start(|_| Reply::status(200)).await;
            let url = mock.url.clone();
            let client = client();
            assert_eq!(client.get(&url).send().await.unwrap().status(), 200);
            drop(mock);
            tokio::task::yield_now().await;
            assert!(
                client
                    .get(&url)
                    .timeout(Duration::from_secs(2))
                    .send()
                    .await
                    .is_err()
            );
        });
    }

    #[test]
    fn temp_store_signs_the_thread_in_and_resets_on_drop() {
        let store = TempStore::signed_in("http://127.0.0.1:9", "k-123", "user-1");
        assert!(store.dir().is_dir());
        assert_eq!(crate::store::tauri_store_path(), store.file());
        let snapshot = crate::store::auth_snapshot();
        assert_eq!(snapshot.server_url, "http://127.0.0.1:9");
        assert_eq!(snapshot.token.as_deref(), Some("k-123"));
        assert_eq!(
            crate::store::store_section("auth")["user_id"],
            json!("user-1")
        );
        let file = store.file();
        drop(store);
        assert_ne!(crate::store::tauri_store_path(), file);
        assert!(!file.exists());

        let signed_out = TempStore::signed_out();
        assert!(!crate::store::auth_snapshot().signed_in());
        drop(signed_out);
    }
}
