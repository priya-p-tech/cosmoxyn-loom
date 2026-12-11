//! Model file downloads that survive slow and flaky networks (D142).
//!
//! Each part is fetched over several HTTP/1.1 connections with `Range`
//! requests when the server allows them, written in place into
//! `<dest>.downloading`, checked against its pinned size and SHA-256, and the
//! whole file is renamed into place only once every part checks out. The
//! byte ranges still missing are kept in `<dest>.downloading.resume`, so an
//! error, a stall or a closed app re-requests only what is missing. Sources
//! are tried in order; a 404, 401/403, wrong size, connection error, stall or
//! hash mismatch moves on to the next one.

use std::{
    collections::HashSet,
    fmt,
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use futures_util::{StreamExt, future::try_join_all};
use reqwest::{StatusCode, header};
use serde::{Deserialize, Serialize};
use sha2::Digest as _;

/// One file to fetch: its pinned size and SHA-256, and the URLs that serve
/// it, tried in order. A logical model file made of several parts is a list
/// of these, joined in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Part {
    pub sources: Vec<String>,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone)]
pub(crate) struct FetchConfig {
    pub connections: usize,
    /// Ranges are never split below this many bytes.
    pub min_segment: u64,
    /// How long a request may go without a byte before its source is
    /// abandoned.
    pub stall_timeout: Duration,
    /// Failed requests in a row, without a byte between them, before a
    /// source is abandoned for this round.
    pub attempts_per_source: u32,
    /// Passes over the source list before the download gives up.
    pub rounds: u32,
    pub backoff: Duration,
    pub max_backoff: Duration,
}

impl Default for FetchConfig {
    fn default() -> Self {
        Self {
            connections: 8,
            min_segment: 1024 * 1024,
            stall_timeout: Duration::from_secs(60),
            attempts_per_source: 5,
            rounds: 3,
            backoff: Duration::from_secs(1),
            max_backoff: Duration::from_secs(30),
        }
    }
}

const CONNECT_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_SAVE_INTERVAL: u64 = 8 * 1024 * 1024;
const HASH_BUFFER: usize = 1024 * 1024;

/// HTTP/1.1 only: release CDNs throttle each connection, and HTTP/2 would
/// multiplex every range over one.
pub(crate) fn new_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .tcp_keepalive(Duration::from_secs(30))
        .http1_only()
        .build()
        .unwrap_or_else(|error| {
            tracing::warn!("model download client fell back to defaults: {error}");
            reqwest::Client::new()
        })
}

pub(crate) fn staging_path(dest: &Path) -> PathBuf {
    with_suffix(dest, ".downloading")
}

fn resume_path(dest: &Path) -> PathBuf {
    with_suffix(dest, ".downloading.resume")
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// The file at `path` is exactly `parts` joined: right size, every part's
/// SHA-256 right.
pub(crate) async fn file_matches(path: &Path, parts: &[Part]) -> bool {
    let total: u64 = parts.iter().map(|part| part.size).sum();
    if std::fs::metadata(path).map(|m| m.len()).ok() != Some(total) {
        return false;
    }
    let mut offset = 0;
    for part in parts {
        match region_sha256(path.to_path_buf(), offset, part.size).await {
            Ok(hex) if hex == part.sha256 => {}
            _ => return false,
        }
        offset += part.size;
    }
    true
}

pub(crate) async fn download_file(
    client: &reqwest::Client,
    parts: &[Part],
    dest: &Path,
    config: &FetchConfig,
    progress: &(dyn Fn(u64) + Send + Sync),
) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create {}: {e}", parent.display()))?;
    }
    let staging = staging_path(dest);
    let resume = resume_path(dest);
    let total: u64 = parts.iter().map(|part| part.size).sum();
    let states = prepare_staging(&staging, &resume, parts, total)?;
    let file = OpenOptions::new()
        .write(true)
        .open(&staging)
        .map_err(|e| format!("Failed to open {}: {e}", staging.display()))?;
    let done = states.iter().map(PartState::done).sum();
    let shared = Mutex::new(Shared {
        file,
        states,
        segments: Vec::new(),
        active: 0,
        base: 0,
        done,
        unsaved: 0,
        save_every: (total / 64).clamp(1, MAX_SAVE_INTERVAL),
        resume: resume.clone(),
        min_segment: config.min_segment.max(1),
        splitting: false,
    });
    let ctx = Ctx {
        client,
        config,
        progress,
        shared: &shared,
    };
    progress(done);

    let mut base = 0;
    let mut result = Ok(());
    for (index, part) in parts.iter().enumerate() {
        if !ctx.lock().states[index].verified {
            result = fetch_part(&ctx, index, part, base, &staging).await;
            if result.is_err() {
                break;
            }
        }
        base += part.size;
    }

    let Shared { file, done, .. } = shared.into_inner().unwrap_or_else(PoisonError::into_inner);
    if let Err(error) = result {
        drop(file);
        if done == 0 {
            let _ = std::fs::remove_file(&staging);
            let _ = std::fs::remove_file(&resume);
        }
        return Err(error);
    }
    file.sync_all()
        .map_err(|e| format!("Failed to flush {}: {e}", staging.display()))?;
    drop(file);
    std::fs::rename(&staging, dest)
        .map_err(|e| format!("Failed to install {}: {e}", dest.display()))?;
    let _ = std::fs::remove_file(&resume);
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct PartState {
    size: u64,
    sha256: String,
    verified: bool,
    missing: Vec<(u64, u64)>,
}

