use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use cap_export::mp4::ExportCompression;
use cap_project::RecordingMeta;
use tokio::sync::watch;

use super::{
    core_types::Connection,
    job::{
        CHUNK_SIZE, JobDeps, JobError, Progress, RetryPolicy, Stop, StopReason, run_job,
        tokio_sleep,
    },
    record::{RecordApi, RecordError, TranscriptSegment},
    state::{self, LoomUpload, Origin, Phase, ServerPart, StoredError},
    status,
};
use crate::i18n::tr;

pub(crate) const SHARE_FPS: u32 = 30;
pub(crate) const SHARE_SIZE: (u32, u32) = (1920, 1080);
pub(crate) const SHARE_COMPRESSION: ExportCompression = ExportCompression::Web;
const RECONCILE_EVERY: Duration = Duration::from_secs(60);
const SERVER_RETRY_EVERY: Duration = Duration::from_secs(5 * 60);
const SHUTDOWN_WAIT: Duration = Duration::from_secs(2);
const REFRESH_DEBOUNCE: Duration = Duration::from_millis(500);

pub(crate) type DepsFactory =
    Arc<dyn Fn(&LoomUpload) -> Result<Arc<JobDeps>, StoredError> + Send + Sync>;
type DirsFn = Arc<dyn Fn() -> Vec<PathBuf> + Send + Sync>;

struct Running {
    stop: Arc<Stop>,
    uploads: bool,
    handle: Option<tokio::task::JoinHandle<()>>,
}

pub(crate) struct Manager {
    deps: DepsFactory,
    dirs: DirsFn,
    server_retry: Duration,
    busy_retry: Duration,
    running: Mutex<HashMap<PathBuf, Running>>,
    busy: Mutex<HashMap<PathBuf, Instant>>,
    progress: Mutex<HashMap<PathBuf, watch::Sender<Option<Progress>>>>,
    server_tries: Mutex<HashMap<PathBuf, Instant>>,
    renders: Mutex<HashMap<PathBuf, Arc<AtomicBool>>>,
    wake: tokio::sync::Notify,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RetryRoute {
    Queued,
    Render,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

fn key(project: &Path) -> PathBuf {
    project
        .canonicalize()
        .unwrap_or_else(|_| project.to_path_buf())
}

fn read_existing(project: &Path) -> Result<LoomUpload, String> {
    state::read(project)?.ok_or_else(|| tr::loom::share::error::no_share().to_string())
}

impl Manager {
    pub(crate) fn new(
        deps: DepsFactory,
        dirs: DirsFn,
        server_retry: Duration,
        busy_retry: Duration,
    ) -> Arc<Self> {
        Arc::new(Self {
            deps,
            dirs,
            server_retry,
            busy_retry,
            running: Mutex::default(),
            busy: Mutex::default(),
            progress: Mutex::default(),
            server_tries: Mutex::default(),
            renders: Mutex::default(),
            wake: tokio::sync::Notify::new(),
        })
    }

    fn sender(&self, project: &Path) -> watch::Sender<Option<Progress>> {
        lock(&self.progress)
            .entry(key(project))
            .or_insert_with(|| watch::channel(None).0)
            .clone()
    }

    pub(crate) fn snapshot(&self, project: &Path) -> Option<Progress> {
        lock(&self.progress)
            .get(&key(project))
            .and_then(|sender| sender.borrow().clone())
    }

    #[cfg(test)]
    pub(crate) fn subscribe(&self, project: &Path) -> watch::Receiver<Option<Progress>> {
        self.sender(project).subscribe()
    }

    #[cfg(test)]
    pub(crate) fn is_running(&self, project: &Path) -> bool {
        lock(&self.running).contains_key(&key(project))
    }

    pub(crate) async fn run(self: Arc<Self>) {
        loop {
            let dirs = (self.dirs)();
            self.reconcile_in(&dirs);
            tokio::select! {
                () = self.wake.notified() => {}
                () = tokio::time::sleep(RECONCILE_EVERY) => {}
            }
        }
    }

    pub(crate) fn wake(&self) {
        self.wake.notify_one();
    }

    pub(crate) fn retry_links_now(&self) {
        lock(&self.server_tries).clear();
        self.wake();
    }

    pub(crate) fn reconcile_in(self: &Arc<Self>, dirs: &[PathBuf]) {
        let mut uploads = Vec::new();
        for project in projects_in(dirs) {
            let project_key = key(&project);
            if lock(&self.running).contains_key(&project_key) || self.held_elsewhere(&project_key) {
                continue;
            }
            let Ok(Some(mut upload)) = state::read(&project) else {
                continue;
            };
            match upload.phase {
                Phase::Rendering if !lock(&self.renders).contains_key(&project_key) => {
                    upload.fail(StoredError::new(
                        "render_interrupted",
                        "The render stopped before it finished",
                    ));
                    let _ = state::write(&project, &upload);
                }
                Phase::Queued | Phase::Uploading | Phase::WaitingForNetwork => {
                    uploads.push((upload.queued_at, project));
                }
                Phase::SavingLink => {
                    let due = lock(&self.server_tries)
                        .get(&project_key)
                        .is_none_or(|tried| tried.elapsed() >= self.server_retry);
                    if due {
                        self.spawn(&project, &upload, false);
                    }
                }
                _ => {}
            }
        }
        if lock(&self.running).values().any(|running| running.uploads) {
            return;
        }
        uploads.sort();
        if let Some((_, project)) = uploads.into_iter().next()
            && let Ok(Some(upload)) = state::read(&project)
        {
            self.spawn(&project, &upload, true);
        }
    }

    fn held_elsewhere(&self, project_key: &Path) -> bool {
        let mut busy = lock(&self.busy);
        match busy.get(project_key) {
            Some(since) if since.elapsed() < self.busy_retry => true,
            Some(_) => {
                busy.remove(project_key);
                false
            }
            None => false,
        }
    }

    fn spawn(self: &Arc<Self>, project: &Path, upload: &LoomUpload, uploads: bool) {
        let project_key = key(project);
        let deps = match (self.deps)(upload) {
            Ok(deps) => deps,
            Err(error) => {
                if uploads {
                    let mut failed = upload.clone();
                    failed.fail(error);
                    let _ = state::write(project, &failed);
                } else {
                    lock(&self.server_tries).insert(project_key, Instant::now());
                }
                return;
            }
        };
        let stop = Arc::new(Stop::default());
        let sender = self.sender(project);
        let manager = self.clone();
        let job_project = project.to_path_buf();
        let job_stop = stop.clone();
        let mut running = lock(&self.running);
        let handle = tokio::spawn(async move {
            let report = move |progress: Progress| {
                sender.send_replace(Some(progress));
            };
            let result = run_job(&deps, &job_project, &job_stop, &report).await;
            manager.finished(&job_project, &result);
        });
        running.insert(
            project_key,
            Running {
                stop,
                uploads,
                handle: Some(handle),
            },
        );
    }

    fn finished(&self, project: &Path, result: &Result<String, JobError>) {
        let project_key = key(project);
        lock(&self.running).remove(&project_key);
        if let Some(sender) = lock(&self.progress).get(&project_key) {
            sender.send_replace(None);
        }
        if matches!(result, Err(JobError::Busy)) {
            lock(&self.busy).insert(project_key, Instant::now());
            return;
        }
        lock(&self.busy).remove(&project_key);
        match result {
            Err(JobError::ServerPending(_)) => {
                lock(&self.server_tries).insert(project_key.clone(), Instant::now());
            }
            _ => {
                lock(&self.server_tries).remove(&project_key);
            }
        }
        state::CHANGED.notify_one();
        self.wake();
    }

    pub(crate) async fn shutdown(&self) {
        let handles: Vec<_> = lock(&self.running)
            .values_mut()
            .filter_map(|running| {
                running.stop.request(StopReason::Shutdown);
                running.handle.take()
            })
            .collect();
        for flag in lock(&self.renders).values() {
            flag.store(true, Ordering::Release);
        }
        let _ = tokio::time::timeout(SHUTDOWN_WAIT, futures_util::future::join_all(handles)).await;
    }

    pub(crate) fn begin_render(
        &self,
        project: &Path,
        upload: &LoomUpload,
        cancel: Arc<AtomicBool>,
    ) -> Result<(), String> {
        if upload.server.owner_id.trim().is_empty() || upload.server.server_url.trim().is_empty() {
            return Err(tr::editor::export::sign_in_required().to_string());
        }
        let project_key = key(project);
        {
            let mut renders = lock(&self.renders);
            if renders.contains_key(&project_key) || lock(&self.running).contains_key(&project_key)
            {
                return Err(tr::loom::share::error::busy().to_string());
            }
            if let Ok(Some(existing)) = state::read(project)
                && !can_render_again(&existing)
            {
                return Err(tr::loom::share::error::already_shared().to_string());
            }
            renders.insert(project_key.clone(), cancel);
        }
        if let Err(error) = state::write(project, upload) {
            lock(&self.renders).remove(&project_key);
            return Err(error);
        }
        lock(&self.server_tries).remove(&project_key);
        self.render_progress(project, 0, 0);
        Ok(())
    }

    pub(crate) fn render_cancelled(&self, project: &Path) -> Result<(), String> {
        lock(&self.renders).remove(&key(project));
        self.sender(project).send_replace(None);
        state::remove(project)
    }

    pub(crate) fn is_active(&self, project: &Path) -> bool {
        let project_key = key(project);
        lock(&self.running).contains_key(&project_key)
            || lock(&self.renders).contains_key(&project_key)
    }

    pub(crate) fn render_progress(&self, project: &Path, rendered: u32, total: u32) {
        self.sender(project).send_replace(Some(Progress {
            phase: Phase::Rendering,
            bytes: u64::from(rendered),
            total: u64::from(total),
        }));
    }

    pub(crate) fn render_failed(&self, project: &Path, error: StoredError) -> Result<(), String> {
        lock(&self.renders).remove(&key(project));
        self.sender(project).send_replace(None);
        let mut upload = read_existing(project)?;
        upload.fail(error);
        state::write(project, &upload)
    }

    pub(crate) fn enqueue(
        &self,
        project: &Path,
        output: &Path,
        duration_sec: Option<f64>,
        recorded_at: Option<String>,
    ) -> Result<(), String> {
        lock(&self.renders).remove(&key(project));
        self.sender(project).send_replace(None);
        let mut upload = read_existing(project)?;
        upload.file = Some(state::file_identity(output, project)?);
        upload.duration_sec = duration_sec;
        upload.recorded_at = recorded_at;
        upload.drop_session();
        upload.youtube.video_id = None;
        upload.phase = Phase::Queued;
        upload.attempts = 0;
        upload.last_error = None;
        upload.queued_at = state::now_millis();
        state::write(project, &upload)?;
        self.wake();
        Ok(())
    }

    pub(crate) fn holds_output(&self, project: &Path) -> bool {
        self.is_active(project)
            || state::read(project).ok().flatten().is_some_and(|upload| {
                matches!(
                    upload.phase,
                    Phase::Queued | Phase::Uploading | Phase::WaitingForNetwork | Phase::Paused
                )
            })
    }

    pub(crate) fn retry(
        &self,
        project: &Path,
        channel: Option<&Connection>,
    ) -> Result<RetryRoute, String> {
        let mut upload = read_existing(project)?;
        if !matches!(upload.phase, Phase::Failed | Phase::Paused) {
            return Ok(RetryRoute::Queued);
        }
        let needs_render = upload.file.is_none()
            || upload.last_error.as_ref().is_some_and(|error| {
                error.code.starts_with("render_")
                    || matches!(
                        error.code.as_str(),
                        "file_missing" | "file_changed" | "disk_space"
                    )
            });
        if needs_render && upload.youtube.video_id.is_none() {
            return Ok(RetryRoute::Render);
        }
        if let Some(channel) = channel
            && upload.youtube.video_id.is_none()
            && channel.channel_id != upload.youtube.channel_id
        {
            upload.youtube.channel_id = channel.channel_id.clone();
            upload.youtube.channel_title = channel.channel_title.clone();
            upload.drop_session();
        }
        upload.phase = if upload.youtube.video_id.is_some() {
            Phase::SavingLink
        } else {
            Phase::Queued
        };
        upload.attempts = 0;
        upload.last_error = None;
        upload.queued_at = state::now_millis();
        lock(&self.server_tries).remove(&key(project));
        state::write(project, &upload)?;
        self.wake();
        Ok(RetryRoute::Queued)
    }

    pub(crate) fn cancel(&self, project: &Path) -> Result<(), String> {
        if let Some(running) = lock(&self.running).get(&key(project)) {
            running.stop.request(StopReason::User);
            return Ok(());
        }
        if let Some(flag) = lock(&self.renders).get(&key(project)) {
            flag.store(true, Ordering::Release);
            return Ok(());
        }
        let mut upload = read_existing(project)?;
        if matches!(
            upload.phase,
            Phase::Queued | Phase::Uploading | Phase::WaitingForNetwork
        ) {
            upload.phase = Phase::Paused;
            state::write(project, &upload)?;
        }
        Ok(())
    }
}

fn can_render_again(existing: &LoomUpload) -> bool {
    existing.youtube.video_id.is_none()
        && matches!(
            existing.phase,
            Phase::Failed | Phase::Paused | Phase::Rendering
        )
}

fn projects_in(dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let mut projects = Vec::new();
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.join(state::STATE_FILE).is_file() && seen.insert(key(&path)) {
                projects.push(path);
            }
        }
    }
    projects
}

