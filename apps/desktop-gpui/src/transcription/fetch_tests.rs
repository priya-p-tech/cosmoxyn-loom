use std::{
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::Duration,
};

use sha2::Digest as _;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
};

use super::fetch::{FetchConfig, Part, download_file, file_matches, new_client, staging_path};

#[derive(Clone)]
enum Mode {
    Ranged,
    IgnoresRange,
    Status(u16),
    Silent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Requested {
    start: u64,
    end_inclusive: Option<u64>,
}

type RequestLog = Mutex<Vec<(String, Option<Requested>)>>;

struct Server {
    base: String,
    requests: Arc<RequestLog>,
    max_in_flight: Arc<AtomicUsize>,
    task: JoinHandle<()>,
}

impl Server {
    fn url(&self, path: &str) -> String {
        format!("{}/{path}", self.base)
    }

    fn requests(&self) -> Vec<(String, Option<Requested>)> {
        self.requests.lock().unwrap().clone()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct Options {
    mode: Mode,
    drop_once_at: Option<u64>,
    hang_at: Option<u64>,
    chunk_delay: Duration,
}

impl Options {
    fn new(mode: Mode) -> Self {
        Self {
            mode,
            drop_once_at: None,
            hang_at: None,
            chunk_delay: Duration::ZERO,
        }
    }
}

/// Serves `files` by path over loopback HTTP/1.1, one request per
/// connection.
async fn serve(files: Vec<(&'static str, Arc<Vec<u8>>)>, options: Options) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let in_flight = Arc::new(AtomicUsize::new(0));
    let max_in_flight = Arc::new(AtomicUsize::new(0));
    let dropped = Arc::new(AtomicBool::new(false));
    let files = Arc::new(files);
    let options = Arc::new(options);
    let held = Arc::new(Mutex::new(Vec::<TcpStream>::new()));
    let task = {
        let requests = Arc::clone(&requests);
        let max_in_flight = Arc::clone(&max_in_flight);
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    return;
                };
                let requests = Arc::clone(&requests);
                let in_flight = Arc::clone(&in_flight);
                let max_in_flight = Arc::clone(&max_in_flight);
                let dropped = Arc::clone(&dropped);
                let files = Arc::clone(&files);
                let options = Arc::clone(&options);
                let held = Arc::clone(&held);
                tokio::spawn(async move {
                    let now = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                    max_in_flight.fetch_max(now, Ordering::SeqCst);
                    respond(stream, &files, &options, &requests, &dropped, &held).await;
                    in_flight.fetch_sub(1, Ordering::SeqCst);
                });
            }
        })
    };
    Server {
        base,
        requests,
        max_in_flight,
        task,
    }
}