impl PartState {
    fn fresh(part: &Part) -> Self {
        Self {
            size: part.size,
            sha256: part.sha256.clone(),
            verified: false,
            missing: whole(part.size),
        }
    }

    fn done(&self) -> u64 {
        self.size - missing_len(&self.missing)
    }
}

#[derive(Serialize, Deserialize)]
struct ResumeFile {
    parts: Vec<PartState>,
}

fn whole(size: u64) -> Vec<(u64, u64)> {
    if size == 0 {
        Vec::new()
    } else {
        vec![(0, size)]
    }
}

fn missing_len(missing: &[(u64, u64)]) -> u64 {
    missing.iter().map(|(start, end)| end - start).sum()
}

/// The resume record, when it describes these parts and the staging file is
/// still whole; otherwise a fresh, preallocated staging file.
fn prepare_staging(
    staging: &Path,
    resume: &Path,
    parts: &[Part],
    total: u64,
) -> Result<Vec<PartState>, String> {
    let resumed = std::fs::read(resume)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<ResumeFile>(&bytes).ok())
        .filter(|record| {
            record.parts.len() == parts.len()
                && record.parts.iter().zip(parts).all(|(state, part)| {
                    state.size == part.size
                        && state.sha256 == part.sha256
                        && state.missing.iter().all(|(s, e)| s < e && *e <= part.size)
                })
        })
        .filter(|_| std::fs::metadata(staging).is_ok_and(|m| m.len() == total));
    if let Some(record) = resumed {
        return Ok(record.parts);
    }
    let file = File::create(staging)
        .map_err(|e| format!("Failed to create {}: {e}", staging.display()))?;
    file.set_len(total)
        .map_err(|e| format!("Failed to allocate {}: {e}", staging.display()))?;
    let states: Vec<PartState> = parts.iter().map(PartState::fresh).collect();
    write_resume(resume, &states);
    Ok(states)
}

fn write_resume(path: &Path, states: &[PartState]) {
    let record = ResumeFile {
        parts: states.to_vec(),
    };
    if let Ok(bytes) = serde_json::to_vec(&record)
        && let Err(error) = std::fs::write(path, bytes)
    {
        tracing::debug!("could not save download progress: {error}");
    }
}

#[derive(Debug, Clone, Copy)]
struct Segment {
    next: u64,
    end: u64,
    owned: bool,
}

impl Segment {
    fn remaining(&self) -> u64 {
        self.end.saturating_sub(self.next)
    }
}

struct Shared {
    file: File,
    states: Vec<PartState>,
    /// The active part's ranges while a source is being read, part-relative.
    segments: Vec<Segment>,
    active: usize,
    base: u64,
    done: u64,
    unsaved: u64,
    save_every: u64,
    resume: PathBuf,
    min_segment: u64,
    splitting: bool,
}

