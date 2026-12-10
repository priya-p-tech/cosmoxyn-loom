use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use crate::{
    transcript,
    youtube::{
        api,
        core_types::{
            ClientConfig, Connection, ConnectionStore, Endpoints, YouTubeEnv, YouTubeError,
        },
        job::{self, CHUNK_SIZE, JobDeps, JobError, Progress, RetryPolicy, SleepFn, Stop},
        keychain::{KeychainError, OsKeychain, SecretStore},
        record::{RecordApi, RecordError},
        state::{
            self, FileIdentity, LockError, LoomUpload, Origin, Phase, ServerPart, StoredError,
        },
    },
};

pub const MIN_DURATION_SECS: f64 = 1.0;
const LIVE_RENDER_MS: i64 = 30 * 60 * 1000;

const NOT_SIGNED_IN: &str = "Not signed in to Cosmoxyn Loom. Open the app and click Sign in.";
const NOT_CONNECTED: &str =
    "YouTube is not connected. Open Cosmoxyn Loom → Settings → YouTube → Connect.";
const KEYCHAIN_DENIED: &str = "Allow Cosmoxyn Loom to use the keychain, then try again.";
const DAILY_LIMIT: &str = "YouTube daily limit reached. Try again tomorrow.";

#[derive(Debug, Clone)]
pub struct ShareRequest {
    pub project: PathBuf,
    pub output: PathBuf,
    pub title: String,
    pub duration_secs: f64,
    pub recorded_at: Option<String>,
    pub server_url: String,
    pub api_key: String,
    pub owner_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShareOutcome {
    pub watch_id: String,
    pub watch_url: String,
    pub youtube_video_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShareError {
    TooShort,
    NotSignedIn,
    Busy,
    Stopped,
    YouTube(YouTubeError),
    Failed(StoredError),
    ServerPending(StoredError),
}

impl ShareError {
    pub fn code(&self) -> &str {
        match self {
            Self::TooShort => "too_short",
            Self::NotSignedIn => "signed_out",
            Self::Busy => "busy",
            Self::Stopped => "stopped",
            Self::YouTube(error) => error.code(),
            Self::Failed(error) => &error.code,
            Self::ServerPending(_) => "server_pending",
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::TooShort => "Recording is too short to share".to_string(),
            Self::NotSignedIn => NOT_SIGNED_IN.to_string(),
            Self::Busy => {
                "Cosmoxyn Loom is already sharing this recording. Try again when it finishes."
                    .to_string()
            }
            Self::Stopped => "The upload stopped. Run the same command again to resume.".to_string(),
            Self::ServerPending(error) if error.code == "signed_out" => format!(
                "Uploaded to YouTube, but the link is not saved yet. {NOT_SIGNED_IN} Then run the same command again."
            ),
            Self::ServerPending(_) => "Uploaded to YouTube, but the Cosmoxyn Loom server has not saved the link yet. Run the same command again to finish.".to_string(),
            Self::YouTube(error) => message_for(error.code(), &youtube_detail(error)),
            Self::Failed(error) => message_for(&error.code, &error.message),
        }
    }
}

fn youtube_detail(error: &YouTubeError) -> String {
    match error {
        YouTubeError::Network(detail) | YouTubeError::Io(detail) => detail.clone(),
        YouTubeError::Http {
            status, message, ..
        } if message.is_empty() => format!("HTTP {status}"),
        YouTubeError::Http { message, .. } => message.clone(),
        YouTubeError::Keychain(KeychainError::Unavailable(detail)) => detail.clone(),
        _ => String::new(),
    }
}

fn message_for(code: &str, detail: &str) -> String {
    match code {
        "not_connected" | "reconnect_required" | "youtube_not_connected" => {
            NOT_CONNECTED.to_string()
        }
        "keychain_denied" => KEYCHAIN_DENIED.to_string(),
        "keychain_unavailable" => {
            "Cosmoxyn Loom could not read the keychain. Try again.".to_string()
        }
        "quota_exceeded" | "upload_limit_exceeded" => DAILY_LIMIT.to_string(),
        "not_configured" => {
            "This build of Cosmoxyn Loom has no YouTube sign-in configured.".to_string()
        }
        "no_channel" => "This Google account has no YouTube channel yet.".to_string(),
        "youtube_off" => "YouTube is turned off for this account. Ask your admin.".to_string(),
        "video_too_long" => "Videos over 15 minutes need a verified YouTube channel.".to_string(),
        "signed_out" => NOT_SIGNED_IN.to_string(),
        "file_missing" => "The video file is missing.".to_string(),
        "file_changed" => {
            "The video changed while it was uploading. Run the same command again.".to_string()
        }
        "channel_changed" => {
            "The YouTube channel changed after this share started. Run the same command again."
                .to_string()
        }
        "network" => "No connection to YouTube. Try again.".to_string(),
        _ if detail.trim().is_empty() => format!("Sharing failed ({code})"),
        "http" => format!("YouTube said: {detail}"),
        _ => detail.to_string(),
    }
}

#[derive(Default)]
pub struct SessionConnections {
    current: Mutex<Option<Connection>>,
}

impl SessionConnections {
    fn slot(&self) -> std::sync::MutexGuard<'_, Option<Connection>> {
        self.current
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

impl ConnectionStore for SessionConnections {
    fn current(&self) -> Option<Connection> {
        self.slot().clone()
    }

    fn save(&self, connection: &Connection) -> bool {
        *self.slot() = Some(connection.clone());
        true
    }

    fn clear(&self) -> bool {
        *self.slot() = None;
        true
    }

    fn mark_needs_reconnect(&self) -> bool {
        match self.slot().as_mut() {
            Some(connection) => {
                connection.needs_reconnect = true;
                true
            }
            None => false,
        }
    }
}

pub struct ShareContext {
    pub youtube: Arc<YouTubeEnv>,
    pub connections: Arc<SessionConnections>,
    pub policy: RetryPolicy,
    pub chunk_size: u64,
    pub sleep: SleepFn,
}

impl ShareContext {
    pub fn new(endpoints: Endpoints, client: ClientConfig, secrets: Arc<dyn SecretStore>) -> Self {
        let connections = Arc::new(SessionConnections::default());
        Self {
            youtube: Arc::new(YouTubeEnv::new(
                endpoints,
                client,
                secrets,
                connections.clone(),
            )),
            connections,
            policy: RetryPolicy::LIVE,
            chunk_size: CHUNK_SIZE,
            sleep: job::tokio_sleep(),
        }
    }

    pub async fn live() -> Result<Self, ShareError> {
        #[cfg(feature = "test-endpoints")]
        if let Some(context) = Self::from_test_env().await? {
            return Ok(context);
        }
        let endpoints = Endpoints::current().map_err(ShareError::YouTube)?;
        let client =
            ClientConfig::from_build().ok_or(ShareError::YouTube(YouTubeError::NotConfigured))?;
        Ok(Self::new(
            endpoints,
            client,
            Arc::new(OsKeychain::youtube()),
        ))
    }

    #[cfg(feature = "test-endpoints")]
    async fn from_test_env() -> Result<Option<Self>, ShareError> {
        let var = |name: &str| {
            std::env::var(name)
                .ok()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        };
        let Some(endpoints) = Endpoints::from_test_values(
            var("LOOM_TEST_YOUTUBE_API_BASE").as_deref(),
            var("LOOM_TEST_GOOGLE_TOKEN_URL").as_deref(),
        )
        .map_err(ShareError::YouTube)?
        else {
            return Ok(None);
        };
        let client = ClientConfig::from_build().unwrap_or(ClientConfig {
            client_id: "loom-test-client".to_string(),
            client_secret: String::new(),
        });
        let secrets = Arc::new(FixedSecret(var("LOOM_TEST_YOUTUBE_REFRESH_TOKEN")));
        let context = Self::new(endpoints, client, secrets);
        if let Some(token) = var("LOOM_TEST_YOUTUBE_ACCESS_TOKEN") {
            context
                .youtube
                .remember_token(&token, std::time::Duration::from_secs(3600))
                .await;
        }
        Ok(Some(context))
    }
}

#[cfg(feature = "test-endpoints")]
struct FixedSecret(Option<String>);

#[cfg(feature = "test-endpoints")]
impl SecretStore for FixedSecret {
    fn get(&self) -> Result<Option<String>, KeychainError> {
        Ok(self.0.clone())
    }

    fn set(&self, _secret: &str) -> Result<(), KeychainError> {
        Ok(())
    }

    fn delete(&self) -> Result<(), KeychainError> {
        Ok(())
    }
}

pub fn same_server(left: &str, right: &str) -> bool {
    left.trim().trim_end_matches('/') == right.trim().trim_end_matches('/')
}

enum Plan {
    Done(ShareOutcome),
    Run,
}

pub async fn upload_and_record(
    context: &ShareContext,
    request: &ShareRequest,
    stop: &Stop,
    progress: &(dyn Fn(Progress) + Send + Sync),
) -> Result<ShareOutcome, ShareError> {
    if !request.duration_secs.is_finite() || request.duration_secs < MIN_DURATION_SECS {
        return Err(ShareError::TooShort);
    }
    if request.api_key.trim().is_empty() || request.server_url.trim().is_empty() {
        return Err(ShareError::NotSignedIn);
    }
    if let Plan::Done(outcome) = prepare(context, request).await? {
        return Ok(outcome);
    }
    let base = request.server_url.clone();
    let key = request.api_key.clone();
    let deps = JobDeps {
        youtube: context.youtube.clone(),
        records: Arc::new(move |server: &ServerPart| {
            if same_server(&server.server_url, &base) {
                Ok(RecordApi::new(&server.server_url, &key))
            } else {
                Err(RecordError::SignedOut)
            }
        }),
        transcript: Arc::new(transcript::share_segments_for_project),
        policy: context.policy,
        chunk_size: context.chunk_size,
        sleep: context.sleep.clone(),
    };
    match job::run_job(&deps, &request.project, stop, progress).await {
        Ok(_) => outcome_from_state(&request.project).ok_or_else(|| {
            ShareError::Failed(StoredError::new(
                "bad_state",
                "The share finished but its state could not be read",
            ))
        }),
        Err(JobError::Busy) => Err(ShareError::Busy),
        Err(JobError::Stopped(_)) => Err(ShareError::Stopped),
        Err(JobError::Failed(error)) => Err(ShareError::Failed(error)),
        Err(JobError::ServerPending(error)) => Err(ShareError::ServerPending(error)),
    }
}

fn outcome_from_state(project: &Path) -> Option<ShareOutcome> {
    let upload = state::read(project).ok().flatten()?;
    outcome_of(&upload)
}

fn outcome_of(upload: &LoomUpload) -> Option<ShareOutcome> {
    Some(ShareOutcome {
        watch_id: upload.server.watch_id.clone()?,
        watch_url: upload.server.watch_url.clone()?,
        youtube_video_id: upload.youtube.video_id.clone()?,
    })
}

async fn prepare(context: &ShareContext, request: &ShareRequest) -> Result<Plan, ShareError> {
    let project = request.project.as_path();
    let _lock = match state::try_lock(project) {
        Ok(lock) => lock,
        Err(LockError::Busy) => return Err(ShareError::Busy),
        Err(LockError::Io(error)) => return Err(ShareError::Failed(StoredError::new("io", error))),
    };
    let identity = state::file_identity(&request.output, project)
        .ok()
        .filter(|identity| identity.size > 0)
        .ok_or_else(|| {
            ShareError::Failed(StoredError::new(
                "file_missing",
                "The video file is missing",
            ))
        })?;
    let existing = state::read(project).ok().flatten();
    if let Some(upload) = &existing
        && upload.phase == Phase::Rendering
        && state::now_millis().saturating_sub(upload.updated_at) < LIVE_RENDER_MS
    {
        return Err(ShareError::Busy);
    }
    let next = match existing {
        Some(upload) if upload.file.as_ref() == Some(&identity) => {
            match resume(context, request, upload).await? {
                Resume::Done(outcome) => return Ok(Plan::Done(outcome)),
                Resume::Continue(upload) => *upload,
                Resume::Fresh => fresh(context, request, identity).await?,
            }
        }
        _ => fresh(context, request, identity).await?,
    };
    state::write(project, &next)
        .map_err(|error| ShareError::Failed(StoredError::new("io", error)))?;
    Ok(Plan::Run)
}

enum Resume {
    Done(ShareOutcome),
    Continue(Box<LoomUpload>),
    Fresh,
}

async fn resume(
    context: &ShareContext,
    request: &ShareRequest,
    mut upload: LoomUpload,
) -> Result<Resume, ShareError> {
    if upload.server.watch_url.is_some() {
        return Ok(match outcome_of(&upload) {
            Some(outcome) if upload.phase == Phase::Shared => Resume::Done(outcome),
            Some(_) => {
                upload.phase = Phase::SavingLink;
                Resume::Continue(Box::new(upload))
            }
            None => Resume::Fresh,
        });
    }
    if upload.youtube.video_id.is_some() {
        upload.server.server_url = request.server_url.clone();
        upload.server.owner_id = request.owner_id.clone();
        upload.phase = Phase::SavingLink;
        upload.attempts = 0;
        upload.last_error = None;
        return Ok(Resume::Continue(Box::new(upload)));
    }
    if upload.phase == Phase::Rendering || upload.phase == Phase::Shared {
        return Ok(Resume::Fresh);
    }
    let channel = current_channel(context).await?;
    if channel.channel_id != upload.youtube.channel_id {
        upload.drop_session();
        upload.youtube.channel_id = channel.channel_id;
        upload.youtube.channel_title = channel.channel_title;
    }
    upload.server.server_url = request.server_url.clone();
    upload.server.owner_id = request.owner_id.clone();
    upload.phase = Phase::Queued;
    upload.attempts = 0;
    upload.last_error = None;
    Ok(Resume::Continue(Box::new(upload)))
}

async fn fresh(
    context: &ShareContext,
    request: &ShareRequest,
    identity: FileIdentity,
) -> Result<LoomUpload, ShareError> {
    let channel = current_channel(context).await?;
    let mut upload = LoomUpload::rendering(
        Origin::Cli,
        &request.title,
        &channel.channel_id,
        &channel.channel_title,
        &request.server_url,
        &request.owner_id,
    );
    upload.phase = Phase::Queued;
    upload.file = Some(identity);
    upload.duration_sec = Some(request.duration_secs);
    upload.recorded_at = request.recorded_at.clone();
    Ok(upload)
}

async fn current_channel(context: &ShareContext) -> Result<Connection, ShareError> {
    if let Some(connection) = context.connections.current() {
        return Ok(connection);
    }
    let channel = api::my_channel(&context.youtube)
        .await
        .map_err(ShareError::YouTube)?;
    let connection = Connection {
        channel_id: channel.id,
        channel_title: channel.title,
        channel_thumbnail_url: channel.thumbnail_url,
        account_email: None,
        connected_at: state::now_millis(),
        needs_reconnect: false,
    };
    context.connections.save(&connection);
    Ok(connection)
}

pub struct ScratchProject {
    dir: PathBuf,
}

impl ScratchProject {
    pub fn for_video(video: &Path, title: &str) -> Result<Self, ShareError> {
        let io =
            |error: std::io::Error| ShareError::Failed(StoredError::new("io", error.to_string()));
        let mut suffix = [0u8; 8];
        getrandom::fill(&mut suffix).map_err(|_| {
            ShareError::Failed(StoredError::new(
                "io",
                "no random source for a temporary folder",
            ))
        })?;
        let name: String = suffix.iter().map(|byte| format!("{byte:02x}")).collect();
        let dir = std::env::temp_dir().join(format!("loom-share-{name}.cap"));
        std::fs::create_dir(&dir).map_err(io)?;
        let scratch = Self { dir };
        std::fs::create_dir(scratch.dir.join("output")).map_err(io)?;
        let meta = serde_json::json!({
            "pretty_name": title,
            "sharing": null,
            "segments": [{ "display": { "path": "content/segments/segment-0/display.mp4", "fps": 30 } }],
        });
        std::fs::write(scratch.dir.join("recording-meta.json"), meta.to_string()).map_err(io)?;
        let output = scratch.output();
        if std::fs::hard_link(video, &output).is_err() {
            std::fs::copy(video, &output).map_err(io)?;
        }
        Ok(scratch)
    }

    pub fn project(&self) -> &Path {
        &self.dir
    }

    pub fn output(&self) -> PathBuf {
        self.dir.join("output").join("result.mp4")
    }
}

impl Drop for ScratchProject {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[cfg(test)]
mod tests;
