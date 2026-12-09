use std::{
    future::Future,
    io::{Read as _, Seek as _, SeekFrom},
    path::{Path, PathBuf},
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
    },
    time::{Duration, Instant},
};

use cap_project::{RecordingMeta, SharingMeta};

use super::{
    api::{self, PutOutcome},
    core_types::{YouTubeEnv, YouTubeError},
    record::{NewVideo, RecordApi, RecordError, TranscriptSegment},
    state::{self, FileIdentity, LockError, LoomUpload, Phase, ServerPart, StoredError},
};

pub(crate) const CHUNK_SIZE: u64 = 8 * 1024 * 1024;
pub(crate) const CHUNK_ALIGN: u64 = 256 * 1024;

#[derive(Clone, Copy, Debug)]
pub(crate) struct RetryPolicy {
    pub first_delay: Duration,
    pub max_delay: Duration,
    pub attempts_before_waiting: u32,
    pub network_probe: Duration,
    pub server_window: Duration,
}

impl RetryPolicy {
    pub(crate) const LIVE: Self = Self {
        first_delay: Duration::from_secs(1),
        max_delay: Duration::from_secs(32),
        attempts_before_waiting: 5,
        network_probe: Duration::from_secs(15),
        server_window: Duration::from_secs(90),
    };

    #[cfg(test)]
    pub(crate) const FAST: Self = Self {
        first_delay: Duration::from_millis(1),
        max_delay: Duration::from_millis(4),
        attempts_before_waiting: 3,
        network_probe: Duration::from_millis(2),
        server_window: Duration::from_millis(50),
    };

    pub(crate) fn backoff(&self, attempt: u32) -> Duration {
        let factor = 1u32
            .checked_shl(attempt.saturating_sub(1).min(16))
            .unwrap_or(u32::MAX);
        self.first_delay.saturating_mul(factor).min(self.max_delay)
    }
}

pub(crate) type SleepFn =
    Arc<dyn Fn(Duration) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;
pub(crate) type TranscriptFn = Arc<dyn Fn(&Path) -> Option<Vec<TranscriptSegment>> + Send + Sync>;
pub(crate) type RecordsFn =
    Arc<dyn Fn(&ServerPart) -> Result<RecordApi, RecordError> + Send + Sync>;

pub(crate) fn tokio_sleep() -> SleepFn {
    Arc::new(|delay| Box::pin(tokio::time::sleep(delay)))
}

pub(crate) struct JobDeps {
    pub youtube: Arc<YouTubeEnv>,
    pub records: RecordsFn,
    pub transcript: TranscriptFn,
    pub policy: RetryPolicy,
    pub chunk_size: u64,
    pub sleep: SleepFn,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StopReason {
    User,
    Shutdown,
}

#[derive(Default)]
pub(crate) struct Stop {
    flag: AtomicU8,
    notify: tokio::sync::Notify,
}

impl Stop {
    pub(crate) fn request(&self, reason: StopReason) {
        let value = match reason {
            StopReason::User => 1,
            StopReason::Shutdown => 2,
        };
        if self
            .flag
            .compare_exchange(0, value, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            self.notify.notify_waiters();
        }
    }

    pub(crate) fn reason(&self) -> Option<StopReason> {
        match self.flag.load(Ordering::Acquire) {
            1 => Some(StopReason::User),
            2 => Some(StopReason::Shutdown),
            _ => None,
        }
    }