impl Shared {
    fn collect_segments(&mut self) {
        if self.segments.is_empty() {
            return;
        }
        let mut missing: Vec<(u64, u64)> = self
            .segments
            .drain(..)
            .filter(|segment| segment.remaining() > 0)
            .map(|segment| (segment.next, segment.end))
            .collect();
        missing.sort_unstable();
        self.states[self.active].missing = missing;
    }

    fn save(&mut self) {
        let mut states = self.states.clone();
        if !self.segments.is_empty() {
            let mut missing: Vec<(u64, u64)> = self
                .segments
                .iter()
                .filter(|segment| segment.remaining() > 0)
                .map(|segment| (segment.next, segment.end))
                .collect();
            missing.sort_unstable();
            states[self.active].missing = missing;
        }
        write_resume(&self.resume, &states);
        self.unsaved = 0;
    }

    fn set_missing(&mut self, index: usize, missing: Vec<(u64, u64)>) {
        let state = &mut self.states[index];
        self.done = self.done - state.done() + state.size - missing_len(&missing);
        state.missing = missing;
    }

    /// Hands a worker an unclaimed range, or half of the largest claimed one.
    fn claim(&mut self) -> Option<usize> {
        if let Some(index) = self
            .segments
            .iter()
            .position(|segment| !segment.owned && segment.remaining() > 0)
        {
            self.segments[index].owned = true;
            return Some(index);
        }
        if !self.splitting {
            return None;
        }
        let (index, remaining) = self
            .segments
            .iter()
            .enumerate()
            .map(|(index, segment)| (index, segment.remaining()))
            .max_by_key(|(_, remaining)| *remaining)?;
        if remaining < 2 * self.min_segment {
            return None;
        }
        let segment = self.segments[index];
        let mid = segment.next + remaining / 2;
        self.segments[index].end = mid;
        self.segments.push(Segment {
            next: mid,
            end: segment.end,
            owned: true,
        });
        Some(self.segments.len() - 1)
    }

    /// Writes what fits of `chunk` at the segment's next byte; `false` once
    /// the segment is complete.
    fn write(&mut self, segment: usize, chunk: &[u8]) -> Result<bool, String> {
        let Segment { next, end, .. } = self.segments[segment];
        if next >= end {
            return Ok(false);
        }
        let take = (chunk.len() as u64).min(end - next);
        self.file
            .seek(SeekFrom::Start(self.base + next))
            .and_then(|_| self.file.write_all(&chunk[..take as usize]))
            .map_err(|e| format!("Failed to write the download: {e}"))?;
        self.segments[segment].next += take;
        self.done += take;
        self.unsaved += take;
        if self.unsaved >= self.save_every {
            self.save();
        }
        Ok(self.segments[segment].remaining() > 0)
    }
}

struct Ctx<'a> {
    client: &'a reqwest::Client,
    config: &'a FetchConfig,
    progress: &'a (dyn Fn(u64) + Send + Sync),
    shared: &'a Mutex<Shared>,
}

impl Ctx<'_> {
    fn lock(&self) -> MutexGuard<'_, Shared> {
        self.shared.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn backoff(&self, failures: u32) -> Duration {
        let exponent = failures.saturating_sub(1).min(16);
        self.config
            .backoff
            .saturating_mul(1 << exponent)
            .min(self.config.max_backoff)
    }
}

#[derive(Debug)]
enum SourceError {
    /// The source does not have this file; it is not asked again.
    Permanent(String),
    Stalled,
    Failed(String),
}

impl fmt::Display for SourceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Permanent(message) | Self::Failed(message) => f.write_str(message),
            Self::Stalled => f.write_str("no data arrived in time"),
        }
    }
}