pub(crate) fn manager() -> &'static Arc<Manager> {
    static LIVE: OnceLock<Arc<Manager>> = OnceLock::new();
    LIVE.get_or_init(|| {
        Manager::new(
            Arc::new(live_deps),
            Arc::new(crate::library::known_recordings_dirs),
            SERVER_RETRY_EVERY,
            RECONCILE_EVERY,
        )
    })
}

fn live_deps(upload: &LoomUpload) -> Result<Arc<JobDeps>, StoredError> {
    let youtube = status::live_env()
        .map_err(|error| StoredError::new(error.code(), "YouTube is not available"))?;
    if upload.youtube.video_id.is_none() && !status::connected() {
        return Err(StoredError::new(
            "youtube_not_connected",
            "YouTube is not connected",
        ));
    }
    Ok(Arc::new(JobDeps {
        youtube,
        records: Arc::new(live_records),
        transcript: Arc::new(live_transcript),
        policy: RetryPolicy::LIVE,
        chunk_size: CHUNK_SIZE,
        sleep: tokio_sleep(),
    }))
}

fn live_records(server: &ServerPart) -> Result<RecordApi, RecordError> {
    let snapshot = crate::store::auth_snapshot();
    let user_id = crate::store::store_section("auth")
        .get("user_id")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string);
    records_for(
        server,
        &snapshot.server_url,
        snapshot.token.as_deref(),
        user_id.as_deref(),
    )
}

fn same_server(left: &str, right: &str) -> bool {
    left.trim().trim_end_matches('/') == right.trim().trim_end_matches('/')
}