async fn respond(
    mut stream: TcpStream,
    files: &[(&'static str, Arc<Vec<u8>>)],
    options: &Options,
    requests: &RequestLog,
    dropped: &AtomicBool,
    held: &Mutex<Vec<TcpStream>>,
) {
    let mut head = Vec::new();
    let mut byte = [0_u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        match stream.read(&mut byte).await {
            Ok(1) => head.push(byte[0]),
            _ => return,
        }
    }
    let head = String::from_utf8_lossy(&head).to_string();
    let path = head
        .split_whitespace()
        .nth(1)
        .unwrap_or("/")
        .trim_start_matches('/')
        .to_string();
    let range = head.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        if !name.eq_ignore_ascii_case("range") {
            return None;
        }
        let spec = value.trim().strip_prefix("bytes=")?;
        let (start, end) = spec.split_once('-')?;
        Some(Requested {
            start: start.parse().ok()?,
            end_inclusive: end.parse().ok(),
        })
    });
    requests.lock().unwrap().push((path.clone(), range));

    let body = match &options.mode {
        Mode::Silent => {
            held.lock().unwrap().push(stream);
            return;
        }
        Mode::Status(code) => {
            let _ = stream
                .write_all(
                    format!(
                        "HTTP/1.1 {code} Nope\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    )
                    .as_bytes(),
                )
                .await;
            return;
        }
        Mode::Ranged | Mode::IgnoresRange => match files.iter().find(|(name, _)| *name == path) {
            Some((_, body)) => Arc::clone(body),
            None => {
                let _ = stream
                    .write_all(
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .await;
                return;
            }
        },
    };
    let total = body.len() as u64;
    let (status, start, end) = match (&options.mode, range) {
        (Mode::Ranged, Some(range)) => {
            let end = range
                .end_inclusive
                .map_or(total, |end| (end + 1).min(total));
            (206, range.start, end)
        }
        _ => (200, 0, total),
    };
    let mut header = format!(
        "HTTP/1.1 {status} OK\r\nContent-Length: {}\r\nConnection: close\r\n",
        end - start
    );
    if status == 206 {
        header.push_str(&format!(
            "Content-Range: bytes {start}-{}/{total}\r\n",
            end - 1
        ));
    }
    header.push_str("\r\n");
    if stream.write_all(header.as_bytes()).await.is_err() {
        return;
    }
    let cut = options
        .drop_once_at
        .filter(|at| (start..end).contains(at) && !dropped.swap(true, Ordering::SeqCst));
    let hang = options.hang_at.filter(|at| (start..end).contains(at));
    let stop = cut.or(hang).unwrap_or(end);
    let mut at = start;
    while at < stop {
        let next = (at + 1024).min(stop);
        if stream
            .write_all(&body[at as usize..next as usize])
            .await
            .is_err()
        {
            return;
        }
        at = next;
        if !options.chunk_delay.is_zero() {
            tokio::time::sleep(options.chunk_delay).await;
        }
    }
    let _ = stream.flush().await;
    if hang.is_some() {
        held.lock().unwrap().push(stream);
    }
}

fn pattern(len: usize, seed: u8) -> Arc<Vec<u8>> {
    Arc::new(
        (0..len)
            .map(|i| ((i * 31 + 7) % 251) as u8 ^ seed)
            .collect(),
    )
}

fn sha256_hex(bytes: &[u8]) -> String {
    sha2::Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn part(sources: Vec<String>, body: &[u8]) -> Part {
    Part {
        sources,
        size: body.len() as u64,
        sha256: sha256_hex(body),
    }
}

fn config() -> FetchConfig {
    FetchConfig {
        connections: 8,
        min_segment: 4 * 1024,
        stall_timeout: Duration::from_millis(400),
        attempts_per_source: 3,
        rounds: 2,
        backoff: Duration::from_millis(5),
        max_backoff: Duration::from_millis(20),
    }
}

fn entries(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    names.sort();
    names
}

async fn fetch(parts: &[Part], dest: &Path, config: &FetchConfig) -> Result<(), String> {
    tokio::time::timeout(
        Duration::from_secs(20),
        download_file(&new_client(), parts, dest, config, &|_| {}),
    )
    .await
    .expect("download finished in time")
}

#[tokio::test]
async fn parallel_ranges_assemble_the_exact_bytes() {
    let body = pattern(256 * 1024, 0);
    let mut options = Options::new(Mode::Ranged);
    options.chunk_delay = Duration::from_millis(1);
    let server = serve(vec![("model.bin", Arc::clone(&body))], options).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("model.bin");
    let reported = Arc::new(AtomicU64::new(0));
    let progress = {
        let reported = Arc::clone(&reported);
        move |done: u64| {
            reported.fetch_max(done, Ordering::SeqCst);
        }
    };

    tokio::time::timeout(
        Duration::from_secs(20),
        download_file(
            &new_client(),
            &[part(vec![server.url("model.bin")], &body)],
            &dest,
            &config(),
            &progress,
        ),
    )
    .await
    .unwrap()
    .unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    assert_eq!(entries(dir.path()), ["model.bin"]);
    assert_eq!(reported.load(Ordering::SeqCst), body.len() as u64);
    let requests = server.requests();
    assert!(
        requests.len() >= 8,
        "expected at least 8 range requests, got {requests:?}"
    );
    assert!(requests.iter().all(|(_, range)| range.is_some()));
    assert!(
        server.max_in_flight.load(Ordering::SeqCst) >= 4,
        "ranges should download side by side"
    );
}

#[tokio::test]
async fn several_parts_are_joined_in_order() {
    let first = pattern(40 * 1024, 1);
    let second = pattern(30 * 1024 + 17, 2);
    let server = serve(
        vec![
            ("m.bin.part0", Arc::clone(&first)),
            ("m.bin.part1", Arc::clone(&second)),
        ],
        Options::new(Mode::Ranged),
    )
    .await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");
    let parts = [
        part(vec![server.url("m.bin.part0")], &first),
        part(vec![server.url("m.bin.part1")], &second),
    ];

    fetch(&parts, &dest, &config()).await.unwrap();

    let mut joined = first.to_vec();
    joined.extend_from_slice(&second);
    assert_eq!(std::fs::read(&dest).unwrap(), joined);
    assert!(file_matches(&dest, &parts).await);
}

#[tokio::test]
async fn a_dropped_connection_resumes_at_the_missing_byte() {
    let body = pattern(64 * 1024, 3);
    let cut = 20_000;
    let mut options = Options::new(Mode::Ranged);
    options.drop_once_at = Some(cut);
    let server = serve(vec![("m.bin", Arc::clone(&body))], options).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");
    let config = FetchConfig {
        connections: 1,
        ..config()
    };

    fetch(&[part(vec![server.url("m.bin")], &body)], &dest, &config)
        .await
        .unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    let last = body.len() as u64 - 1;
    let ranges: Vec<_> = server.requests().into_iter().map(|(_, r)| r).collect();
    assert_eq!(
        ranges,
        [
            Some(Requested {
                start: 0,
                end_inclusive: Some(last)
            }),
            Some(Requested {
                start: cut,
                end_inclusive: Some(last)
            }),
        ]
    );
}

#[tokio::test]
async fn a_failed_download_keeps_its_bytes_for_the_next_try() {
    let body = pattern(64 * 1024, 4);
    let cut = 30_000;
    let mut options = Options::new(Mode::Ranged);
    options.drop_once_at = Some(cut);
    let flaky = serve(vec![("m.bin", Arc::clone(&body))], options).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");
    let config = FetchConfig {
        connections: 1,
        attempts_per_source: 1,
        rounds: 1,
        ..config()
    };

    let failed = fetch(&[part(vec![flaky.url("m.bin")], &body)], &dest, &config).await;
    assert!(failed.is_err());
    assert!(!dest.exists(), "a partial download must not look installed");

    let good = serve(
        vec![("m.bin", Arc::clone(&body))],
        Options::new(Mode::Ranged),
    )
    .await;
    fetch(&[part(vec![good.url("m.bin")], &body)], &dest, &config)
        .await
        .unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    let starts: Vec<u64> = good
        .requests()
        .into_iter()
        .map(|(_, range)| range.unwrap().start)
        .collect();
    assert_eq!(starts, [cut], "only the missing bytes are fetched again");
    assert_eq!(entries(dir.path()), ["m.bin"]);
}

#[tokio::test]
async fn a_missing_mirror_file_falls_back_to_github() {
    let body = pattern(50 * 1024, 5);
    let mirror = serve(vec![], Options::new(Mode::Status(404))).await;
    let github = serve(
        vec![("m.bin", Arc::clone(&body))],
        Options::new(Mode::Ranged),
    )
    .await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");

    fetch(
        &[part(vec![mirror.url("m.bin"), github.url("m.bin")], &body)],
        &dest,
        &config(),
    )
    .await
    .unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    assert_eq!(mirror.requests().len(), 1, "a 404 is not retried");
    assert!(!github.requests().is_empty());
}

#[tokio::test]
async fn refused_and_forbidden_sources_are_skipped() {
    let body = pattern(10 * 1024, 6);
    let closed = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}/m.bin", listener.local_addr().unwrap())
    };
    let forbidden = serve(vec![], Options::new(Mode::Status(403))).await;
    let unauthorized = serve(vec![], Options::new(Mode::Status(401))).await;
    let good = serve(
        vec![("m.bin", Arc::clone(&body))],
        Options::new(Mode::Ranged),
    )
    .await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");

    fetch(
        &[part(
            vec![
                closed,
                forbidden.url("m.bin"),
                unauthorized.url("m.bin"),
                good.url("m.bin"),
            ],
            &body,
        )],
        &dest,
        &config(),
    )
    .await
    .unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    assert_eq!(forbidden.requests().len(), 1);
    assert_eq!(unauthorized.requests().len(), 1);
}

#[tokio::test]
async fn a_hash_mismatch_moves_to_the_next_source() {
    let body = pattern(48 * 1024, 7);
    let mut corrupt = body.to_vec();
    corrupt[12_345] ^= 0xff;
    let mirror = serve(
        vec![("m.bin", Arc::new(corrupt))],
        Options::new(Mode::Ranged),
    )
    .await;
    let github = serve(
        vec![("m.bin", Arc::clone(&body))],
        Options::new(Mode::Ranged),
    )
    .await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");

    fetch(
        &[part(vec![mirror.url("m.bin"), github.url("m.bin")], &body)],
        &dest,
        &config(),
    )
    .await
    .unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    assert_eq!(entries(dir.path()), ["m.bin"]);
}

#[tokio::test]
async fn only_corrupt_sources_install_nothing() {
    let body = pattern(16 * 1024, 8);
    let mut corrupt = body.to_vec();
    corrupt[0] ^= 1;
    let mirror = serve(
        vec![("m.bin", Arc::new(corrupt))],
        Options::new(Mode::Ranged),
    )
    .await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");

    let result = fetch(&[part(vec![mirror.url("m.bin")], &body)], &dest, &config()).await;

    let error = result.unwrap_err();
    assert!(error.contains("SHA-256"), "{error}");
    assert!(entries(dir.path()).is_empty(), "the bad copy is deleted");
}

#[tokio::test]
async fn a_wrong_size_is_refused_without_downloading_it() {
    let body = pattern(16 * 1024, 9);
    let longer = pattern(16 * 1024 + 1, 9);
    let mirror = serve(vec![("m.bin", longer)], Options::new(Mode::Ranged)).await;
    let github = serve(
        vec![("m.bin", Arc::clone(&body))],
        Options::new(Mode::Ranged),
    )
    .await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");

    fetch(
        &[part(vec![mirror.url("m.bin"), github.url("m.bin")], &body)],
        &dest,
        &config(),
    )
    .await
    .unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    assert_eq!(mirror.requests().len(), 1);
}

#[tokio::test]
async fn a_server_without_ranges_is_read_as_one_stream() {
    let body = pattern(100 * 1024, 10);
    let server = serve(
        vec![("m.bin", Arc::clone(&body))],
        Options::new(Mode::IgnoresRange),
    )
    .await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");

    fetch(&[part(vec![server.url("m.bin")], &body)], &dest, &config())
        .await
        .unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    assert_eq!(
        server.requests().len(),
        1,
        "the first response is the stream"
    );
}

#[tokio::test]
async fn a_stalled_source_times_out_and_the_next_one_is_used() {
    let body = pattern(20 * 1024, 11);
    let silent = serve(vec![], Options::new(Mode::Silent)).await;
    let github = serve(
        vec![("m.bin", Arc::clone(&body))],
        Options::new(Mode::Ranged),
    )
    .await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");
    let started = std::time::Instant::now();

    fetch(
        &[part(vec![silent.url("m.bin"), github.url("m.bin")], &body)],
        &dest,
        &config(),
    )
    .await
    .unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    assert_eq!(silent.requests().len(), 1, "a stall moves on at once");
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[tokio::test]
async fn a_stall_mid_file_keeps_the_bytes_and_the_next_source_finishes() {
    let body = pattern(64 * 1024, 14);
    let hang = 25_000;
    let mut options = Options::new(Mode::Ranged);
    options.hang_at = Some(hang);
    let mirror = serve(vec![("m.bin", Arc::clone(&body))], options).await;
    let github = serve(
        vec![("m.bin", Arc::clone(&body))],
        Options::new(Mode::Ranged),
    )
    .await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");
    let config = FetchConfig {
        connections: 1,
        ..config()
    };

    fetch(
        &[part(vec![mirror.url("m.bin"), github.url("m.bin")], &body)],
        &dest,
        &config,
    )
    .await
    .unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    let starts: Vec<u64> = github
        .requests()
        .into_iter()
        .map(|(_, range)| range.unwrap().start)
        .collect();
    assert_eq!(starts, [hang]);
}

#[tokio::test]
async fn a_bad_copy_from_two_sources_is_fetched_again_from_one() {
    let body = pattern(64 * 1024, 15);
    let mut corrupt = body.to_vec();
    corrupt[100] ^= 0xff;
    let mut options = Options::new(Mode::Ranged);
    options.hang_at = Some(25_000);
    let mirror = serve(vec![("m.bin", Arc::new(corrupt))], options).await;
    let github = serve(
        vec![("m.bin", Arc::clone(&body))],
        Options::new(Mode::Ranged),
    )
    .await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");
    let config = FetchConfig {
        connections: 1,
        ..config()
    };

    fetch(
        &[part(vec![mirror.url("m.bin"), github.url("m.bin")], &body)],
        &dest,
        &config,
    )
    .await
    .unwrap();

    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    let starts: Vec<u64> = github
        .requests()
        .into_iter()
        .map(|(_, range)| range.unwrap().start)
        .collect();
    assert_eq!(starts.last(), Some(&0), "{starts:?}");
}

#[tokio::test]
async fn a_failed_download_does_not_replace_an_installed_file() {
    let body = pattern(8 * 1024, 12);
    let broken = serve(vec![], Options::new(Mode::Status(500))).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("medium.bin");
    std::fs::write(&dest, b"installed").unwrap();

    let result = fetch(&[part(vec![broken.url("m.bin")], &body)], &dest, &config()).await;

    assert!(result.is_err());
    assert_eq!(std::fs::read(&dest).unwrap(), b"installed");
}

#[tokio::test]
async fn an_abandoned_download_is_not_installed_and_resumes_later() {
    let body = pattern(64 * 1024, 13);
    let mut options = Options::new(Mode::Ranged);
    options.chunk_delay = Duration::from_millis(2);
    let slow = serve(vec![("m.bin", Arc::clone(&body))], options).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("m.bin");
    let parts = [part(vec![slow.url("m.bin")], &body)];
    let config = FetchConfig {
        connections: 1,
        ..config()
    };
    let client = new_client();
    let halfway = Arc::new(AtomicBool::new(false));
    let progress = {
        let halfway = Arc::clone(&halfway);
        move |done: u64| {
            if done >= 32 * 1024 {
                halfway.store(true, Ordering::SeqCst);
            }
        }
    };

    let download = download_file(&client, &parts, &dest, &config, &progress);
    tokio::select! {
        result = download => panic!("finished before it was abandoned: {result:?}"),
        () = async {
            while !halfway.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        } => {}
    }

    assert!(!dest.exists());
    assert!(staging_path(&dest).exists());

    let good = serve(
        vec![("m.bin", Arc::clone(&body))],
        Options::new(Mode::Ranged),
    )
    .await;
    fetch(&[part(vec![good.url("m.bin")], &body)], &dest, &config)
        .await
        .unwrap();
    assert_eq!(std::fs::read(&dest).unwrap(), *body);
    let first = good.requests()[0].1.unwrap().start;
    assert!(first > 0, "the bytes already on disk are kept");
    assert_eq!(entries(dir.path()), ["m.bin"]);
}

#[test]
fn defaults_match_the_slow_network_budget() {
    let config = FetchConfig::default();
    assert_eq!(config.connections, 8);
    assert_eq!(config.stall_timeout, Duration::from_secs(60));
}