async fn fetch_part(
    ctx: &Ctx<'_>,
    index: usize,
    part: &Part,
    base: u64,
    staging: &Path,
) -> Result<(), String> {
    {
        let mut shared = ctx.lock();
        shared.active = index;
        shared.base = base;
    }
    let name = part
        .sources
        .first()
        .and_then(|url| url.rsplit('/').next())
        .unwrap_or("model file")
        .to_string();
    let mut errors: Vec<String> = Vec::new();
    let mut excluded: HashSet<usize> = HashSet::new();
    let mut contributors: HashSet<usize> = HashSet::new();
    let mut mix_sources = true;
    let mut round = 0;
    let mut cursor = 0;

    loop {
        if ctx.lock().states[index].missing.is_empty() {
            let hex = region_sha256(staging.to_path_buf(), base, part.size).await?;
            let mut shared = ctx.lock();
            if hex == part.sha256 {
                let from: Vec<&str> = contributors
                    .iter()
                    .map(|source| part.sources[*source].as_str())
                    .collect();
                tracing::info!("downloaded {name} from {}", from.join(" + "));
                shared.states[index].verified = true;
                shared.save();
                return Ok(());
            }
            let from: Vec<&str> = contributors
                .iter()
                .map(|source| part.sources[*source].as_str())
                .collect();
            errors.push(format!(
                "SHA-256 mismatch for {name} from {}",
                if from.is_empty() {
                    "an earlier download".to_string()
                } else {
                    from.join(" + ")
                }
            ));
            if contributors.len() > 1 {
                mix_sources = false;
            } else {
                excluded.extend(contributors.drain());
            }
            contributors.clear();
            shared.set_missing(index, whole(part.size));
            shared.save();
            let done = shared.done;
            drop(shared);
            (ctx.progress)(done);
            continue;
        }

        let Some(source) = (cursor..part.sources.len()).find(|i| !excluded.contains(i)) else {
            round += 1;
            if round >= ctx.config.rounds || excluded.len() >= part.sources.len() {
                return Err(format!(
                    "Failed to download {name}: {}",
                    if errors.is_empty() {
                        "no source to download from".to_string()
                    } else {
                        errors.join("; ")
                    }
                ));
            }
            tokio::time::sleep(ctx.backoff(round)).await;
            cursor = 0;
            continue;
        };
        cursor = source + 1;

        if !mix_sources && !contributors.is_empty() && !contributors.contains(&source) {
            let mut shared = ctx.lock();
            shared.set_missing(index, whole(part.size));
            contributors.clear();
        }

        let url = &part.sources[source];
        let before = ctx.lock().done;
        let outcome = fetch_from_source(ctx, index, part, url).await;
        {
            let mut shared = ctx.lock();
            shared.collect_segments();
            shared.save();
            if shared.done != before {
                contributors.insert(source);
            }
        }
        match outcome {
            Ok(()) => {}
            Err(SourceError::Permanent(message)) => {
                tracing::info!("model source skipped: {url}: {message}");
                errors.push(format!("{url}: {message}"));
                excluded.insert(source);
            }
            Err(error) => {
                tracing::info!("model source failed: {url}: {error}");
                errors.push(format!("{url}: {error}"));
            }
        }
    }
}

enum Body {
    Ranged(reqwest::Response),
    Whole(reqwest::Response),
}

async fn fetch_from_source(
    ctx: &Ctx<'_>,
    index: usize,
    part: &Part,
    url: &str,
) -> Result<(), SourceError> {
    let mut failures = 0;
    loop {
        let missing = ctx.lock().states[index].missing.clone();
        let Some(&first) = missing.first() else {
            return Ok(());
        };
        let response = match request(ctx, url, Some(first)).await {
            Ok(response) => response,
            Err(Attempt::Retry(message)) => {
                failures += 1;
                if failures >= ctx.config.attempts_per_source {
                    return Err(SourceError::Failed(message));
                }
                tokio::time::sleep(ctx.backoff(failures)).await;
                continue;
            }
            Err(Attempt::Give(error)) => return Err(error),
        };
        let body = classify(response, first.0, part.size)?;

        let (segments, first_response) = {
            let mut shared = ctx.lock();
            let (segments, response) = match body {
                Body::Ranged(response) => {
                    shared.splitting = true;
                    (
                        plan_segments(&missing, ctx.config.connections, shared.min_segment),
                        response,
                    )
                }
                Body::Whole(response) => {
                    shared.splitting = false;
                    shared.set_missing(index, whole(part.size));
                    (
                        vec![Segment {
                            next: 0,
                            end: part.size,
                            owned: false,
                        }],
                        response,
                    )
                }
            };
            shared.segments = segments;
            let count = shared.segments.len().min(ctx.config.connections.max(1));
            for segment in shared.segments.iter_mut().take(count) {
                segment.owned = true;
            }
            (count, response)
        };

        let mut first_response = Some(first_response);
        let workers = (0..segments).map(|segment| {
            let response = if segment == 0 {
                first_response.take()
            } else {
                None
            };
            worker(ctx, url, part.size, segment, response)
        });
        return try_join_all(workers).await.map(|_| ());
    }
}