pub(crate) fn records_for(
    server: &ServerPart,
    current_server: &str,
    token: Option<&str>,
    user_id: Option<&str>,
) -> Result<RecordApi, RecordError> {
    let token = token
        .filter(|token| !token.is_empty())
        .ok_or(RecordError::SignedOut)?;
    if !same_server(&server.server_url, current_server) || user_id != Some(server.owner_id.as_str())
    {
        return Err(RecordError::SignedOut);
    }
    Ok(RecordApi::new(&server.server_url, token))
}

fn live_transcript(project: &Path) -> Option<Vec<TranscriptSegment>> {
    loom_core::transcript::share_segments_for_project(project)
}

pub(crate) fn has_transcript(project: &Path) -> bool {
    live_transcript(project).is_some()
}

pub(crate) fn snapshot(project: &Path) -> Option<Progress> {
    manager().snapshot(project)
}

pub(crate) fn begin_render(
    project: &Path,
    origin: Origin,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    let connection = status::connection()
        .filter(|connection| !connection.needs_reconnect)
        .ok_or_else(|| tr::loom::youtube::error::not_connected().to_string())?;
    let title = RecordingMeta::load_for_project(project)
        .map(|meta| meta.pretty_name)
        .unwrap_or_default();
    let snapshot = crate::store::auth_snapshot();
    let owner = crate::store::store_section("auth")
        .get("user_id")
        .and_then(serde_json::Value::as_str)
        .filter(|owner| !owner.trim().is_empty() && snapshot.signed_in())
        .ok_or_else(|| tr::editor::export::sign_in_required().to_string())?
        .to_string();
    let upload = LoomUpload::rendering(
        origin,
        &title,
        &connection.channel_id,
        &connection.channel_title,
        &snapshot.server_url,
        &owner,
    );
    manager().begin_render(project, &upload, cancel)
}

pub(crate) fn render_cancelled(project: &Path) -> Result<(), String> {
    manager().render_cancelled(project)
}

pub(crate) fn is_active(project: &Path) -> bool {
    manager().is_active(project)
}

pub(crate) fn render_progress(project: &Path, rendered: u32, total: u32) {
    manager().render_progress(project, rendered, total);
}

pub(crate) fn render_failed(project: &Path, error: &str) -> Result<(), String> {
    let code = if cap_utils::export_resources::is_resource_stop(error) {
        "disk_space"
    } else {
        "render_failed"
    };
    manager().render_failed(project, StoredError::new(code, error))
}

pub(crate) fn enqueue(project: &Path) -> Result<(), String> {
    let meta = RecordingMeta::load_for_project(project).map_err(|error| error.to_string())?;
    let output = meta.output_path();
    let duration =
        status::probe_duration_secs(&output).or_else(|| status::recording_length_secs(project));
    let recorded_at = std::fs::metadata(project.join("recording-meta.json"))
        .and_then(|metadata| metadata.created().or_else(|_| metadata.modified()))
        .ok()
        .map(|time| {
            chrono::DateTime::<chrono::Utc>::from(time)
                .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        });
    manager().enqueue(project, &output, duration, recorded_at)
}

pub(crate) async fn share_from_library(project: PathBuf) -> Result<(), String> {
    let cancel = Arc::new(AtomicBool::new(false));
    begin_render(&project, Origin::Library, cancel.clone())?;
    match render_in_background(&project, cancel).await {
        Ok(()) => enqueue(&project),
        Err(error) => {
            let _ = render_failed(&project, &error);
            Err(error)
        }
    }
}

async fn render_in_background(project: &Path, cancel: Arc<AtomicBool>) -> Result<(), String> {
    use cap_utils::export_resources::{DiskBudget, ExportResources};

    let config =
        cap_project::ProjectConfiguration::load(project).map_err(|error| error.to_string())?;
    let meta = RecordingMeta::load_for_project(project).map_err(|error| error.to_string())?;
    let output = meta.output_path();
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let resources = ExportResources::new(vec![DiskBudget {
        path: output.clone(),
        description: "your recording drive",
        estimated_bytes: 0,
    }]);
    resources.check().await?;
    let (progress_tx, progress_rx) = flume::unbounded::<(u32, u32)>();
    let progress_project = project.to_path_buf();
    let forward = tokio::spawn(async move {
        while let Ok((rendered, total)) = progress_rx.recv_async().await {
            render_progress(&progress_project, rendered, total);
        }
    });
    let stopped = cancel.clone();
    let result = resources
        .supervise(
            crate::editor_export::run_export(
                project.to_path_buf(),
                config,
                crate::editor_export::ExportFormatKind::Mp4,
                false,
                SHARE_FPS,
                SHARE_SIZE.0,
                SHARE_SIZE.1,
                SHARE_COMPRESSION,
                None,
                None,
                false,
                false,
                false,
                Some(output),
                progress_tx,
                cancel,
            ),
            move || stopped.store(true, Ordering::Release),
        )
        .await;
    let _ = forward.await;
    result.map(|_| ())
}

pub(crate) fn retry(project: &Path) -> Result<RetryRoute, String> {
    manager().retry(project, status::connection().as_ref())
}

pub(crate) fn holds_output(project: &Path) -> bool {
    manager().holds_output(project)
}

pub(crate) fn cancel(project: &Path) -> Result<(), String> {
    manager().cancel(project)
}

pub(crate) fn retry_links_now() {
    manager().retry_links_now();
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LibraryShareRoute {
    Background,
    Editor,
}

pub(crate) fn library_share_route(has_transcript: bool, has_model: bool) -> LibraryShareRoute {
    if !has_transcript && has_model {
        LibraryShareRoute::Editor
    } else {
        LibraryShareRoute::Background
    }
}

fn editor_shares() -> MutexGuard<'static, HashSet<PathBuf>> {
    static EDITOR_SHARE: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    lock(EDITOR_SHARE.get_or_init(Mutex::default))
}

pub(crate) fn request_editor_share(project: &Path) {
    editor_shares().insert(key(project));
}

pub(crate) fn take_editor_share(project: &Path) -> bool {
    editor_shares().remove(&key(project))
}

struct ManagerRuntime {
    _refresh: gpui::Task<()>,
}

impl gpui::Global for ManagerRuntime {}

