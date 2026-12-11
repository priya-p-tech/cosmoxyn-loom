use super::*;
use sha2::Digest as _;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::oneshot,
};

fn test_config() -> fetch::FetchConfig {
    fetch::FetchConfig {
        backoff: Duration::from_millis(5),
        max_backoff: Duration::from_millis(10),
        stall_timeout: Duration::from_secs(5),
        ..fetch::FetchConfig::default()
    }
}

fn pinned(url: String, body: &[u8]) -> fetch::Part {
    fetch::Part {
        sources: vec![url],
        size: body.len() as u64,
        sha256: sha2::Sha256::digest(body)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
    }
}

async fn request_path(stream: &mut tokio::net::TcpStream) -> Option<String> {
    let mut head = Vec::new();
    let mut byte = [0_u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if stream.read(&mut byte).await.ok()? != 1 {
            return None;
        }
        head.push(byte[0]);
    }
    let head = String::from_utf8_lossy(&head).to_string();
    head.split_whitespace().nth(1).map(str::to_string)
}

fn ok_response(body: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// Serves `/part0` at once and holds `/part1` until `finish` fires; a
/// dropped `finish` closes that connection unanswered.
async fn multipart_server() -> (
    [String; 2],
    oneshot::Receiver<()>,
    oneshot::Sender<()>,
    tokio::task::JoinHandle<Vec<String>>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (waiting_tx, waiting_rx) = oneshot::channel();
    let (finish_tx, finish_rx) = oneshot::channel();
    let server = tokio::spawn(async move {
        let mut paths = Vec::new();
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let Some(path) = request_path(&mut stream).await else {
                continue;
            };
            paths.push(path.clone());
            if path == "/part0" {
                stream
                    .write_all(ok_response("first").as_bytes())
                    .await
                    .unwrap();
                continue;
            }
            waiting_tx.send(()).unwrap();
            if finish_rx.await.is_ok() {
                stream
                    .write_all(ok_response("second").as_bytes())
                    .await
                    .unwrap();
            }
            return paths;
        }
    });
    (
        [
            format!("http://{address}/part0"),
            format!("http://{address}/part1"),
        ],
        waiting_rx,
        finish_tx,
        server,
    )
}

#[tokio::test]
async fn interrupted_whisper_download_is_not_an_installed_model() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("medium.bin");
    let config = test_config();
    let (urls, waiting, finish, server) = multipart_server().await;
    let parts = [
        pinned(urls[0].clone(), b"first"),
        pinned(urls[1].clone(), b"second"),
    ];
    let mut download = Box::pin(write_whisper_parts("medium", &parts, &path, &config));

    tokio::select! {
        result = &mut download => panic!("Download ended before the second part: {result:?}"),
        result = tokio::time::timeout(Duration::from_secs(5), waiting) => result.unwrap().unwrap(),
    }

    drop(download);
    drop(finish);
    server.await.unwrap();
    assert!(
        !path.exists(),
        "An interrupted download must not look installed"
    );
    assert!(
        std::fs::read(fetch::staging_path(&path))
            .unwrap()
            .starts_with(b"first")
    );

    let (urls, waiting, finish, server) = multipart_server().await;
    let parts = [
        pinned(urls[0].clone(), b"first"),
        pinned(urls[1].clone(), b"second"),
    ];
    let retry = write_whisper_parts("medium", &parts, &path, &config);
    let complete = async move {
        waiting.await.unwrap();
        finish.send(()).unwrap();
        server.await.unwrap()
    };
    let (result, requested) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(retry, complete)
    })
    .await
    .unwrap();
    result.unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"firstsecond");
    assert_eq!(requested, ["/part1"], "the finished part is kept");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[tokio::test]
async fn failed_whisper_download_does_not_replace_an_installed_model() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("medium.bin");
    std::fs::write(&path, b"installed").unwrap();
    let config = test_config();
    let (urls, waiting, finish, server) = multipart_server().await;
    let parts = [
        pinned(urls[0].clone(), b"first"),
        pinned(urls[1].clone(), b"second"),
    ];
    let download = write_whisper_parts("medium", &parts, &path, &config);
    let fail = async move {
        waiting.await.unwrap();
        drop(finish);
        server.await.unwrap();
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(download, fail)
    })
    .await
    .unwrap();
    assert!(result.is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"installed");
}

#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
#[tokio::test]
async fn parakeet_keeps_finished_files_when_a_later_one_fails() {
    let dir = tempfile::tempdir().unwrap();
    let staging = dir.path().join("parakeet-best.downloading");
    let config = test_config();
    let (urls, waiting, finish, server) = multipart_server().await;
    let files = [
        (
            "encoder-model.onnx",
            vec![pinned(urls[0].clone(), b"first")],
        ),
        ("vocab.txt", vec![pinned(urls[1].clone(), b"second")]),
    ];
    let download = write_parakeet_files("best", &files, &staging, &config);
    let fail = async move {
        waiting.await.unwrap();
        drop(finish);
        server.await.unwrap();
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(download, fail)
    })
    .await
    .unwrap();
    assert!(result.is_err());
    assert_eq!(
        std::fs::read(staging.join("encoder-model.onnx")).unwrap(),
        b"first"
    );

    let (urls, waiting, finish, server) = multipart_server().await;
    let files = [
        (
            "encoder-model.onnx",
            vec![pinned(urls[0].clone(), b"first")],
        ),
        ("vocab.txt", vec![pinned(urls[1].clone(), b"second")]),
    ];
    let retry = write_parakeet_files("best", &files, &staging, &config);
    let complete = async move {
        waiting.await.unwrap();
        finish.send(()).unwrap();
        server.await.unwrap()
    };
    let (result, requested) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(retry, complete)
    })
    .await
    .unwrap();
    result.unwrap();
    assert_eq!(requested, ["/part1"]);
    assert_eq!(std::fs::read(staging.join("vocab.txt")).unwrap(), b"second");
}

#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
#[tokio::test]
async fn a_stale_parakeet_file_in_staging_is_downloaded_again() {
    let dir = tempfile::tempdir().unwrap();
    let staging = dir.path().join("parakeet-best.downloading");
    std::fs::create_dir_all(&staging).unwrap();
    std::fs::write(staging.join("encoder-model.onnx"), b"stale").unwrap();
    let (urls, waiting, finish, server) = multipart_server().await;
    let files = [(
        "encoder-model.onnx",
        vec![pinned(urls[0].clone(), b"first")],
    )];
    drop((waiting, finish));

    write_parakeet_files("best", &files, &staging, &test_config())
        .await
        .unwrap();

    assert_eq!(
        std::fs::read(staging.join("encoder-model.onnx")).unwrap(),
        b"first"
    );
    server.abort();
}

/// Real network: `cargo test --bin cap-gpui live_model_download -- --ignored`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "downloads from the real mirror and GitHub"]
async fn live_model_download_through_the_manifest() {
    let dir = tempfile::tempdir().unwrap();
    for path in [
        "parakeet-tdt-v1/vocab.txt",
        "parakeet-tdt-v1/decoder_joint-model.int8.onnx",
    ] {
        let parts = manifest_parts(&[path]).unwrap();
        let dest = dir.path().join(path.replace('/', "_"));
        let started = std::time::Instant::now();
        fetch::download_file(
            &MODEL_HTTP,
            &parts,
            &dest,
            &fetch::FetchConfig::default(),
            &|_| {},
        )
        .await
        .unwrap();
        eprintln!("{path}: {:?}", started.elapsed());
        assert!(fetch::file_matches(&dest, &parts).await);
    }
}