/// Splits the missing ranges into up to `connections` pieces, none under
/// `min_segment`.
fn plan_segments(missing: &[(u64, u64)], connections: usize, min_segment: u64) -> Vec<Segment> {
    let mut segments: Vec<Segment> = missing
        .iter()
        .map(|&(next, end)| Segment {
            next,
            end,
            owned: false,
        })
        .collect();
    while segments.len() < connections {
        let Some((index, remaining)) = segments
            .iter()
            .enumerate()
            .map(|(index, segment)| (index, segment.remaining()))
            .max_by_key(|(_, remaining)| *remaining)
        else {
            break;
        };
        if remaining < 2 * min_segment {
            break;
        }
        let mid = segments[index].next + remaining / 2;
        let end = segments[index].end;
        segments[index].end = mid;
        segments.insert(
            index + 1,
            Segment {
                next: mid,
                end,
                owned: false,
            },
        );
    }
    segments
}

enum Attempt {
    Retry(String),
    Give(SourceError),
}

async fn request(
    ctx: &Ctx<'_>,
    url: &str,
    range: Option<(u64, u64)>,
) -> Result<reqwest::Response, Attempt> {
    let mut builder = ctx
        .client
        .get(url)
        .header(header::ACCEPT_ENCODING, "identity");
    if let Some((start, end)) = range {
        builder = builder.header(header::RANGE, format!("bytes={start}-{}", end - 1));
    }
    let response = match tokio::time::timeout(ctx.config.stall_timeout, builder.send()).await {
        Err(_) => return Err(Attempt::Give(SourceError::Stalled)),
        Ok(Err(error)) => {
            return Err(Attempt::Give(SourceError::Failed(format!(
                "request failed: {error}"
            ))));
        }
        Ok(Ok(response)) => response,
    };
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let message = format!("HTTP {status}");
    if status == StatusCode::TOO_MANY_REQUESTS
        || status == StatusCode::REQUEST_TIMEOUT
        || status.is_server_error()
    {
        Err(Attempt::Retry(message))
    } else {
        Err(Attempt::Give(SourceError::Permanent(message)))
    }
}

fn classify(response: reqwest::Response, start: u64, size: u64) -> Result<Body, SourceError> {
    if response.status() == StatusCode::PARTIAL_CONTENT {
        let (range_start, total) = content_range(&response).ok_or_else(|| {
            SourceError::Failed("a partial response without a usable Content-Range".to_string())
        })?;
        if total.is_some_and(|total| total != size) {
            return Err(SourceError::Permanent(format!(
                "the file is {} bytes, expected {size}",
                total.unwrap_or_default()
            )));
        }
        if range_start != start {
            return Err(SourceError::Failed(format!(
                "asked for byte {start}, got {range_start}"
            )));
        }
        return Ok(Body::Ranged(response));
    }
    if let Some(length) = response.content_length()
        && length != size
    {
        return Err(SourceError::Permanent(format!(
            "the file is {length} bytes, expected {size}"
        )));
    }
    Ok(Body::Whole(response))
}

/// `Content-Range: bytes <start>-<end>/<total or *>`.
fn content_range(response: &reqwest::Response) -> Option<(u64, Option<u64>)> {
    let value = response
        .headers()
        .get(header::CONTENT_RANGE)?
        .to_str()
        .ok()?;
    let rest = value.trim().strip_prefix("bytes")?.trim_start();
    let (range, total) = rest.split_once('/')?;
    let (start, _) = range.split_once('-')?;
    let total = match total.trim() {
        "*" => None,
        total => Some(total.parse().ok()?),
    };
    Some((start.trim().parse().ok()?, total))
}