pub(crate) fn init(cx: &mut gpui::App) {
    gpui_tokio::Tokio::spawn(cx, manager().clone().run()).detach();
    let refresh = cx.spawn(async move |cx| {
        loop {
            state::CHANGED.notified().await;
            cx.background_executor().timer(REFRESH_DEBOUNCE).await;
            cx.update(|cx| {
                let windows = cx.global::<crate::app_windows::AppWindows>();
                let main = windows.main;
                let settings = windows.settings;
                let _ = main.update(cx, |view, window, cx| view.refresh_open_library(window, cx));
                if let Some(settings) = settings {
                    let _ =
                        settings.update(cx, |view, window, cx| view.refresh_recordings(window, cx));
                }
            });
        }
    });
    cx.set_global(ManagerRuntime { _refresh: refresh });
    cx.on_app_quit(|cx| {
        let shutdown = gpui_tokio::Tokio::spawn(cx, async { manager().shutdown().await });
        async move {
            if let Err(error) = shutdown.await {
                tracing::error!(%error, "YouTube upload shutdown failed");
            }
        }
    })
    .detach();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        loom_mock::rt,
        youtube::{
            fake::{self, Script},
            job::testing::{Rig, TEST_CHUNK, TEST_SIZE, deps_at, read},
            status::ShareStatus,
        },
    };

    fn manager_for(rig: &Rig) -> Arc<Manager> {
        let google = rig.google.url.clone();
        let server = rig.server.url.clone();
        let dirs = vec![rig.root.path().to_path_buf()];
        Manager::new(
            Arc::new(move |_| Ok(Arc::new(deps_at(&google, &server)))),
            Arc::new(move || dirs.clone()),
            Duration::ZERO,
            Duration::ZERO,
        )
    }

    fn dirs(rig: &Rig) -> Vec<PathBuf> {
        vec![rig.root.path().to_path_buf()]
    }

    async fn settle(manager: &Arc<Manager>) {
        let handles: Vec<_> = lock(&manager.running)
            .values_mut()
            .filter_map(|running| running.handle.take())
            .collect();
        for handle in handles {
            handle.await.unwrap();
        }
    }

    async fn drain(manager: &Arc<Manager>, dirs: &[PathBuf]) {
        for _ in 0..50 {
            manager.reconcile_in(dirs);
            if lock(&manager.running).is_empty() {
                return;
            }
            settle(manager).await;
        }
        panic!("the manager never went idle");
    }

    async fn wait_for_bytes(receiver: &mut watch::Receiver<Option<Progress>>, bytes: u64) {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                if receiver
                    .borrow_and_update()
                    .as_ref()
                    .is_some_and(|progress| progress.bytes >= bytes)
                {
                    return;
                }
                receiver.changed().await.unwrap();
            }
        })
        .await
        .unwrap();
    }

    fn output(project: &Path) -> Vec<u8> {
        std::fs::read(project.join("output/result.mp4")).unwrap()
    }

    #[test]
    fn second_share_waits_in_queue() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let first = rig.project("first", "First", TEST_SIZE);
            let second = rig.project("second", "Second", TEST_SIZE + 999);
            let mut later = read(&second);
            later.queued_at = read(&first).queued_at + 1;
            state::write(&second, &later).unwrap();
            let manager = manager_for(&rig);
            manager.reconcile_in(&dirs(&rig));
            assert!(manager.is_running(&first));
            assert!(!manager.is_running(&second));
            manager.reconcile_in(&dirs(&rig));
            assert!(!manager.is_running(&second));
            assert_eq!(read(&second).phase, Phase::Queued);
            drain(&manager, &dirs(&rig)).await;
            let google = fake::lock(&rig.google_state);
            assert_eq!(google.sessions.len(), 2);
            assert_eq!(google.sessions[0].declared_size, Some(TEST_SIZE));
            assert_eq!(google.sessions[1].declared_size, Some(TEST_SIZE + 999));
            assert_eq!(read(&first).phase, Phase::Shared);
            assert_eq!(read(&second).phase, Phase::Shared);
        });
    }

    #[test]
    fn two_uploads_interrupted_both_resume_without_mixing_links() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let one = rig.project("one", "One", TEST_SIZE);
            let two = rig.project("two", "Two", TEST_SIZE + 4_321);
            let mut later = read(&two);
            later.queued_at = read(&one).queued_at + 1;
            state::write(&two, &later).unwrap();

            let before_quit = manager_for(&rig);
            let mut progress = before_quit.subscribe(&one);
            before_quit.reconcile_in(&dirs(&rig));
            wait_for_bytes(&mut progress, 2 * TEST_CHUNK).await;
            before_quit.shutdown().await;
            assert_eq!(read(&one).phase, Phase::Uploading);
            assert_eq!(read(&two).phase, Phase::Queued);
            assert!(lock(&before_quit.running).is_empty());

            let relaunched = manager_for(&rig);
            drain(&relaunched, &dirs(&rig)).await;
            let one_state = read(&one);
            let two_state = read(&two);
            assert_eq!(one_state.phase, Phase::Shared);
            assert_eq!(two_state.phase, Phase::Shared);
            assert_ne!(one_state.youtube.video_id, two_state.youtube.video_id);
            assert_ne!(one_state.server.watch_id, two_state.server.watch_id);
            assert_eq!(rig.google.count("POST", "/upload/youtube/v3/videos"), 2);
            let completed = fake::lock(&rig.google_state).completed();
            for (project, upload) in [(&one, &one_state), (&two, &two_state)] {
                let id = upload.youtube.video_id.clone().unwrap();
                let bytes = &completed.iter().find(|(video, _)| *video == id).unwrap().1;
                assert_eq!(bytes, &output(project));
                let sharing = RecordingMeta::load_for_project(project)
                    .unwrap()
                    .sharing
                    .unwrap();
                assert_eq!(Some(sharing.link), upload.server.watch_url);
                let records = fake::lock(&rig.server_state).records.clone();
                assert!(records.contains(&(id, upload.server.watch_id.clone().unwrap())));
            }
        });
    }

    #[test]
    fn cancel_pauses_and_retry_continues() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("pause", "Pause", TEST_SIZE);
            let manager = manager_for(&rig);
            let mut progress = manager.subscribe(&project);
            manager.reconcile_in(&dirs(&rig));
            wait_for_bytes(&mut progress, TEST_CHUNK).await;
            manager.cancel(&project).unwrap();
            settle(&manager).await;
            let paused = read(&project);
            assert_eq!(paused.phase, Phase::Paused);
            let status = ShareStatus::from_state(&paused, None, None);
            assert!(matches!(status, ShareStatus::Paused { .. }), "{status:?}");
            assert!(status.can_retry() && !status.can_cancel());
            manager.reconcile_in(&dirs(&rig));
            assert!(!manager.is_running(&project));

            assert_eq!(manager.retry(&project, None), Ok(RetryRoute::Queued));
            drain(&manager, &dirs(&rig)).await;
            assert_eq!(read(&project).phase, Phase::Shared);
            assert_eq!(rig.google.count("POST", "/upload/youtube/v3/videos"), 1);
            assert!(rig.google.body_bytes("PUT", "/upload/session/") < TEST_SIZE + TEST_CHUNK);
            assert_eq!(
                fake::lock(&rig.google_state).completed()[0].1,
                output(&project)
            );
        });
    }

    #[test]
    fn cancel_without_a_job_pauses_a_queued_share() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("idle", "Idle", 1_000);
            let manager = manager_for(&rig);
            manager.cancel(&project).unwrap();
            assert_eq!(read(&project).phase, Phase::Paused);
            manager.reconcile_in(&dirs(&rig));
            assert!(!manager.is_running(&project));
        });
    }

    #[test]
    fn saving_link_is_retried_without_youtube() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            fake::lock(&rig.server_state).fail_with = Some(503);
            let project = rig.project("later", "Later", 1_000);
            let google = rig.google.url.clone();
            let server = rig.server.url.clone();
            let manager = Manager::new(
                Arc::new(move |_| Ok(Arc::new(deps_at(&google, &server)))),
                Arc::new(Vec::new),
                Duration::from_secs(3600),
                Duration::ZERO,
            );
            manager.reconcile_in(&dirs(&rig));
            settle(&manager).await;
            assert_eq!(read(&project).phase, Phase::SavingLink);
            fake::lock(&rig.server_state).fail_with = None;
            manager.reconcile_in(&dirs(&rig));
            assert!(!manager.is_running(&project), "retried before the interval");
            let google_requests = rig.google.requests().len();

            let relaunched = manager_for(&rig);
            drain(&relaunched, &dirs(&rig)).await;
            assert_eq!(read(&project).phase, Phase::Shared);
            assert_eq!(rig.google.requests().len(), google_requests);
            assert_eq!(fake::lock(&rig.server_state).posts.len(), 1);
        });
    }

    #[test]
    fn a_share_run_never_logs_tokens_the_key_the_session_url_or_the_transcript() {
        let (logs, _guard) = crate::loom_mock::LogCapture::start();
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            fake::lock(&rig.server_state).fail_with = Some(503);
            let project = rig.project("logged", "Logged", TEST_SIZE);
            let google = rig.google.url.clone();
            let server = rig.server.url.clone();
            let manager = Manager::new(
                Arc::new(move |_| {
                    let mut deps = deps_at(&google, &server);
                    deps.transcript = Arc::new(|_| {
                        Some(vec![loom_core::youtube::record::TranscriptSegment {
                            start_sec: 0.0,
                            end_sec: 2.0,
                            text: "Quarterly numbers stay private".into(),
                        }])
                    });
                    Ok(Arc::new(deps))
                }),
                Arc::new(Vec::new),
                Duration::ZERO,
                Duration::ZERO,
            );
            manager.reconcile_in(&dirs(&rig));
            settle(&manager).await;
            assert_eq!(read(&project).phase, Phase::SavingLink);
            fake::lock(&rig.server_state).fail_with = None;
            drain(&manager, &dirs(&rig)).await;
            assert_eq!(read(&project).phase, Phase::Shared);
            manager.shutdown().await;

            let posted = fake::lock(&rig.server_state).posts.clone();
            assert!(
                posted
                    .iter()
                    .any(|post| post.to_string().contains("Quarterly numbers stay private")),
                "{posted:?}"
            );
            let google = fake::lock(&rig.google_state);
            let mut secrets = google.access_tokens.clone();
            secrets.push("refresh-saved".into());
            secrets.push(loom_core::youtube::job::testing::API_KEY.into());
            secrets.push(format!("{}/upload/session/", rig.google.url));
            secrets.push("Quarterly numbers stay private".into());
            assert!(!google.access_tokens.is_empty());
            logs.assert_never_logged(&secrets);
        });
    }

    #[test]
    fn retry_links_now_skips_the_server_retry_interval() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            fake::lock(&rig.server_state).fail_with = Some(503);
            let project = rig.project("signin", "Sign in", 1_000);
            let google = rig.google.url.clone();
            let server = rig.server.url.clone();
            let manager = Manager::new(
                Arc::new(move |_| Ok(Arc::new(deps_at(&google, &server)))),
                Arc::new(Vec::new),
                Duration::from_secs(3600),
                Duration::ZERO,
            );
            manager.reconcile_in(&dirs(&rig));
            settle(&manager).await;
            assert_eq!(read(&project).phase, Phase::SavingLink);
            fake::lock(&rig.server_state).fail_with = None;
            manager.reconcile_in(&dirs(&rig));
            assert!(!manager.is_running(&project));

            manager.retry_links_now();
            drain(&manager, &dirs(&rig)).await;
            assert_eq!(read(&project).phase, Phase::Shared);
            assert_eq!(fake::lock(&rig.server_state).posts.len(), 1);
        });
    }

    #[test]
    fn stale_rendering_fails_but_a_live_render_is_left_alone() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let stale = rig.project("stale", "Stale", 1_000);
            let mut rendering = read(&stale);
            rendering.phase = Phase::Rendering;
            state::write(&stale, &rendering).unwrap();
            let live = rig.project("live", "Live", 1_000);
            state::remove(&live).unwrap();
            let manager = manager_for(&rig);
            let cancel = Arc::new(AtomicBool::new(false));
            manager
                .begin_render(&live, &rendering, cancel.clone())
                .unwrap();
            assert!(manager.is_active(&live));
            manager.reconcile_in(&dirs(&rig));
            let failed = read(&stale);
            assert_eq!(failed.phase, Phase::Failed);
            assert_eq!(failed.last_error.unwrap().code, "render_interrupted");
            assert_eq!(read(&live).phase, Phase::Rendering);
            assert_eq!(manager.retry(&stale, None), Ok(RetryRoute::Render));

            manager.render_progress(&live, 5, 10);
            let status =
                ShareStatus::from_state(&read(&live), manager.snapshot(&live).as_ref(), None);
            assert_eq!(
                status,
                ShareStatus::Rendering {
                    fraction: Some(0.5)
                }
            );
            manager.cancel(&live).unwrap();
            assert!(cancel.load(Ordering::Acquire));
            manager
                .render_failed(&live, StoredError::new("render_failed", "boom"))
                .unwrap();
            assert_eq!(read(&live).phase, Phase::Failed);
            assert_eq!(manager.snapshot(&live), None);
            assert!(!manager.is_active(&live));
            manager
                .begin_render(&live, &rendering, Arc::new(AtomicBool::new(false)))
                .unwrap();
            manager.render_cancelled(&live).unwrap();
            assert_eq!(state::read(&live), Ok(None));
        });
    }

    #[test]
    fn enqueue_after_render_records_the_file_and_queues() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("render", "Render", 4_000);
            let mut rendering = read(&project);
            rendering.phase = Phase::Rendering;
            rendering.file = None;
            rendering.youtube.session_url = Some("http://old/session".into());
            state::remove(&project).unwrap();
            let manager = manager_for(&rig);
            manager
                .begin_render(&project, &rendering, Arc::new(AtomicBool::new(false)))
                .unwrap();
            let output_path = project.join("output/result.mp4");
            manager
                .enqueue(
                    &project,
                    &output_path,
                    Some(9.6),
                    Some("2026-12-10T09:00:00Z".into()),
                )
                .unwrap();
            let queued = read(&project);
            assert_eq!(queued.phase, Phase::Queued);
            assert_eq!(queued.file.as_ref().unwrap().size, 4_000);
            assert_eq!(queued.duration_sec, Some(9.6));
            assert_eq!(queued.youtube.session_url, None);
            drain(&manager, &dirs(&rig)).await;
            assert_eq!(read(&project).phase, Phase::Shared);
            assert_eq!(fake::lock(&rig.server_state).posts[0]["durationSec"], 10);
        });
    }

    #[test]
    fn a_failing_dependency_fails_the_upload_with_its_code() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("noyt", "No YouTube", 1_000);
            let manager = Manager::new(
                Arc::new(|_| Err(StoredError::new("youtube_not_connected", "x"))),
                Arc::new(Vec::new),
                Duration::ZERO,
                Duration::ZERO,
            );
            manager.reconcile_in(&dirs(&rig));
            let failed = read(&project);
            assert_eq!(failed.phase, Phase::Failed);
            assert_eq!(
                failed.last_error.clone().unwrap().code,
                "youtube_not_connected"
            );
            let status = ShareStatus::from_state(&failed, None, None);
            assert!(status.can_retry() && !status.can_share());
            assert!(rig.google.requests().is_empty());
        });
    }

    #[test]
    fn records_need_the_same_server_and_user_as_the_share() {
        let server = ServerPart {
            server_url: "https://loom.example".into(),
            owner_id: "user-1".into(),
            watch_id: None,
            watch_url: None,
        };
        assert!(records_for(&server, "https://loom.example/", Some("k"), Some("user-1")).is_ok());
        for (url, token, user) in [
            ("https://loom.example", None, Some("user-1")),
            ("https://loom.example", Some(""), Some("user-1")),
            ("https://other.example", Some("k"), Some("user-1")),
            ("https://loom.example", Some("k"), Some("user-2")),
            ("https://loom.example", Some("k"), None),
        ] {
            assert_eq!(
                records_for(&server, url, token, user).err(),
                Some(RecordError::SignedOut),
                "{url} {token:?} {user:?}"
            );
        }
    }

    #[test]
    fn library_share_with_model_and_no_transcript_requests_editor_share() {
        assert_eq!(library_share_route(false, true), LibraryShareRoute::Editor);
        assert_eq!(
            library_share_route(true, true),
            LibraryShareRoute::Background
        );
        assert_eq!(
            library_share_route(false, false),
            LibraryShareRoute::Background
        );
        let dir = tempfile::tempdir().unwrap();
        assert!(!take_editor_share(dir.path()));
        request_editor_share(dir.path());
        assert!(take_editor_share(dir.path()));
        assert!(!take_editor_share(dir.path()));
    }

    #[test]
    fn share_status_reads_the_state_file_and_legacy_links() {
        let rig = rt().block_on(Rig::start(Script::default()));
        let project = rig.project("status", "Status", 1_000);
        assert_eq!(status::share_status(&project, None), ShareStatus::Queued);
        let mut shared = read(&project);
        shared.phase = Phase::Shared;
        shared.server.watch_url = Some("https://loom.example/v/w9".into());
        state::write(&project, &shared).unwrap();
        let status = status::share_status(&project, None);
        assert_eq!(status.link(), Some("https://loom.example/v/w9"));
        state::remove(&project).unwrap();
        assert_eq!(status::share_status(&project, None), ShareStatus::NotShared);
        assert!(status::share_status(&project, None).can_share());
        assert_eq!(
            status::share_status(&project, Some("https://old.example/v/x")),
            ShareStatus::Shared {
                watch_url: "https://old.example/v/x".into()
            }
        );
        let mut uploading = read_or(&project, shared);
        uploading.phase = Phase::Uploading;
        uploading.youtube.bytes_confirmed = 500;
        state::write(&project, &uploading).unwrap();
        let status = status::share_status(&project, None);
        assert_eq!(status, ShareStatus::Uploading { percent: 50 });
        assert!(status.can_cancel());
    }

    fn read_or(project: &Path, fallback: LoomUpload) -> LoomUpload {
        state::read(project).unwrap().unwrap_or(fallback)
    }

    fn rendering_for(rig: &Rig) -> LoomUpload {
        LoomUpload::rendering(
            Origin::Library,
            "Render",
            fake::FAKE_CHANNEL_ID,
            fake::FAKE_CHANNEL_TITLE,
            &rig.server.url,
            "user-1",
        )
    }

    fn bare_project(rig: &Rig, name: &str) -> PathBuf {
        let project = rig.root.path().join(format!("{name}.cap"));
        std::fs::create_dir_all(project.join("output")).unwrap();
        std::fs::write(
            project.join("recording-meta.json"),
            serde_json::json!({ "pretty_name": name, "sharing": null, "segments": [] }).to_string(),
        )
        .unwrap();
        project
    }

    #[test]
    fn busy_project_is_left_alone_until_the_next_reconcile() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let locked = rig.project("locked", "Locked", TEST_SIZE);
            let other = rig.project("other", "Other", 300_000);
            let mut later = read(&other);
            later.queued_at = read(&locked).queued_at + 1;
            state::write(&other, &later).unwrap();
            let google = rig.google.url.clone();
            let server = rig.server.url.clone();
            let manager = Manager::new(
                Arc::new(move |_| Ok(Arc::new(deps_at(&google, &server)))),
                Arc::new(Vec::new),
                Duration::ZERO,
                Duration::from_millis(500),
            );
            let held = state::try_lock(&locked).unwrap();
            manager.reconcile_in(&dirs(&rig));
            assert!(manager.is_running(&locked));
            settle(&manager).await;
            assert!(!manager.is_running(&locked));
            let woke =
                tokio::time::timeout(Duration::from_millis(20), manager.wake.notified()).await;
            assert!(woke.is_err(), "a busy project woke the manager at once");

            manager.reconcile_in(&dirs(&rig));
            assert!(
                !manager.is_running(&locked),
                "the busy project was retried at once"
            );
            assert!(
                manager.is_running(&other),
                "the next queued share did not run"
            );
            drain(&manager, &[]).await;
            assert_eq!(read(&other).phase, Phase::Shared);
            manager.reconcile_in(&dirs(&rig));
            assert!(!manager.is_running(&locked));
            assert_eq!(read(&locked).phase, Phase::Queued);

            drop(held);
            tokio::time::sleep(Duration::from_millis(600)).await;
            drain(&manager, &dirs(&rig)).await;
            assert_eq!(read(&locked).phase, Phase::Shared);
            assert_eq!(rig.google.count("POST", "/upload/youtube/v3/videos"), 2);
        });
    }

    #[test]
    fn a_second_begin_render_for_the_same_project_is_refused() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = bare_project(&rig, "double");
            let manager = manager_for(&rig);
            let first = Arc::new(AtomicBool::new(false));
            let second = Arc::new(AtomicBool::new(false));
            manager
                .begin_render(&project, &rendering_for(&rig), first.clone())
                .unwrap();
            let written = read(&project);
            assert_eq!(
                manager
                    .begin_render(&project, &rendering_for(&rig), second.clone())
                    .unwrap_err(),
                tr::loom::share::error::busy()
            );
            assert_eq!(read(&project).queued_at, written.queued_at);
            manager.cancel(&project).unwrap();
            assert!(first.load(Ordering::Acquire));
            assert!(!second.load(Ordering::Acquire));
        });
    }

    #[test]
    fn begin_render_keeps_an_existing_youtube_video() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let manager = manager_for(&rig);
            for phase in [
                Phase::SavingLink,
                Phase::Queued,
                Phase::Paused,
                Phase::Failed,
                Phase::Shared,
            ] {
                let project = rig.project(&format!("{phase:?}").to_lowercase(), "Kept", 1_000);
                let mut kept = read(&project);
                kept.phase = phase;
                kept.youtube.video_id = Some("vid1".into());
                state::write(&project, &kept).unwrap();
                assert_eq!(
                    manager
                        .begin_render(&project, &rendering_for(&rig), Arc::default())
                        .unwrap_err(),
                    tr::loom::share::error::already_shared(),
                    "{phase:?}"
                );
                assert_eq!(read(&project).youtube.video_id.as_deref(), Some("vid1"));
                assert_eq!(read(&project).phase, phase);
                assert!(!manager.is_active(&project));
            }
        });
    }

    #[test]
    fn begin_render_refuses_a_share_that_is_still_moving() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let manager = manager_for(&rig);
            for phase in [
                Phase::Queued,
                Phase::Uploading,
                Phase::WaitingForNetwork,
                Phase::SavingLink,
                Phase::Shared,
            ] {
                let project = rig.project(&format!("moving{phase:?}").to_lowercase(), "M", 1_000);
                let mut moving = read(&project);
                moving.phase = phase;
                moving.youtube.session_url = Some(format!("{}/upload/session/9", rig.google.url));
                state::write(&project, &moving).unwrap();
                assert_eq!(
                    manager
                        .begin_render(&project, &rendering_for(&rig), Arc::default())
                        .unwrap_err(),
                    tr::loom::share::error::already_shared(),
                    "{phase:?}"
                );
                assert_eq!(read(&project).phase, phase);
            }
        });
    }

    #[test]
    fn begin_render_restarts_a_failed_paused_or_stale_share_without_a_video() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let manager = manager_for(&rig);
            for phase in [Phase::Failed, Phase::Paused, Phase::Rendering] {
                let project = rig.project(&format!("again{phase:?}").to_lowercase(), "A", 1_000);
                let mut old = read(&project);
                old.phase = phase;
                state::write(&project, &old).unwrap();
                manager
                    .begin_render(&project, &rendering_for(&rig), Arc::default())
                    .unwrap();
                assert_eq!(read(&project).phase, Phase::Rendering, "{phase:?}");
                manager.render_cancelled(&project).unwrap();
            }
        });
    }

    #[test]
    fn begin_render_needs_an_owner_and_a_server() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let manager = manager_for(&rig);
            let project = bare_project(&rig, "nobody");
            let mut unowned = rendering_for(&rig);
            unowned.server.owner_id = String::new();
            assert_eq!(
                manager
                    .begin_render(&project, &unowned, Arc::default())
                    .unwrap_err(),
                tr::editor::export::sign_in_required()
            );
            let mut serverless = rendering_for(&rig);
            serverless.server.server_url = " ".into();
            assert_eq!(
                manager
                    .begin_render(&project, &serverless, Arc::default())
                    .unwrap_err(),
                tr::editor::export::sign_in_required()
            );
            assert_eq!(state::read(&project), Ok(None));
            assert!(!manager.is_active(&project));
        });
    }

    #[test]
    fn a_project_without_a_share_says_so_when_retried_cancelled_or_failed() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let manager = manager_for(&rig);
            let project = bare_project(&rig, "unshared");
            let expected = tr::loom::share::error::no_share();
            assert_eq!(manager.retry(&project, None).unwrap_err(), expected);
            assert_eq!(manager.cancel(&project).unwrap_err(), expected);
            assert_eq!(
                manager
                    .render_failed(&project, StoredError::new("render_failed", "x"))
                    .unwrap_err(),
                expected
            );
            assert_eq!(state::read(&project), Ok(None));
        });
    }

    #[test]
    fn signed_out_library_share_is_refused_before_any_state() {
        let _store = crate::loom_mock::TempStore::signed_out();
        assert!(status::save_connection(
            &crate::youtube::core_types::testing::connection()
        ));
        let dir = tempfile::tempdir().unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        assert_eq!(
            begin_render(dir.path(), Origin::Library, cancel).unwrap_err(),
            tr::editor::export::sign_in_required()
        );
        assert_eq!(state::read(dir.path()), Ok(None));
        assert!(!is_active(dir.path()));
    }

    #[test]
    fn signed_in_library_share_captures_the_owner() {
        let _store = crate::loom_mock::TempStore::signed_in("http://127.0.0.1:9", "k-1", "user-7");
        assert!(status::save_connection(
            &crate::youtube::core_types::testing::connection()
        ));
        let dir = tempfile::tempdir().unwrap();
        begin_render(dir.path(), Origin::Library, Arc::default()).unwrap();
        let rendering = state::read(dir.path()).unwrap().unwrap();
        assert_eq!(rendering.server.owner_id, "user-7");
        assert_eq!(rendering.server.server_url, "http://127.0.0.1:9");
        assert_eq!(rendering.youtube.channel_id, fake::FAKE_CHANNEL_ID);
        assert_eq!(rendering.origin, Origin::Library);
        render_cancelled(dir.path()).unwrap();
        assert_eq!(state::read(dir.path()), Ok(None));
    }

    #[test]
    fn a_share_needs_a_live_youtube_connection() {
        let _store = crate::loom_mock::TempStore::signed_in("http://127.0.0.1:9", "k-1", "user-7");
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            begin_render(dir.path(), Origin::Library, Arc::default()).unwrap_err(),
            tr::loom::youtube::error::not_connected()
        );
        let mut stale = crate::youtube::core_types::testing::connection();
        stale.needs_reconnect = true;
        assert!(status::save_connection(&stale));
        assert_eq!(
            begin_render(dir.path(), Origin::Library, Arc::default()).unwrap_err(),
            tr::loom::youtube::error::not_connected()
        );
        assert_eq!(state::read(dir.path()), Ok(None));
    }

    #[test]
    fn retry_moves_an_unuploaded_share_to_the_connected_channel() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("rebind", "Rebind", TEST_SIZE);
            let mut failed = read(&project);
            failed.youtube.channel_id = "UCold".into();
            failed.youtube.channel_title = "Old".into();
            failed.youtube.session_url = Some(format!("{}/upload/session/7", rig.google.url));
            failed.youtube.bytes_confirmed = TEST_CHUNK;
            failed.fail(StoredError::new("channel_changed", "switched"));
            state::write(&project, &failed).unwrap();
            let manager = manager_for(&rig);
            let current = crate::youtube::core_types::testing::connection();
            assert_eq!(
                manager.retry(&project, Some(&current)),
                Ok(RetryRoute::Queued)
            );
            let queued = read(&project);
            assert_eq!(queued.phase, Phase::Queued);
            assert_eq!(queued.youtube.channel_id, fake::FAKE_CHANNEL_ID);
            assert_eq!(queued.youtube.channel_title, fake::FAKE_CHANNEL_TITLE);
            assert_eq!(queued.youtube.session_url, None);
            assert_eq!(queued.youtube.bytes_confirmed, 0);
            drain(&manager, &dirs(&rig)).await;
            assert_eq!(read(&project).phase, Phase::Shared);
            assert_eq!(
                fake::lock(&rig.server_state).posts[0]["channelId"],
                fake::FAKE_CHANNEL_ID
            );
        });
    }

    #[test]
    fn retry_keeps_the_channel_of_an_uploaded_video_and_a_matching_session() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let manager = manager_for(&rig);
            let mut other = crate::youtube::core_types::testing::connection();
            other.channel_id = "UCnew".into();

            let uploaded = rig.project("uploaded", "Uploaded", 1_000);
            let mut failed = read(&uploaded);
            failed.youtube.video_id = Some("vid1".into());
            failed.fail(StoredError::new("conflict", "taken"));
            state::write(&uploaded, &failed).unwrap();
            assert_eq!(
                manager.retry(&uploaded, Some(&other)),
                Ok(RetryRoute::Queued)
            );
            let saving = read(&uploaded);
            assert_eq!(saving.phase, Phase::SavingLink);
            assert_eq!(saving.youtube.channel_id, fake::FAKE_CHANNEL_ID);

            let same = rig.project("same", "Same", 1_000);
            let session = format!("{}/upload/session/3", rig.google.url);
            let mut paused = read(&same);
            paused.phase = Phase::Paused;
            paused.youtube.session_url = Some(session.clone());
            paused.youtube.bytes_confirmed = 10;
            state::write(&same, &paused).unwrap();
            let current = crate::youtube::core_types::testing::connection();
            assert_eq!(manager.retry(&same, Some(&current)), Ok(RetryRoute::Queued));
            let queued = read(&same);
            assert_eq!(
                queued.youtube.session_url.as_deref(),
                Some(session.as_str())
            );
            assert_eq!(queued.youtube.bytes_confirmed, 10);
        });
    }

    #[test]
    fn a_changed_file_is_rendered_again_on_retry() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("changed", "Changed", 1_000);
            let mut failed = read(&project);
            failed.fail(StoredError::new("file_changed", "changed"));
            state::write(&project, &failed).unwrap();
            let manager = manager_for(&rig);
            assert_eq!(manager.retry(&project, None), Ok(RetryRoute::Render));
            let status = ShareStatus::from_state(&read(&project), None, None);
            assert!(status.can_retry());
        });
    }

    #[test]
    fn the_rendered_file_is_held_while_a_share_may_still_read_it() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let manager = manager_for(&rig);
            let free = bare_project(&rig, "free");
            assert!(!manager.holds_output(&free));
            manager
                .begin_render(&free, &rendering_for(&rig), Arc::default())
                .unwrap();
            assert!(manager.holds_output(&free));
            manager.render_cancelled(&free).unwrap();
            assert!(!manager.holds_output(&free));
            for (phase, held) in [
                (Phase::Queued, true),
                (Phase::Uploading, true),
                (Phase::WaitingForNetwork, true),
                (Phase::Paused, true),
                (Phase::Rendering, false),
                (Phase::Failed, false),
                (Phase::SavingLink, false),
                (Phase::Shared, false),
            ] {
                let project = rig.project(&format!("held{phase:?}").to_lowercase(), "H", 1_000);
                let mut saved = read(&project);
                saved.phase = phase;
                state::write(&project, &saved).unwrap();
                assert_eq!(manager.holds_output(&project), held, "{phase:?}");
            }
        });
    }

    #[test]
    fn reconcile_leaves_paused_failed_and_shared_shares_alone() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let manager = manager_for(&rig);
            for phase in [Phase::Paused, Phase::Failed, Phase::Shared] {
                let project = rig.project(&format!("idle{phase:?}").to_lowercase(), "I", 1_000);
                let mut idle = read(&project);
                idle.phase = phase;
                idle.server.watch_url = Some("https://loom.example/v/x".into());
                state::write(&project, &idle).unwrap();
            }
            manager.reconcile_in(&dirs(&rig));
            assert!(lock(&manager.running).is_empty());
            assert!(rig.google.requests().is_empty());
        });
    }

    #[cfg(unix)]
    #[test]
    fn reconcile_skips_unreadable_state_files() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let corrupt = rig.project("corrupt", "Corrupt", 1_000);
            std::fs::write(corrupt.join(state::STATE_FILE), b"{not json").unwrap();
            let linked = rig.project("linked", "Linked", 1_000);
            let elsewhere = rig.root.path().join("elsewhere.json");
            std::fs::rename(linked.join(state::STATE_FILE), &elsewhere).unwrap();
            std::os::unix::fs::symlink(&elsewhere, linked.join(state::STATE_FILE)).unwrap();
            let manager = manager_for(&rig);
            manager.reconcile_in(&dirs(&rig));
            assert!(lock(&manager.running).is_empty());
            assert!(rig.google.requests().is_empty());
        });
    }

    #[test]
    fn a_folder_listed_twice_runs_one_job_per_recording() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let project = rig.project("twice", "Twice", 300_000);
            let manager = manager_for(&rig);
            let doubled = vec![rig.root.path().to_path_buf(), rig.root.path().join(".")];
            drain(&manager, &doubled).await;
            assert_eq!(read(&project).phase, Phase::Shared);
            assert_eq!(rig.google.count("POST", "/upload/youtube/v3/videos"), 1);
            assert_eq!(fake::lock(&rig.server_state).posts.len(), 1);
        });
    }

    #[test]
    fn cancel_and_retry_leave_a_saved_link_alone() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let manager = manager_for(&rig);
            for phase in [Phase::SavingLink, Phase::Shared] {
                let project = rig.project(&format!("keep{phase:?}").to_lowercase(), "K", 1_000);
                let mut kept = read(&project);
                kept.phase = phase;
                kept.youtube.video_id = Some("vid1".into());
                state::write(&project, &kept).unwrap();
                manager.cancel(&project).unwrap();
                assert_eq!(read(&project).phase, phase);
                assert_eq!(manager.retry(&project, None), Ok(RetryRoute::Queued));
                assert_eq!(read(&project).phase, phase);
            }
            let missing = bare_project(&rig, "missing");
            assert!(manager.cancel(&missing).is_err());
            assert!(manager.retry(&missing, None).is_err());
        });
    }

    #[test]
    fn render_failures_route_retry_back_to_a_render() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let manager = manager_for(&rig);
            for code in ["render_failed", "disk_space", "file_missing"] {
                let project = bare_project(&rig, code);
                manager
                    .begin_render(&project, &rendering_for(&rig), Arc::default())
                    .unwrap();
                manager
                    .render_failed(&project, StoredError::new(code, "x"))
                    .unwrap();
                let failed = read(&project);
                assert_eq!(failed.phase, Phase::Failed);
                assert!(!manager.is_active(&project));
                assert_eq!(
                    manager.retry(&project, None),
                    Ok(RetryRoute::Render),
                    "{code}"
                );
                manager
                    .begin_render(&project, &rendering_for(&rig), Arc::default())
                    .unwrap();
                manager.render_cancelled(&project).unwrap();
            }
        });
    }

    #[test]
    fn shutdown_stops_renders_and_running_jobs() {
        rt().block_on(async {
            let rig = Rig::start(Script::default()).await;
            let manager = manager_for(&rig);
            let rendering = bare_project(&rig, "rendering");
            let flag = Arc::new(AtomicBool::new(false));
            manager
                .begin_render(&rendering, &rendering_for(&rig), flag.clone())
                .unwrap();
            let uploading = rig.project("uploading", "Uploading", TEST_SIZE);
            let mut progress = manager.subscribe(&uploading);
            manager.reconcile_in(&dirs(&rig));
            wait_for_bytes(&mut progress, TEST_CHUNK).await;
            manager.shutdown().await;
            assert!(flag.load(Ordering::Acquire));
            assert!(lock(&manager.running).is_empty());
            assert_eq!(read(&uploading).phase, Phase::Uploading);
            assert!(read(&uploading).youtube.session_url.is_some());
        });
    }

    #[test]
    fn live_transcript_reads_caption_lines_in_time_order() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!has_transcript(dir.path()));
        let config = cap_project::ProjectConfiguration {
            captions: Some(cap_project::CaptionsData {
                segments: vec![
                    cap_project::CaptionSegment {
                        id: "b".into(),
                        start: 2.0,
                        end: 3.0,
                        text: " second   line ".into(),
                        words: Vec::new(),
                    },
                    cap_project::CaptionSegment {
                        id: "a".into(),
                        start: 0.5,
                        end: 1.5,
                        text: "first".into(),
                        words: Vec::new(),
                    },
                    cap_project::CaptionSegment {
                        id: "c".into(),
                        start: 4.0,
                        end: 5.0,
                        text: "  ".into(),
                        words: Vec::new(),
                    },
                ],
                ..Default::default()
            }),
            ..Default::default()
        };
        config.write(dir.path()).unwrap();
        let lines = live_transcript(dir.path()).unwrap();
        assert_eq!(
            lines
                .iter()
                .map(|line| line.text.as_str())
                .collect::<Vec<_>>(),
            vec!["first", "second line"]
        );
        assert_eq!(lines[0].start_sec, 0.5);
        assert!(has_transcript(dir.path()));
    }

    #[test]
    fn live_transcript_sends_lines_in_exported_video_time() {
        let dir = tempfile::tempdir().unwrap();
        let config: cap_project::ProjectConfiguration = serde_json::from_value(serde_json::json!({
            "captions": {
                "segments": [
                    { "id": "a", "start": 12.0, "end": 14.0, "text": "after the cut" }
                ],
                "settings": {},
                "sourceTimed": true
            },
            "timeline": {
                "segments": [
                    { "recordingSegment": 0, "timescale": 1.0, "start": 10.0, "end": 20.0 }
                ],
                "zoomSegments": [],
                "captionSegments": [
                    { "id": "a", "start": 2.0, "end": 4.0, "text": "after the cut" }
                ]
            }
        }))
        .unwrap();
        config.write(dir.path()).unwrap();
        assert_eq!(
            live_transcript(dir.path()).unwrap(),
            vec![TranscriptSegment {
                start_sec: 2.0,
                end_sec: 4.0,
                text: "after the cut".into(),
            }]
        );
    }
}