    pub(crate) async fn wait(&self) -> StopReason {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if let Some(reason) = self.reason() {
                return reason;
            }
            notified.await;
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Progress {
    pub phase: Phase,
    pub bytes: u64,
    pub total: u64,
}

impl Progress {
    pub(crate) fn fraction(&self) -> f32 {
        match self.phase {
            Phase::Shared => 1.0,
            _ if self.total == 0 => 0.0,
            _ => ((self.bytes as f64 / self.total as f64) as f32).clamp(0.0, 0.99),
        }
    }

    pub(crate) fn percent(&self) -> u8 {
        (self.fraction() * 100.0).floor().clamp(0.0, 100.0) as u8
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum JobError {
    Busy,
    Stopped(StopReason),
    Failed(StoredError),
    ServerPending(StoredError),
}

type ProgressFn<'a> = &'a (dyn Fn(Progress) + Send + Sync);

pub(crate) async fn run_job(
    deps: &JobDeps,
    project: &Path,
    stop: &Stop,
    progress: ProgressFn<'_>,
) -> Result<String, JobError> {
    let _lock = match state::try_lock(project) {
        Ok(lock) => lock,
        Err(LockError::Busy) => return Err(JobError::Busy),
        Err(LockError::Io(error)) => return Err(JobError::Failed(StoredError::new("io", error))),
    };
    let mut current = match state::read(project) {
        Ok(Some(current)) => current,
        Ok(None) => {
            return Err(JobError::Failed(StoredError::new(
                "no_state",
                "This recording has no share in progress",
            )));
        }
        Err(error) => return Err(JobError::Failed(StoredError::new("bad_state", error))),
    };
    if current.phase == Phase::Shared
        && let Some(watch_url) = current.server.watch_url.clone()
    {
        return Ok(watch_url);
    }
    if current.phase == Phase::Rendering {
        return Err(fail(
            project,
            &mut current,
            StoredError::new(
                "render_interrupted",
                "The render stopped before it finished",
            ),
        ));
    }
    match current.phase {
        Phase::Paused => return Err(JobError::Stopped(StopReason::User)),
        Phase::Failed => {
            return Err(JobError::Failed(current.last_error.clone().unwrap_or_else(
                || StoredError::new("failed", "This share stopped before it finished"),
            )));
        }
        _ => {}
    }
    if current.youtube.video_id.is_none() {
        if let Some(connection) = deps.youtube.connections.current()
            && connection.channel_id != current.youtube.channel_id
        {
            current.drop_session();
            return Err(fail(
                project,
                &mut current,
                StoredError::new(
                    "channel_changed",
                    "The YouTube channel changed after this share started",
                ),
            ));
        }
        upload(deps, project, &mut current, stop, progress).await?;
    }
    save_record(deps, project, &mut current, stop, progress).await
}

fn fail(project: &Path, current: &mut LoomUpload, error: StoredError) -> JobError {
    current.fail(error.clone());
    let _ = state::write(project, current);
    JobError::Failed(error)
}

fn stopped(project: &Path, current: &mut LoomUpload, reason: StopReason) -> JobError {
    if reason == StopReason::User && current.phase != Phase::SavingLink {
        current.phase = Phase::Paused;
    }
    let _ = state::write(project, current);
    JobError::Stopped(reason)
}

fn persist(project: &Path, current: &LoomUpload) -> Result<(), StoredError> {
    state::write(project, current).map_err(|error| StoredError::new("io", error))
}

fn report(progress: ProgressFn<'_>, current: &LoomUpload, bytes: u64) {
    progress(Progress {
        phase: current.phase,
        bytes,
        total: current.file.as_ref().map_or(0, |file| file.size),
    });
}

fn youtube_error(error: &YouTubeError) -> StoredError {
    let message = match error {
        YouTubeError::Network(kind) => kind.clone(),
        YouTubeError::Http {
            status, message, ..
        } => {
            if message.is_empty() {
                format!("HTTP {status}")
            } else {
                message.clone()
            }
        }
        YouTubeError::Io(message) => message.clone(),
        other => format!("{other:?}"),
    };
    StoredError::new(error.code(), message)
}

enum Attempt {
    Stopped(StopReason),
    Local(StoredError),
    FileChanged,
    Google(YouTubeError),
}

async fn race<T>(
    stop: &Stop,
    work: impl Future<Output = Result<T, YouTubeError>>,
) -> Result<T, Attempt> {
    tokio::select! {
        biased;
        reason = stop.wait() => Err(Attempt::Stopped(reason)),
        result = work => result.map_err(Attempt::Google),
    }
}

pub(crate) fn effective_chunk(chunk_size: u64) -> u64 {
    (chunk_size / CHUNK_ALIGN).max(1) * CHUNK_ALIGN
}

pub(crate) fn chunk_len(offset: u64, total: u64, chunk_size: u64) -> u64 {
    effective_chunk(chunk_size).min(total.saturating_sub(offset))
}

async fn upload(
    deps: &JobDeps,
    project: &Path,
    current: &mut LoomUpload,
    stop: &Stop,
    progress: ProgressFn<'_>,
) -> Result<(), JobError> {
    let missing = || StoredError::new("file_missing", "The rendered video is missing");
    let Some(saved) = current.file.clone() else {
        return Err(fail(project, current, missing()));
    };
    let Some(path) = state::file_path(project, &saved) else {
        return Err(fail(project, current, missing()));
    };
    let identity = match state::file_identity(&path, project) {
        Ok(identity) if identity.size > 0 => identity,
        _ => return Err(fail(project, current, missing())),
    };
    if identity != saved {
        current.drop_session();
        current.file = Some(identity.clone());
    }
    if current
        .youtube
        .session_url
        .as_deref()
        .is_some_and(|session| !api::session_on_upload_host(&deps.youtube.endpoints, session))
    {
        current.drop_session();
    }
    let total = identity.size;
    current.phase = Phase::Uploading;
    persist(project, current).map_err(JobError::Failed)?;
    report(progress, current, current.youtube.bytes_confirmed);

    let mut restarted = false;
    loop {
        if let Some(reason) = stop.reason() {
            return Err(stopped(project, current, reason));
        }
        match attempt(deps, project, current, &path, &identity, stop, progress).await {
            Ok(video_id) => {
                current.youtube.video_id = Some(video_id);
                current.youtube.bytes_confirmed = total;
                current.phase = Phase::SavingLink;
                current.attempts = 0;
                current.last_error = None;
                persist(project, current).map_err(JobError::Failed)?;
                report(progress, current, total);
                return Ok(());
            }
            Err(Attempt::Stopped(reason)) => return Err(stopped(project, current, reason)),
            Err(Attempt::Local(error)) => return Err(fail(project, current, error)),
            Err(Attempt::FileChanged) => {
                current.drop_session();
                return Err(fail(
                    project,
                    current,
                    StoredError::new(
                        "file_changed",
                        "The rendered video changed while it was uploading",
                    ),
                ));
            }
            Err(Attempt::Google(YouTubeError::SessionExpired)) if !restarted => {
                restarted = true;
                current.drop_session();
                persist(project, current).map_err(JobError::Failed)?;
            }
            Err(Attempt::Google(error)) if error.is_retryable() => {
                current.attempts = current.attempts.saturating_add(1);
                current.last_error = Some(youtube_error(&error));
                let wait = if current.attempts >= deps.policy.attempts_before_waiting {
                    current.phase = Phase::WaitingForNetwork;
                    deps.policy.network_probe
                } else {
                    deps.policy.backoff(current.attempts)
                };
                persist(project, current).map_err(JobError::Failed)?;
                report(progress, current, current.youtube.bytes_confirmed);
                tokio::select! {
                    biased;
                    reason = stop.wait() => return Err(stopped(project, current, reason)),
                    () = (deps.sleep)(wait) => {}
                }
            }
            Err(Attempt::Google(error)) => {
                if error == YouTubeError::ReconnectRequired {
                    deps.youtube.connections.mark_needs_reconnect();
                }
                return Err(fail(project, current, youtube_error(&error)));
            }
        }
    }
}

async fn attempt(
    deps: &JobDeps,
    project: &Path,
    current: &mut LoomUpload,
    path: &Path,
    identity: &FileIdentity,
    stop: &Stop,
    progress: ProgressFn<'_>,
) -> Result<String, Attempt> {
    let env = deps.youtube.as_ref();
    let total = identity.size;
    let mut offset = match current.youtube.session_url.clone() {
        None => {
            let session = race(stop, api::start_session(env, &current.title, total)).await?;
            current.youtube.session_url = Some(session);
            current.youtube.session_started_at = Some(state::now_millis());
            0
        }
        Some(session) => match race(stop, api::query_status(env, &session, total)).await? {
            PutOutcome::Complete { video_id } => return Ok(video_id),
            PutOutcome::Incomplete { next_offset } => next_offset.min(total),
        },
    };
    let session = current.youtube.session_url.clone().unwrap_or_default();
    acknowledge(project, current, offset, false, progress)?;
    loop {
        let len = chunk_len(offset, total, deps.chunk_size);
        let bytes = if len == 0 {
            bytes::Bytes::new()
        } else {
            unchanged(project, path, identity)?;
            let bytes = read_chunk(path.to_path_buf(), offset, len)
                .await
                .map_err(Attempt::Local)?;
            unchanged(project, path, identity)?;
            bytes
        };
        match race(stop, api::put_chunk(env, &session, offset, bytes, total)).await? {
            PutOutcome::Complete { video_id } => return Ok(video_id),
            PutOutcome::Incomplete { next_offset } => {
                let next_offset = next_offset.min(total);
                if next_offset == offset {
                    return Err(Attempt::Google(YouTubeError::Network(
                        "no bytes were accepted".to_string(),
                    )));
                }
                offset = next_offset;
                acknowledge(project, current, offset, true, progress)?;
            }
        }
    }
}

fn acknowledge(
    project: &Path,
    current: &mut LoomUpload,
    offset: u64,
    accepted: bool,
    progress: ProgressFn<'_>,
) -> Result<(), Attempt> {
    current.youtube.bytes_confirmed = offset;
    current.phase = Phase::Uploading;
    if accepted {
        current.attempts = 0;
        current.last_error = None;
    }
    persist(project, current).map_err(Attempt::Local)?;
    report(progress, current, offset);
    Ok(())
}

fn unchanged(project: &Path, path: &Path, identity: &FileIdentity) -> Result<(), Attempt> {
    match state::file_identity(path, project) {
        Ok(current) if current == *identity => Ok(()),
        Ok(_) => Err(Attempt::FileChanged),
        Err(error) => Err(Attempt::Local(StoredError::new("file_missing", error))),
    }
}

async fn read_chunk(path: PathBuf, offset: u64, len: u64) -> Result<bytes::Bytes, StoredError> {
    let read = move || -> std::io::Result<Vec<u8>> {
        let mut file = std::fs::File::open(&path)?;
        file.seek(SeekFrom::Start(offset))?;
        let mut buffer = vec![0u8; usize::try_from(len).unwrap_or(usize::MAX)];
        file.read_exact(&mut buffer)?;
        Ok(buffer)
    };
    tokio::task::spawn_blocking(read)
        .await
        .map_err(|_| StoredError::new("io", "The file read stopped"))?
        .map(bytes::Bytes::from)
        .map_err(|error| StoredError::new("file_missing", error.to_string()))
}

fn pending(project: &Path, current: &mut LoomUpload, error: &RecordError) -> JobError {
    let stored = StoredError::new(error.code(), error.message());
    current.phase = Phase::SavingLink;
    current.last_error = Some(stored.clone());
    let _ = state::write(project, current);
    JobError::ServerPending(stored)
}

async fn save_record(
    deps: &JobDeps,
    project: &Path,
    current: &mut LoomUpload,
    stop: &Stop,
    progress: ProgressFn<'_>,
) -> Result<String, JobError> {
    let total = current.file.as_ref().map_or(0, |file| file.size);
    current.phase = Phase::SavingLink;
    persist(project, current).map_err(JobError::Failed)?;
    report(progress, current, total);
    if current.server.watch_url.is_none() {
        let video_id = current.youtube.video_id.clone().unwrap_or_default();
        let records = match (deps.records)(&current.server) {
            Ok(records) => records,
            Err(error) => return Err(pending(project, current, &error)),
        };
        let video = NewVideo::build(current, &video_id, (deps.transcript)(project));
        let started = Instant::now();
        let mut tries = 0u32;
        let created = loop {
            let result = tokio::select! {
                biased;
                reason = stop.wait() => return Err(stopped(project, current, reason)),
                result = records.create_video(&video) => result,
            };
            match result {
                Ok(created) => break created,
                Err(error) if error.is_permanent() => {
                    return Err(fail(
                        project,
                        current,
                        StoredError::new(error.code(), error.message()),
                    ));
                }
                Err(error) if error.is_retryable() => {
                    let remaining = deps.policy.server_window.saturating_sub(started.elapsed());
                    if remaining.is_zero() {
                        return Err(pending(project, current, &error));
                    }
                    tries = tries.saturating_add(1);
                    let wait = deps.policy.backoff(tries).min(remaining);
                    tokio::select! {
                        biased;
                        reason = stop.wait() => return Err(stopped(project, current, reason)),
                        () = (deps.sleep)(wait) => {}
                    }
                }
                Err(error) => return Err(pending(project, current, &error)),
            }
        };
        current.server.watch_id = Some(created.id);
        current.server.watch_url = Some(created.watch_url);
        persist(project, current).map_err(JobError::Failed)?;
    }
    let watch_id = current.server.watch_id.clone().unwrap_or_default();
    let watch_url = current.server.watch_url.clone().unwrap_or_default();
    if let Err(error) = write_sharing(project, &watch_id, &watch_url) {
        let stored = StoredError::new("local", error);
        current.last_error = Some(stored.clone());
        let _ = state::write(project, current);
        return Err(JobError::ServerPending(stored));
    }
    current.phase = Phase::Shared;
    current.attempts = 0;
    current.last_error = None;
    persist(project, current).map_err(JobError::Failed)?;
    report(progress, current, total);
    Ok(watch_url)
}

fn write_sharing(project: &Path, id: &str, link: &str) -> Result<(), String> {
    let mut meta = RecordingMeta::load_for_project(project).map_err(|error| error.to_string())?;
    meta.sharing = Some(SharingMeta {
        id: id.to_string(),
        link: link.to_string(),
        content_hash: None,
    });
    meta.save_for_project().map_err(|error| error.to_string())
}

#[cfg(test)]
pub(crate) mod testing {
    use std::sync::Mutex;

    use super::*;
    use crate::{
        loom_mock::MockHttp,
        youtube::{
            core_types::testing::{Harness, harness},
            fake::{self, FakeGoogle, FakeServer, FakeServerState, FakeState, Script},
            state::{FileIdentity, Origin},
        },
    };

    pub(crate) const API_KEY: &str = "k-1";
    pub(crate) const TEST_CHUNK: u64 = 512 * 1024;
    pub(crate) const TEST_SIZE: u64 = 2 * 1024 * 1024 + 12_345;

    pub(crate) struct Rig {
        pub google: MockHttp,
        pub google_state: Arc<Mutex<FakeState>>,
        pub server: MockHttp,
        pub server_state: Arc<Mutex<FakeServerState>>,
        pub harness: Harness,
        pub root: tempfile::TempDir,
        pub delays: Arc<Mutex<Vec<Duration>>>,
    }

    impl Rig {
        pub async fn start(script: Script) -> Self {
            let (google, google_state) = FakeGoogle::start(script).await;
            let (server, server_state) = FakeServer::start(API_KEY).await;
            let harness = harness(&google.url, Some("refresh-saved"));
            harness
                .connections
                .saved
                .lock()
                .unwrap()
                .replace(crate::youtube::core_types::testing::connection());
            Self {
                google,
                google_state,
                server,
                server_state,
                harness,
                root: tempfile::Builder::new()
                    .prefix("loom-job-")
                    .tempdir()
                    .unwrap(),
                delays: Arc::default(),
            }
        }

        pub fn deps(&self) -> JobDeps {
            let fresh = harness(&self.google.url, Some("refresh-saved"));
            self.deps_with(Arc::new(fresh.env))
        }

        pub fn deps_with(&self, youtube: Arc<YouTubeEnv>) -> JobDeps {
            let base = self.server.url.clone();
            let delays = self.delays.clone();
            JobDeps {
                youtube,
                records: Arc::new(move |server: &ServerPart| {
                    if server.server_url == base {
                        Ok(RecordApi::new(&base, API_KEY))
                    } else {
                        Err(RecordError::SignedOut)
                    }
                }),
                transcript: Arc::new(|_| None),
                policy: RetryPolicy::FAST,
                chunk_size: TEST_CHUNK,
                sleep: Arc::new(move |delay| {
                    fake::lock(&delays).push(delay);
                    Box::pin(tokio::time::sleep(delay))
                }),
            }
        }

        pub fn project(&self, name: &str, title: &str, size: u64) -> PathBuf {
            fixture_project(self.root.path(), name, title, size, &self.server.url)
        }

        pub fn upload_requests(&self) -> Vec<crate::loom_mock::Request> {
            self.google
                .requests()
                .into_iter()
                .filter(|request| request.path().starts_with("/upload/"))
                .collect()
        }
    }

    pub(crate) fn deps_at(google_url: &str, server_url: &str) -> JobDeps {
        let fresh = harness(google_url, Some("refresh-saved"));
        let base = server_url.to_string();
        JobDeps {
            youtube: Arc::new(fresh.env),
            records: Arc::new(move |server: &ServerPart| {
                if server.server_url == base {
                    Ok(RecordApi::new(&base, API_KEY))
                } else {
                    Err(RecordError::SignedOut)
                }
            }),
            transcript: Arc::new(|_| None),
            policy: RetryPolicy::FAST,
            chunk_size: TEST_CHUNK,
            sleep: tokio_sleep(),
        }
    }

    pub(crate) fn file_bytes(seed: u8, size: u64) -> Vec<u8> {
        (0..size)
            .map(|index| ((index * 31 + u64::from(seed)) % 251) as u8)
            .collect()
    }

    pub(crate) fn fixture_project(
        root: &Path,
        name: &str,
        title: &str,
        size: u64,
        server_url: &str,
    ) -> PathBuf {
        let project = root.join(format!("{name}.cap"));
        std::fs::create_dir_all(project.join("output")).unwrap();
        std::fs::write(
            project.join("recording-meta.json"),
            serde_json::json!({
                "pretty_name": title,
                "sharing": null,
                "segments": [{ "display": { "path": "content/segments/segment-0/display.mp4", "fps": 30 } }],
            })
            .to_string(),
        )
        .unwrap();
        let output = project.join("output/result.mp4");
        std::fs::write(&output, file_bytes(name.len() as u8, size)).unwrap();
        let mut queued = LoomUpload::rendering(
            Origin::Editor,
            title,
            fake::FAKE_CHANNEL_ID,
            fake::FAKE_CHANNEL_TITLE,
            server_url,
            "user-1",
        );
        queued.phase = Phase::Queued;
        queued.file = Some(state::file_identity(&output, &project).unwrap());
        queued.duration_sec = Some(12.4);
        queued.recorded_at = Some("2026-12-10T09:12:00Z".into());
        state::write(&project, &queued).unwrap();
        project
    }

    pub(crate) fn rewrite(project: &Path, seed: u8, size: u64) -> FileIdentity {
        let output = project.join("output/result.mp4");
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&output, file_bytes(seed, size)).unwrap();
        state::file_identity(&output, project).unwrap()
    }

    pub(crate) fn read(project: &Path) -> LoomUpload {
        state::read(project).unwrap().unwrap()
    }

    pub(crate) fn content_range(request: &crate::loom_mock::Request) -> String {
        request
            .header("content-range")
            .unwrap_or_default()
            .to_string()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::{testing::*, *};
    use crate::{
        loom_mock::rt,
        youtube::{
            api::youtube_title,
            core_types::ConnectionStore as _,
            fake::{self, ChunkFault, InsertFault, Script},
        },
    };

    fn script(faults: &[(usize, ChunkFault)]) -> Script {
        Script {
            chunk_faults: faults.iter().cloned().collect(),
            ..Script::default()
        }
    }

    fn no_progress() -> impl Fn(Progress) + Send + Sync {
        |_| {}
    }

    fn stop_after(
        stop: Arc<Stop>,
        reason: StopReason,
        bytes: u64,
    ) -> impl Fn(Progress) + Send + Sync {
        move |progress: Progress| {
            if progress.bytes >= bytes {
                stop.request(reason);
            }
        }
    }

    fn data_ranges(rig: &Rig) -> Vec<String> {
        rig.upload_requests()
            .iter()
            .filter(|request| request.method == "PUT" && !request.body.is_empty())
            .map(content_range)
            .collect()
    }

    #[test]
    fn retry_policy_backs_off_exponentially_up_to_the_cap() {
        let live = RetryPolicy::LIVE;
        let delays: Vec<u64> = (1..=8).map(|n| live.backoff(n).as_secs()).collect();
        assert_eq!(delays, vec![1, 2, 4, 8, 16, 32, 32, 32]);
        assert_eq!(live.backoff(0), Duration::from_secs(1));
        assert_eq!(live.backoff(u32::MAX), Duration::from_secs(32));
        assert_eq!(live.attempts_before_waiting, 5);
        assert_eq!(live.network_probe, Duration::from_secs(15));
        assert_eq!(live.server_window, Duration::from_secs(90));
    }

    #[test]
    fn chunk_plan_uses_aligned_8_mib_chunks() {
        assert_eq!(CHUNK_SIZE % CHUNK_ALIGN, 0);
        assert_eq!(CHUNK_SIZE, 8 * 1024 * 1024);
        let total = 2 * CHUNK_SIZE + 77_777;
        let mut offset = 0;
        let mut plan = Vec::new();
        while offset < total {
            let len = chunk_len(offset, total, CHUNK_SIZE);
            plan.push((offset, len));
            offset += len;
        }
        assert_eq!(
            plan,
            vec![
                (0, CHUNK_SIZE),
                (CHUNK_SIZE, CHUNK_SIZE),
                (2 * CHUNK_SIZE, 77_777)
            ]
        );
        assert_eq!(effective_chunk(300_000), CHUNK_ALIGN);
        assert_eq!(effective_chunk(1), CHUNK_ALIGN);
        assert_eq!(chunk_len(total, total, CHUNK_SIZE), 0);
    }

    #[test]
    fn progress_is_capped_until_shared() {
        let at = |phase, bytes| Progress {
            phase,
            bytes,
            total: 100,
        };
        assert_eq!(at(Phase::Uploading, 50).percent(), 50);
        assert_eq!(at(Phase::Uploading, 100).fraction(), 0.99);
        assert_eq!(at(Phase::SavingLink, 100).fraction(), 0.99);
        assert_eq!(at(Phase::Shared, 100).fraction(), 1.0);
        assert_eq!(
            Progress {
                phase: Phase::Queued,
                bytes: 0,
                total: 0
            }
            .fraction(),
            0.0
        );
    }

    #[test]
    fn stop_wakes_a_waiter_and_keeps_the_first_reason() {
        rt().block_on(async {
            let stop = Arc::new(Stop::default());
            assert_eq!(stop.reason(), None);
            let waiter = tokio::spawn({
                let stop = stop.clone();
                async move { stop.wait().await }
            });
            tokio::task::yield_now().await;
            stop.request(StopReason::Shutdown);
            stop.request(StopReason::User);
            assert_eq!(waiter.await.unwrap(), StopReason::Shutdown);
            assert_eq!(stop.reason(), Some(StopReason::Shutdown));
        });
    }

    #[test]
    fn upload_start_is_resumable_unlisted_not_for_kids() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("start", "Start", TEST_SIZE);
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            let insert = rig
                .upload_requests()
                .into_iter()
                .find(|request| request.method == "POST")
                .unwrap();
            assert_eq!(insert.query("uploadType").as_deref(), Some("resumable"));
            assert_eq!(insert.query("part").as_deref(), Some("snippet,status"));
            assert_eq!(
                insert.header("x-upload-content-length"),
                Some(TEST_SIZE.to_string().as_str())
            );
            assert_eq!(insert.header("x-upload-content-type"), Some("video/mp4"));
            let body = insert.json();
            assert_eq!(body["status"]["privacyStatus"], "unlisted");
            assert_eq!(body["status"]["selfDeclaredMadeForKids"], false);
            assert_eq!(body["status"]["embeddable"], true);
            assert!(fake::lock(&rig.google_state).problems.is_empty());
        });
    }

    #[test]
    fn chunks_are_256k_multiples_with_correct_content_range() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("chunks", "Chunks", TEST_SIZE);
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            let puts: Vec<_> = rig
                .upload_requests()
                .into_iter()
                .filter(|request| request.method == "PUT")
                .collect();
            assert_eq!(puts.len(), 5);
            let mut expected_start = 0u64;
            for (index, put) in puts.iter().enumerate() {
                let length = put.body.len() as u64;
                if index + 1 < puts.len() {
                    assert_eq!(length % CHUNK_ALIGN, 0);
                }
                let end = expected_start + length - 1;
                assert_eq!(
                    content_range(put),
                    format!("bytes {expected_start}-{end}/{TEST_SIZE}")
                );
                expected_start = end + 1;
            }
            assert_eq!(expected_start, TEST_SIZE);
            let completed = fake::lock(&rig.google_state).completed();
            assert_eq!(completed.len(), 1);
            assert_eq!(
                completed[0].1,
                std::fs::read(project.join("output/result.mp4")).unwrap()
            );
        });
    }

    #[test]
    fn network_reset_at_40_percent_resumes_from_reported_byte() {
        rt().block_on(async {
            let rig = Rig::start(script(&[(2, ChunkFault::Reset)])).await;
            let project = rig.project("reset", "Reset", TEST_SIZE);
            let url = run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            assert_eq!(url, format!("{}/v/w1", rig.server.url));
            let requests = rig.upload_requests();
            let reset_at = requests
                .iter()
                .position(|request| {
                    content_range(request).starts_with(&format!("bytes {TEST_CHUNK}-"))
                })
                .unwrap();
            assert_eq!(
                content_range(&requests[reset_at + 1]),
                format!("bytes */{TEST_SIZE}")
            );
            assert!(
                content_range(&requests[reset_at + 2]).starts_with(&format!("bytes {TEST_CHUNK}-"))
            );
            assert!(rig.google.body_bytes("PUT", "/upload/session/") <= TEST_SIZE + TEST_CHUNK);
            let completed = fake::lock(&rig.google_state).completed();
            assert_eq!(
                completed[0].1,
                std::fs::read(project.join("output/result.mp4")).unwrap()
            );
            assert_eq!(fake::lock(&rig.delays).len(), 1);
        });
    }

    #[test]
    fn odd_308_range_resumes_from_exact_next_byte() {
        rt().block_on(async {
            let rig = Rig::start(script(&[(1, ChunkFault::KeepOnly(300_001))])).await;
            let project = rig.project("odd", "Odd", TEST_SIZE);
            let seen = Arc::new(Mutex::new(Vec::new()));
            let record = {
                let seen = seen.clone();
                move |progress: Progress| fake::lock(&seen).push(progress.bytes)
            };
            run_job(&rig.deps(), &project, &Stop::default(), &record)
                .await
                .unwrap();
            let ranges = data_ranges(&rig);
            assert!(ranges[1].starts_with("bytes 300001-"), "{ranges:?}");
            assert!(fake::lock(&seen).contains(&300_001));
            let completed = fake::lock(&rig.google_state).completed();
            assert_eq!(
                completed[0].1,
                std::fs::read(project.join("output/result.mp4")).unwrap()
            );
        });
    }

    #[test]
    fn five_hundreds_three_times_then_ok_backs_off_and_finishes() {
        rt().block_on(async {
            let unavailable = ChunkFault::Status(503, Some("backendError"));
            let rig = Rig::start(script(&[
                (2, unavailable.clone()),
                (3, unavailable.clone()),
                (4, unavailable),
            ]))
            .await;
            let project = rig.project("five", "Five", TEST_SIZE);
            let phases = Arc::new(Mutex::new(Vec::new()));
            let record = {
                let phases = phases.clone();
                move |progress: Progress| fake::lock(&phases).push(progress.phase)
            };
            run_job(&rig.deps(), &project, &Stop::default(), &record)
                .await
                .unwrap();
            let delays = fake::lock(&rig.delays).clone();
            assert_eq!(
                delays,
                vec![
                    Duration::from_millis(1),
                    Duration::from_millis(2),
                    RetryPolicy::FAST.network_probe
                ]
            );
            assert!(delays[0] < delays[1]);
            let phases = fake::lock(&phases).clone();
            let waiting = phases
                .iter()
                .position(|phase| *phase == Phase::WaitingForNetwork)
                .unwrap();
            assert!(phases[waiting..].contains(&Phase::Uploading));
            assert_eq!(phases.last(), Some(&Phase::Shared));
            let state = read(&project);
            assert_eq!(state.attempts, 0);
            assert_eq!(state.last_error, None);
        });
    }

    #[test]
    fn unauthorized_mid_upload_refreshes_once_and_continues() {
        rt().block_on(async {
            let rig = Rig::start(script(&[(2, ChunkFault::Unauthorized)])).await;
            let project = rig.project("auth", "Auth", TEST_SIZE);
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            let google = fake::lock(&rig.google_state);
            assert_eq!(google.refresh_grants(), 2);
            assert_eq!(google.sessions.len(), 1);
            assert_eq!(rig.google.count("POST", "/upload/youtube/v3/videos"), 1);
            assert_eq!(
                google.completed()[0].1,
                std::fs::read(project.join("output/result.mp4")).unwrap()
            );
        });
    }

    #[test]
    fn quit_mid_upload_then_relaunch_resumes_from_saved_session() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("quit", "Quit", TEST_SIZE);
            let stop = Arc::new(Stop::default());
            let result = run_job(
                &rig.deps(),
                &project,
                &stop,
                &stop_after(stop.clone(), StopReason::Shutdown, 2 * TEST_CHUNK),
            )
            .await;
            assert_eq!(result, Err(JobError::Stopped(StopReason::Shutdown)));
            let saved = read(&project);
            assert_eq!(saved.phase, Phase::Uploading);
            assert_eq!(saved.youtube.bytes_confirmed, 2 * TEST_CHUNK);
            let session = saved.youtube.session_url.clone().unwrap();
            let before = rig.upload_requests().len();

            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            let after = rig.upload_requests();
            let first = &after[before];
            assert_eq!(first.method, "PUT");
            assert_eq!(content_range(first), format!("bytes */{TEST_SIZE}"));
            assert!(session.ends_with(first.path()));
            assert_eq!(rig.google.count("POST", "/upload/youtube/v3/videos"), 1);
            assert!(
                content_range(&after[before + 1])
                    .starts_with(&format!("bytes {}-", 2 * TEST_CHUNK))
            );
            assert_eq!(read(&project).phase, Phase::Shared);
        });
    }

    #[test]
    fn cancel_pauses_and_a_requeued_job_continues() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("cancel", "Cancel", TEST_SIZE);
            let stop = Arc::new(Stop::default());
            let result = run_job(
                &rig.deps(),
                &project,
                &stop,
                &stop_after(stop.clone(), StopReason::User, TEST_CHUNK),
            )
            .await;
            assert_eq!(result, Err(JobError::Stopped(StopReason::User)));
            let mut paused = read(&project);
            assert_eq!(paused.phase, Phase::Paused);
            paused.phase = Phase::Queued;
            state::write(&project, &paused).unwrap();
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            assert!(rig.google.body_bytes("PUT", "/upload/session/") < TEST_SIZE + TEST_CHUNK);
            assert_eq!(rig.google.count("POST", "/upload/youtube/v3/videos"), 1);
            assert_eq!(
                fake::lock(&rig.google_state).completed()[0].1,
                std::fs::read(project.join("output/result.mp4")).unwrap()
            );
        });
    }

    #[test]
    fn quota_exceeded_fails_without_retry() {
        rt().block_on(async {
            let rig = Rig::start(script(&[(
                1,
                ChunkFault::Status(403, Some("quotaExceeded")),
            )]))
            .await;
            let project = rig.project("quota", "Quota", TEST_SIZE);
            let result = run_job(&rig.deps(), &project, &Stop::default(), &no_progress()).await;
            let Err(JobError::Failed(error)) = result else {
                panic!("{result:?}");
            };
            assert_eq!(error.code, "quota_exceeded");
            assert_eq!(fake::lock(&rig.google_state).data_puts, 1);
            assert!(fake::lock(&rig.delays).is_empty());
            let saved = read(&project);
            assert_eq!(saved.phase, Phase::Failed);
            assert_eq!(saved.last_error.unwrap().code, "quota_exceeded");
            assert!(fake::lock(&rig.server_state).posts.is_empty());
        });
    }

    #[test]
    fn upload_limit_exceeded_fails_without_retry() {
        rt().block_on(async {
            let rig = Rig::start(script(&[(
                2,
                ChunkFault::Status(400, Some("uploadLimitExceeded")),
            )]))
            .await;
            let project = rig.project("limit", "Limit", TEST_SIZE);
            let result = run_job(&rig.deps(), &project, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "upload_limit_exceeded"),
                "{result:?}"
            );
            assert_eq!(fake::lock(&rig.google_state).data_puts, 2);
            assert!(fake::lock(&rig.delays).is_empty());
        });
    }

    #[test]
    fn revoked_access_fails_and_marks_reconnect() {
        rt().block_on(async {
            let rig = Rig::start(Script {
                insert_fault: Some(InsertFault::Unauthorized),
                ..Script::default()
            })
            .await;
            let project = rig.project("revoked", "Revoked", TEST_SIZE);
            let deps = rig.deps();
            let connections = rig.harness.connections.clone();
            let deps = JobDeps {
                youtube: Arc::new({
                    let mut env = crate::youtube::core_types::YouTubeEnv::new(
                        crate::youtube::core_types::Endpoints::with_base(&rig.google.url),
                        crate::youtube::core_types::testing::client(),
                        Arc::new(crate::youtube::keychain::MemoryKeychain::holding("refresh-saved")),
                        connections.clone(),
                    );
                    env.timeouts = deps.youtube.timeouts;
                    env
                }),
                ..deps
            };
            let result = run_job(&deps, &project, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "reconnect_required"),
                "{result:?}"
            );
            assert!(connections.current().unwrap().needs_reconnect);
        });
    }

    #[test]
    fn expired_session_404_starts_one_fresh_session() {
        rt().block_on(async {
            let rig = Rig::start(script(&[(2, ChunkFault::Gone)])).await;
            let project = rig.project("gone", "Gone", TEST_SIZE);
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            let google = fake::lock(&rig.google_state);
            assert_eq!(google.sessions.len(), 2);
            let completed = google.completed();
            assert_eq!(completed.len(), 1);
            assert_eq!(completed[0].0, "vid2");
            assert_eq!(
                completed[0].1,
                std::fs::read(project.join("output/result.mp4")).unwrap()
            );
            assert_eq!(fake::lock(&rig.server_state).posts.len(), 1);
        });
    }

    #[test]
    fn a_second_expired_session_in_one_run_fails() {
        rt().block_on(async {
            let rig = Rig::start(script(&[(1, ChunkFault::Gone), (2, ChunkFault::Gone)])).await;
            let project = rig.project("gone2", "Gone", TEST_SIZE);
            let result = run_job(&rig.deps(), &project, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "session_expired"),
                "{result:?}"
            );
            assert_eq!(fake::lock(&rig.google_state).sessions.len(), 2);
        });
    }

    #[test]
    fn reexport_after_start_drops_old_session() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("reexport", "Re-export", TEST_SIZE);
            let stop = Arc::new(Stop::default());
            let result = run_job(
                &rig.deps(),
                &project,
                &stop,
                &stop_after(stop.clone(), StopReason::Shutdown, TEST_CHUNK),
            )
            .await;
            assert_eq!(result, Err(JobError::Stopped(StopReason::Shutdown)));
            let new_size = TEST_SIZE + 4_096;
            rewrite(&project, 99, new_size);
            let before = rig.upload_requests().len();
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            let after = rig.upload_requests();
            assert!(
                after[before..]
                    .iter()
                    .all(|request| request.path() != "/upload/session/1"),
                "the old session was used again"
            );
            let google = fake::lock(&rig.google_state);
            assert_eq!(google.sessions.len(), 2);
            assert_eq!(google.sessions[1].declared_size, Some(new_size));
            assert_eq!(google.completed()[0].1, file_bytes(99, new_size));
            assert_eq!(read(&project).file.unwrap().size, new_size);
        });
    }

    #[test]
    fn youtube_gets_a_clean_title_and_the_server_the_full_one() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let title = format!("<Demo> 🎬 видео {}", "x".repeat(150));
            let project = rig.project("title", &title, TEST_SIZE);
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            let google = fake::lock(&rig.google_state);
            let sent = google.sessions[0].insert["snippet"]["title"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(sent.chars().count() <= 100);
            assert!(!sent.contains('<') && !sent.contains('>'));
            assert_eq!(sent, youtube_title(&title));
            let server = fake::lock(&rig.server_state);
            assert_eq!(server.posts[0]["title"], title.as_str());
        });
    }

    #[test]
    fn success_saves_watch_link_and_posts_record_once() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("success", "Success", TEST_SIZE);
            let fractions = Arc::new(Mutex::new(Vec::new()));
            let record = {
                let fractions = fractions.clone();
                move |progress: Progress| fake::lock(&fractions).push(progress.fraction())
            };
            let url = run_job(&rig.deps(), &project, &Stop::default(), &record)
                .await
                .unwrap();
            let expected = format!("{}/v/w1", rig.server.url);
            assert_eq!(url, expected);
            let meta = RecordingMeta::load_for_project(&project).unwrap();
            let sharing = meta.sharing.unwrap();
            assert_eq!(sharing.link, expected);
            assert_eq!(sharing.id, "w1");
            let raw = std::fs::read_to_string(project.join("recording-meta.json")).unwrap();
            assert!(!raw.contains("youtu.be"));
            assert!(!raw.contains("vid1"));
            {
                let server = fake::lock(&rig.server_state);
                assert_eq!(server.posts.len(), 1);
                assert_eq!(server.posts[0]["youtubeVideoId"], "vid1");
                assert_eq!(server.posts[0]["link"], "https://youtu.be/vid1");
                assert_eq!(server.posts[0]["durationSec"], 12);
                assert_eq!(server.posts[0]["channelId"], fake::FAKE_CHANNEL_ID);
            }
            let saved = read(&project);
            assert_eq!(saved.phase, Phase::Shared);
            assert_eq!(saved.youtube.video_id.as_deref(), Some("vid1"));
            assert_eq!(saved.server.watch_id.as_deref(), Some("w1"));
            let fractions = fake::lock(&fractions).clone();
            assert!(
                fractions.windows(2).all(|pair| pair[0] <= pair[1]),
                "{fractions:?}"
            );
            assert_eq!(fractions.iter().filter(|value| **value >= 1.0).count(), 1);
            assert_eq!(fractions.last(), Some(&1.0));

            let before = rig.google.requests().len();
            let again = run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            assert_eq!(again, expected);
            assert_eq!(rig.google.requests().len(), before);
            assert_eq!(fake::lock(&rig.server_state).posts.len(), 1);
        });
    }

    #[test]
    fn transcript_lines_are_sent_with_the_record() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("transcript", "Transcript", 300_000);
            let deps = JobDeps {
                transcript: Arc::new(|_| {
                    Some(vec![TranscriptSegment {
                        start_sec: 1.234,
                        end_sec: 2.5,
                        text: "hello team".into(),
                    }])
                }),
                ..rig.deps()
            };
            run_job(&deps, &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            let server = fake::lock(&rig.server_state);
            assert_eq!(
                server.posts[0]["transcriptSegments"],
                serde_json::json!([{ "startSec": 1.23, "endSec": 2.5, "text": "hello team" }])
            );
            assert!(server.posts[0].get("transcript").is_none());
        });
    }

    #[test]
    fn server_down_after_youtube_keeps_record_pending_then_sends_once() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            fake::lock(&rig.server_state).fail_with = Some(503);
            let project = rig.project("pending", "Pending", TEST_SIZE);
            let result = run_job(&rig.deps(), &project, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::ServerPending(error)) if error.code == "server_unavailable"),
                "{result:?}"
            );
            let saved = read(&project);
            assert_eq!(saved.phase, Phase::SavingLink);
            assert_eq!(saved.youtube.video_id.as_deref(), Some("vid1"));
            assert!(rig.server.count("POST", "/api/videos") > 1);
            assert!(RecordingMeta::load_for_project(&project).unwrap().sharing.is_none());

            fake::lock(&rig.server_state).fail_with = None;
            let google_before = rig.google.requests().len();
            let server_before = rig.server.count("POST", "/api/videos");
            let url = run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            assert_eq!(url, format!("{}/v/w1", rig.server.url));
            assert_eq!(rig.server.count("POST", "/api/videos"), server_before + 1);
            assert_eq!(fake::lock(&rig.server_state).posts.len(), 1);
            assert_eq!(rig.google.requests().len(), google_before);
            assert_eq!(read(&project).phase, Phase::Shared);
        });
    }

    #[test]
    fn signed_out_or_conflicting_server_answers_stop_cleanly() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("signedout", "Signed out", 300_000);
            let deps = JobDeps {
                records: Arc::new(|_| Err(RecordError::SignedOut)),
                ..rig.deps()
            };
            let result = run_job(&deps, &project, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::ServerPending(error)) if error.code == "signed_out"),
                "{result:?}"
            );
            assert_eq!(read(&project).phase, Phase::SavingLink);

            fake::lock(&rig.server_state).fail_with = Some(401);
            let result = run_job(&rig.deps(), &project, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::ServerPending(error)) if error.code == "signed_out"),
                "{result:?}"
            );
            assert_eq!(fake::lock(&rig.delays).len(), 0);
        });
    }

    #[test]
    fn rendering_missing_and_locked_projects_do_not_upload() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let empty = rig.root.path().join("empty.cap");
            std::fs::create_dir_all(&empty).unwrap();
            let result = run_job(&rig.deps(), &empty, &Stop::default(), &no_progress()).await;
            assert!(matches!(&result, Err(JobError::Failed(error)) if error.code == "no_state"));

            let rendering = rig.project("rendering", "Rendering", 1_000);
            let mut state = read(&rendering);
            state.phase = Phase::Rendering;
            state::write(&rendering, &state).unwrap();
            let result = run_job(&rig.deps(), &rendering, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "render_interrupted")
            );
            assert_eq!(read(&rendering).phase, Phase::Failed);

            let missing = rig.project("missing", "Missing", 1_000);
            std::fs::remove_file(missing.join("output/result.mp4")).unwrap();
            let result = run_job(&rig.deps(), &missing, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "file_missing")
            );

            let locked = rig.project("locked", "Locked", 1_000);
            let _held = state::try_lock(&locked).unwrap();
            let result = run_job(&rig.deps(), &locked, &Stop::default(), &no_progress()).await;
            assert_eq!(result, Err(JobError::Busy));
            assert_eq!(read(&locked).phase, Phase::Queued);
            assert!(rig.upload_requests().is_empty());
        });
    }

    fn on_phase(
        stop: Arc<Stop>,
        reason: StopReason,
        phase: Phase,
    ) -> impl Fn(Progress) + Send + Sync {
        move |progress: Progress| {
            if progress.phase == phase {
                stop.request(reason);
            }
        }
    }

    #[test]
    fn network_down_for_a_while_waits_then_resumes_not_from_zero() {
        rt().block_on(async {
            let faults: Vec<_> = (2..=6).map(|put| (put, ChunkFault::Reset)).collect();
            let rig = Rig::start(script(&faults)).await;
            let project = rig.project("wifi", "Wi-Fi", TEST_SIZE);
            let phases = Arc::new(Mutex::new(Vec::new()));
            let record = {
                let phases = phases.clone();
                move |progress: Progress| fake::lock(&phases).push(progress.phase)
            };
            run_job(&rig.deps(), &project, &Stop::default(), &record)
                .await
                .unwrap();
            assert!(fake::lock(&phases).contains(&Phase::WaitingForNetwork));
            let ranges = data_ranges(&rig);
            assert!(ranges[0].starts_with("bytes 0-"), "{ranges:?}");
            assert!(
                ranges[1..]
                    .iter()
                    .all(|range| !range.starts_with("bytes 0-")),
                "restarted from zero: {ranges:?}"
            );
            let probe = RetryPolicy::FAST.network_probe;
            assert_eq!(
                fake::lock(&rig.delays).clone(),
                vec![
                    RetryPolicy::FAST.backoff(1),
                    RetryPolicy::FAST.backoff(2),
                    probe,
                    probe,
                    probe
                ]
            );
            let google = fake::lock(&rig.google_state);
            assert_eq!(google.sessions.len(), 1);
            assert_eq!(
                google.completed()[0].1,
                std::fs::read(project.join("output/result.mp4")).unwrap()
            );
            let saved = read(&project);
            assert_eq!(saved.phase, Phase::Shared);
            assert_eq!(saved.attempts, 0);
        });
    }

    #[test]
    fn cancel_while_waiting_for_network_pauses_and_keeps_the_session() {
        rt().block_on(async {
            let faults: Vec<_> = (2..=40).map(|put| (put, ChunkFault::Reset)).collect();
            let rig = Rig::start(script(&faults)).await;
            let project = rig.project("waitcancel", "Wait cancel", TEST_SIZE);
            let stop = Arc::new(Stop::default());
            let result = run_job(
                &rig.deps(),
                &project,
                &stop,
                &on_phase(stop.clone(), StopReason::User, Phase::WaitingForNetwork),
            )
            .await;
            assert_eq!(result, Err(JobError::Stopped(StopReason::User)));
            let paused = read(&project);
            assert_eq!(paused.phase, Phase::Paused);
            assert!(paused.youtube.session_url.is_some());
            assert_eq!(paused.youtube.bytes_confirmed, TEST_CHUNK);
            assert_eq!(paused.last_error.unwrap().code, "network");
            assert!(fake::lock(&rig.server_state).posts.is_empty());
        });
    }

    #[test]
    fn quit_while_waiting_for_network_resumes_by_itself() {
        rt().block_on(async {
            let faults: Vec<_> = (2..=4).map(|put| (put, ChunkFault::Reset)).collect();
            let rig = Rig::start(script(&faults)).await;
            let project = rig.project("waitquit", "Wait quit", TEST_SIZE);
            let stop = Arc::new(Stop::default());
            let result = run_job(
                &rig.deps(),
                &project,
                &stop,
                &on_phase(stop.clone(), StopReason::Shutdown, Phase::WaitingForNetwork),
            )
            .await;
            assert_eq!(result, Err(JobError::Stopped(StopReason::Shutdown)));
            assert_eq!(read(&project).phase, Phase::WaitingForNetwork);
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            assert_eq!(fake::lock(&rig.google_state).sessions.len(), 1);
            assert_eq!(read(&project).phase, Phase::Shared);
        });
    }

    #[test]
    fn stopping_while_the_link_is_saved_keeps_the_video() {
        rt().block_on(async {
            for reason in [StopReason::User, StopReason::Shutdown] {
                let rig = Rig::start(Script::default()).await;
                fake::lock(&rig.server_state).fail_with = Some(503);
                let project = rig.project("linkstop", "Link stop", 300_000);
                let stop = Arc::new(Stop::default());
                let result = run_job(
                    &rig.deps(),
                    &project,
                    &stop,
                    &on_phase(stop.clone(), reason, Phase::SavingLink),
                )
                .await;
                assert_eq!(result, Err(JobError::Stopped(reason)));
                let saved = read(&project);
                assert_eq!(saved.phase, Phase::SavingLink, "{reason:?}");
                assert_eq!(saved.youtube.video_id.as_deref(), Some("vid1"));

                fake::lock(&rig.server_state).fail_with = None;
                let before = rig.google.requests().len();
                run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                    .await
                    .unwrap();
                assert_eq!(rig.google.requests().len(), before);
                assert_eq!(fake::lock(&rig.server_state).posts.len(), 1);
            }
        });
    }

    #[test]
    fn a_recording_without_a_transcript_sends_no_transcript_field() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("silent", "Silent", 300_000);
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            let server = fake::lock(&rig.server_state);
            assert!(server.posts[0].get("transcriptSegments").is_none());
            assert!(server.posts[0].get("transcript").is_none());
        });
    }

    #[test]
    fn a_project_folder_with_non_english_letters_uploads() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("Réka 録画 видео", "Réka 録画", TEST_SIZE);
            let url = run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            assert_eq!(url, format!("{}/v/w1", rig.server.url));
            let saved = read(&project);
            assert_eq!(saved.file.unwrap().relative_path, "output/result.mp4");
            assert_eq!(
                fake::lock(&rig.google_state).completed()[0].1,
                std::fs::read(project.join("output/result.mp4")).unwrap()
            );
            assert_eq!(fake::lock(&rig.server_state).posts[0]["title"], "Réka 録画");
        });
    }

    #[test]
    fn an_escaping_file_path_in_the_state_never_uploads() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("escape", "Escape", 1_000);
            let mut planted = read(&project);
            if let Some(file) = planted.file.as_mut() {
                file.relative_path = "../../etc/passwd".into();
            }
            state::write(&project, &planted).unwrap();
            let result = run_job(&rig.deps(), &project, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "file_missing"),
                "{result:?}"
            );
            assert!(rig.google.requests().is_empty());
        });
    }

    #[test]
    fn an_empty_render_is_never_uploaded() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("empty", "Empty", 0);
            let result = run_job(&rig.deps(), &project, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "file_missing"),
                "{result:?}"
            );
            assert!(rig.google.requests().is_empty());
        });
    }

    #[test]
    fn final_chunk_response_lost_finds_the_video_without_a_second_upload() {
        rt().block_on(async {
            let rig = Rig::start(script(&[(5, ChunkFault::AcceptThenReset)])).await;
            let project = rig.project("lost", "Lost", TEST_SIZE);
            let url = run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            assert_eq!(url, format!("{}/v/w1", rig.server.url));
            {
                let google = fake::lock(&rig.google_state);
                assert_eq!(google.sessions.len(), 1);
                let completed = google.completed();
                assert_eq!(completed.len(), 1);
                assert_eq!(
                    completed[0].1,
                    std::fs::read(project.join("output/result.mp4")).unwrap()
                );
            }
            assert_eq!(rig.google.count("POST", "/upload/youtube/v3/videos"), 1);
            let requests = rig.upload_requests();
            assert_eq!(
                content_range(requests.last().unwrap()),
                format!("bytes */{TEST_SIZE}")
            );
            assert_eq!(data_ranges(&rig).len(), 5);
            assert_eq!(rig.server.count("POST", "/api/videos"), 1);
            assert_eq!(fake::lock(&rig.server_state).posts.len(), 1);
            let saved = read(&project);
            assert_eq!(saved.phase, Phase::Shared);
            assert_eq!(saved.youtube.video_id.as_deref(), Some("vid1"));
        });
    }

    #[test]
    fn file_rewritten_mid_upload_is_never_spliced() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("splice", "Splice", TEST_SIZE);
            let rewritten = std::sync::atomic::AtomicBool::new(false);
            let rewrite_once = |progress: Progress| {
                if progress.bytes >= TEST_CHUNK && !rewritten.swap(true, Ordering::AcqRel) {
                    rewrite(&project, 99, TEST_SIZE);
                }
            };
            let result = run_job(&rig.deps(), &project, &Stop::default(), &rewrite_once).await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "file_changed"),
                "{result:?}"
            );
            assert!(fake::lock(&rig.google_state).completed().is_empty());
            let failed = read(&project);
            assert_eq!(failed.phase, Phase::Failed);
            assert_eq!(failed.youtube.session_url, None);
            assert_eq!(failed.youtube.bytes_confirmed, 0);
            assert!(fake::lock(&rig.server_state).posts.is_empty());

            let mut queued = failed;
            queued.phase = Phase::Queued;
            state::write(&project, &queued).unwrap();
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            let google = fake::lock(&rig.google_state);
            assert_eq!(google.sessions.len(), 2);
            assert_eq!(
                google.completed(),
                vec![("vid2".to_string(), file_bytes(99, TEST_SIZE))]
            );
        });
    }

    #[test]
    fn a_file_that_shrinks_mid_upload_is_reported_as_changed() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("shrink", "Shrink", TEST_SIZE);
            let rewritten = std::sync::atomic::AtomicBool::new(false);
            let shrink_once = |progress: Progress| {
                if progress.bytes >= TEST_CHUNK && !rewritten.swap(true, Ordering::AcqRel) {
                    rewrite(&project, 7, TEST_CHUNK + 10);
                }
            };
            let result = run_job(&rig.deps(), &project, &Stop::default(), &shrink_once).await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "file_changed"),
                "{result:?}"
            );
            assert!(fake::lock(&rig.google_state).completed().is_empty());
        });
    }

    fn connected_deps(rig: &Rig, channel_id: &str) -> JobDeps {
        let fresh =
            crate::youtube::core_types::testing::harness(&rig.google.url, Some("refresh-saved"));
        let mut connection = crate::youtube::core_types::testing::connection();
        connection.channel_id = channel_id.to_string();
        connection.channel_title = format!("Channel {channel_id}");
        fresh.connections.save(&connection);
        rig.deps_with(Arc::new(fresh.env))
    }

    #[test]
    fn channel_switched_after_enqueue_never_records_the_old_channel() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("switch", "Switch", TEST_SIZE);
            let mut old = read(&project);
            old.youtube.channel_id = "UCold".into();
            old.youtube.channel_title = "Old".into();
            state::write(&project, &old).unwrap();
            let deps = connected_deps(&rig, fake::FAKE_CHANNEL_ID);
            let result = run_job(&deps, &project, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "channel_changed"),
                "{result:?}"
            );
            assert_eq!(rig.google.count("POST", "/upload/youtube/v3/videos"), 0);
            assert!(fake::lock(&rig.server_state).posts.is_empty());
            let failed = read(&project);
            assert_eq!(failed.phase, Phase::Failed);
            assert_eq!(failed.youtube.channel_id, "UCold");
        });
    }

    #[test]
    fn channel_switched_mid_upload_drops_the_old_session() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("midswitch", "Mid switch", TEST_SIZE);
            let stop = Arc::new(Stop::default());
            let result = run_job(
                &connected_deps(&rig, fake::FAKE_CHANNEL_ID),
                &project,
                &stop,
                &stop_after(stop.clone(), StopReason::Shutdown, TEST_CHUNK),
            )
            .await;
            assert_eq!(result, Err(JobError::Stopped(StopReason::Shutdown)));
            assert!(read(&project).youtube.session_url.is_some());
            let before = rig.upload_requests().len();

            let result = run_job(
                &connected_deps(&rig, "UCnew"),
                &project,
                &Stop::default(),
                &no_progress(),
            )
            .await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "channel_changed"),
                "{result:?}"
            );
            assert_eq!(rig.upload_requests().len(), before);
            let failed = read(&project);
            assert_eq!(failed.youtube.session_url, None);
            assert_eq!(failed.youtube.bytes_confirmed, 0);
            assert_eq!(failed.youtube.video_id, None);
        });
    }

    #[test]
    fn a_job_without_a_known_connection_keeps_the_stored_channel() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("noconn", "No connection", 300_000);
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            assert_eq!(
                fake::lock(&rig.server_state).posts[0]["channelId"],
                fake::FAKE_CHANNEL_ID
            );
        });
    }

    #[test]
    fn a_saving_link_job_ignores_a_later_channel_switch() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            fake::lock(&rig.server_state).fail_with = Some(503);
            let project = rig.project("linkonly", "Link only", 300_000);
            let deps = connected_deps(&rig, fake::FAKE_CHANNEL_ID);
            let result = run_job(&deps, &project, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(result, Err(JobError::ServerPending(_))),
                "{result:?}"
            );
            fake::lock(&rig.server_state).fail_with = None;
            let google_before = rig.google.requests().len();
            run_job(
                &connected_deps(&rig, "UCnew"),
                &project,
                &Stop::default(),
                &no_progress(),
            )
            .await
            .unwrap();
            assert_eq!(rig.google.requests().len(), google_before);
            let posts = fake::lock(&rig.server_state).posts.clone();
            assert_eq!(posts.last().unwrap()["channelId"], fake::FAKE_CHANNEL_ID);
        });
    }

    #[test]
    fn paused_or_failed_state_is_not_uploaded() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let paused = rig.project("paused", "Paused", TEST_SIZE);
            let mut state = read(&paused);
            state.phase = Phase::Paused;
            state::write(&paused, &state).unwrap();
            let result = run_job(&rig.deps(), &paused, &Stop::default(), &no_progress()).await;
            assert_eq!(result, Err(JobError::Stopped(StopReason::User)));
            assert_eq!(read(&paused).phase, Phase::Paused);

            let failed = rig.project("failed", "Failed", TEST_SIZE);
            let mut state = read(&failed);
            state.fail(StoredError::new("quota_exceeded", "quota"));
            state::write(&failed, &state).unwrap();
            let result = run_job(&rig.deps(), &failed, &Stop::default(), &no_progress()).await;
            assert!(
                matches!(&result, Err(JobError::Failed(error)) if error.code == "quota_exceeded"),
                "{result:?}"
            );
            let after = read(&failed);
            assert_eq!(after.phase, Phase::Failed);
            assert_eq!(after.last_error.unwrap().code, "quota_exceeded");

            assert_eq!(rig.google.count("POST", "/upload/youtube/v3/videos"), 0);
            assert!(rig.upload_requests().is_empty());
            assert!(fake::lock(&rig.server_state).posts.is_empty());
        });
    }

    #[test]
    fn a_failed_state_with_a_video_still_saves_its_link_only_after_retry() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("failedlink", "Failed link", 300_000);
            let mut state = read(&project);
            state.youtube.video_id = Some("vidX".into());
            state.fail(StoredError::new("conflict", "taken"));
            state::write(&project, &state).unwrap();
            let result = run_job(&rig.deps(), &project, &Stop::default(), &no_progress()).await;
            assert!(matches!(result, Err(JobError::Failed(_))), "{result:?}");
            assert!(fake::lock(&rig.server_state).posts.is_empty());
            assert!(rig.google.requests().is_empty());
        });
    }

    #[test]
    fn foreign_session_url_is_dropped_and_never_gets_a_token() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let foreign =
                crate::loom_mock::MockHttp::start(|_| crate::loom_mock::Reply::status(308)).await;
            let project = rig.project("planted", "Planted", TEST_SIZE);
            let mut planted = read(&project);
            planted.phase = Phase::Uploading;
            planted.youtube.session_url = Some(format!("{}/upload/session/1", foreign.url));
            planted.youtube.session_started_at = Some(1);
            planted.youtube.bytes_confirmed = TEST_CHUNK;
            state::write(&project, &planted).unwrap();
            run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                .await
                .unwrap();
            assert!(foreign.requests().is_empty(), "{:?}", foreign.requests());
            let google = fake::lock(&rig.google_state);
            assert_eq!(google.sessions.len(), 1);
            assert_eq!(
                google.completed()[0].1,
                std::fs::read(project.join("output/result.mp4")).unwrap()
            );
        });
    }

    #[test]
    fn non_https_or_other_host_sessions_are_dropped_before_any_request() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            for (index, session) in [
                "https://attacker.example/upload/session/1".to_string(),
                "file:///etc/passwd".to_string(),
                format!("{}@evil.example/upload/session/1", rig.google.url),
                "not a url".to_string(),
            ]
            .into_iter()
            .enumerate()
            {
                let project = rig.project(&format!("bad{index}"), "Bad", 300_000);
                let mut planted = read(&project);
                planted.phase = Phase::Uploading;
                planted.youtube.session_url = Some(session.clone());
                state::write(&project, &planted).unwrap();
                run_job(&rig.deps(), &project, &Stop::default(), &no_progress())
                    .await
                    .unwrap_or_else(|error| panic!("{session}: {error:?}"));
                let saved = read(&project);
                assert_eq!(saved.phase, Phase::Shared, "{session}");
                assert_ne!(saved.youtube.session_url.as_deref(), Some(session.as_str()));
            }
            assert_eq!(fake::lock(&rig.google_state).sessions.len(), 4);
        });
    }
}