async fn worker(
    ctx: &Ctx<'_>,
    url: &str,
    size: u64,
    mut segment: usize,
    mut response: Option<reqwest::Response>,
) -> Result<(), SourceError> {
    let mut failures = 0;
    loop {
        let (next, end, ranged) = {
            let shared = ctx.lock();
            let current = shared.segments[segment];
            (current.next, current.end, shared.splitting)
        };
        if next >= end {
            response = None;
            match ctx.lock().claim() {
                Some(claimed) => {
                    segment = claimed;
                    failures = 0;
                    continue;
                }
                None => return Ok(()),
            }
        }

        let body = match response.take() {
            Some(body) => body,
            None if !ranged => {
                return Err(SourceError::Failed(
                    "the connection closed and the server cannot resume".to_string(),
                ));
            }
            None => match request(ctx, url, Some((next, end))).await {
                Ok(body) => match classify(body, next, size) {
                    Ok(Body::Ranged(body)) => body,
                    Ok(Body::Whole(_)) => {
                        return Err(SourceError::Failed(
                            "the server stopped answering ranges".to_string(),
                        ));
                    }
                    Err(error) => return Err(error),
                },
                Err(Attempt::Give(SourceError::Failed(message)) | Attempt::Retry(message)) => {
                    failures += 1;
                    if failures >= ctx.config.attempts_per_source {
                        return Err(SourceError::Failed(message));
                    }
                    tokio::time::sleep(ctx.backoff(failures)).await;
                    continue;
                }
                Err(Attempt::Give(error)) => return Err(error),
            },
        };

        let (wrote, result) = stream_into(ctx, segment, body).await;
        match result {
            Ok(()) => failures = 0,
            Err(SourceError::Failed(message)) => {
                failures = if wrote > 0 { 1 } else { failures + 1 };
                if failures >= ctx.config.attempts_per_source || !ranged {
                    return Err(SourceError::Failed(message));
                }
                tokio::time::sleep(ctx.backoff(failures)).await;
            }
            Err(error) => return Err(error),
        }
    }
}

/// Copies `body` into `segment`; stops once the segment is full, even when
/// another worker took its tail.
async fn stream_into(
    ctx: &Ctx<'_>,
    segment: usize,
    body: reqwest::Response,
) -> (u64, Result<(), SourceError>) {
    let mut stream = body.bytes_stream();
    let mut wrote = 0;
    loop {
        let chunk = match tokio::time::timeout(ctx.config.stall_timeout, stream.next()).await {
            Err(_) => return (wrote, Err(SourceError::Stalled)),
            Ok(None) => {
                let left = ctx.lock().segments[segment].remaining();
                let result = if left == 0 {
                    Ok(())
                } else {
                    Err(SourceError::Failed(format!(
                        "the connection closed with {left} bytes to go"
                    )))
                };
                return (wrote, result);
            }
            Ok(Some(Err(error))) => {
                return (
                    wrote,
                    Err(SourceError::Failed(format!(
                        "the download broke off: {error}"
                    ))),
                );
            }
            Ok(Some(Ok(chunk))) => chunk,
        };
        let (more, done) = {
            let mut shared = ctx.lock();
            let before = shared.done;
            match shared.write(segment, &chunk) {
                Ok(more) => {
                    wrote += shared.done - before;
                    (more, shared.done)
                }
                Err(message) => return (wrote, Err(SourceError::Permanent(message))),
            }
        };
        (ctx.progress)(done);
        if !more {
            return (wrote, Ok(()));
        }
    }
}

async fn region_sha256(path: PathBuf, offset: u64, len: u64) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let mut file =
            File::open(&path).map_err(|e| format!("Failed to open {}: {e}", path.display()))?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
        let mut hasher = sha2::Sha256::new();
        let mut buffer = vec![0_u8; HASH_BUFFER];
        let mut left = len;
        while left > 0 {
            let want = buffer
                .len()
                .min(usize::try_from(left).unwrap_or(usize::MAX));
            let read = file
                .read(&mut buffer[..want])
                .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
            if read == 0 {
                return Err(format!("{} is shorter than expected", path.display()));
            }
            hasher.update(&buffer[..read]);
            left -= read as u64;
        }
        Ok(hasher
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect())
    })
    .await
    .map_err(|e| format!("Failed to check the download: {e}"))?
}
