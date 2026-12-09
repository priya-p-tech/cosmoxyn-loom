use std::{
    io::Write as _,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

pub(crate) const STATE_FILE: &str = "loom-upload.json";
pub(crate) const LOCK_FILE: &str = ".loom-upload.lock";
pub(crate) const STATE_VERSION: u32 = 1;
const MAX_STATE_BYTES: u64 = 64 * 1024;

pub(crate) static CHANGED: tokio::sync::Notify = tokio::sync::Notify::const_new();

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Phase {
    Rendering,
    Queued,
    Uploading,
    WaitingForNetwork,
    Paused,
    Failed,
    SavingLink,
    Shared,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Origin {
    Editor,
    Library,
    Cli,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FileIdentity {
    pub relative_path: String,
    pub size: u64,
    pub modified_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct YouTubePart {
    pub channel_id: String,
    pub channel_title: String,
    pub session_url: Option<String>,
    pub session_started_at: Option<i64>,
    pub bytes_confirmed: u64,
    pub video_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ServerPart {
    pub server_url: String,
    pub owner_id: String,
    pub watch_id: Option<String>,
    pub watch_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StoredError {
    pub code: String,
    pub message: String,
}

impl StoredError {
    pub(crate) fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LoomUpload {
    pub version: u32,
    pub phase: Phase,
    pub origin: Origin,
    pub title: String,
    pub file: Option<FileIdentity>,
    pub duration_sec: Option<f64>,
    pub recorded_at: Option<String>,
    pub youtube: YouTubePart,
    pub server: ServerPart,
    pub attempts: u32,
    pub last_error: Option<StoredError>,
    pub queued_at: i64,
    pub updated_at: i64,
}

impl LoomUpload {
    pub(crate) fn rendering(
        origin: Origin,
        title: &str,
        channel_id: &str,
        channel_title: &str,
        server_url: &str,
        owner_id: &str,
    ) -> Self {
        let now = now_millis();
        Self {
            version: STATE_VERSION,
            phase: Phase::Rendering,
            origin,
            title: title.to_string(),
            file: None,
            duration_sec: None,
            recorded_at: None,
            youtube: YouTubePart {
                channel_id: channel_id.to_string(),
                channel_title: channel_title.to_string(),
                session_url: None,
                session_started_at: None,
                bytes_confirmed: 0,
                video_id: None,
            },
            server: ServerPart {
                server_url: server_url.to_string(),
                owner_id: owner_id.to_string(),
                watch_id: None,
                watch_url: None,
            },
            attempts: 0,
            last_error: None,
            queued_at: now,
            updated_at: now,
        }
    }

    pub(crate) fn fail(&mut self, error: StoredError) {
        self.phase = Phase::Failed;
        self.last_error = Some(error);
    }

    pub(crate) fn drop_session(&mut self) {
        self.youtube.session_url = None;
        self.youtube.session_started_at = None;
        self.youtube.bytes_confirmed = 0;
    }
}

pub(crate) fn now_millis() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn regular_file(path: &Path) -> Result<std::fs::Metadata, String> {
    let metadata = path.symlink_metadata().map_err(|error| error.to_string())?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err("Upload state cannot use a reparse point".into());
        }
    }
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("Upload state must be a regular file".into());
    }
    Ok(metadata)
}

pub(crate) fn read(project: &Path) -> Result<Option<LoomUpload>, String> {
    let path = project.join(STATE_FILE);
    match path.symlink_metadata() {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
        Ok(_) => {}
    }
    if regular_file(&path)?.len() > MAX_STATE_BYTES {
        return Err("Upload state is too large".into());
    }
    let bytes = std::fs::read(&path).map_err(|error| error.to_string())?;
    let state: LoomUpload = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Upload state could not be read: {error}"))?;
    if state.version != STATE_VERSION {
        return Err("Upload state has an unsupported version".into());
    }
    Ok(Some(state))
}

pub(crate) fn write(project: &Path, state: &LoomUpload) -> Result<(), String> {
    let destination = project.join(STATE_FILE);
    match destination.symlink_metadata() {
        Ok(_) => {
            regular_file(&destination)?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    let mut state = state.clone();
    state.updated_at = now_millis();
    let bytes = serde_json::to_vec_pretty(&state).map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_STATE_BYTES {
        return Err("Upload state is too large".into());
    }
    let temporary = project.join(format!(".loom-upload-{}.tmp", temp_suffix()?));
    let result = (|| {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temporary, &destination)?;
        #[cfg(unix)]
        std::fs::File::open(project)?.sync_all()?;
        Ok::<_, std::io::Error>(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result.map_err(|error| format!("Could not save upload state: {error}"))?;
    CHANGED.notify_one();
    Ok(())
}

pub(crate) fn remove(project: &Path) -> Result<(), String> {
    match std::fs::remove_file(project.join(STATE_FILE)) {
        Ok(()) => {
            CHANGED.notify_one();
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Could not remove upload state: {error}")),
    }
}

fn temp_suffix() -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|_| "no random source for a temporary file".to_string())?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(crate) fn file_identity(path: &Path, project: &Path) -> Result<FileIdentity, String> {
    let metadata = std::fs::metadata(path).map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("The rendered video is not a file".into());
    }
    let relative_path = path
        .strip_prefix(project)
        .map_err(|_| "The rendered video is outside the recording".to_string())?
        .components()
        .map(|component| component.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/");
    let modified_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        });
    Ok(FileIdentity {
        relative_path,
        size: metadata.len(),
        modified_ms,
    })
}

pub(crate) fn file_path(project: &Path, file: &FileIdentity) -> Option<PathBuf> {
    let relative = Path::new(&file.relative_path);
    let plain = relative
        .components()
        .all(|component| matches!(component, std::path::Component::Normal(_)));
    (plain && !file.relative_path.is_empty()).then(|| project.join(relative))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LockError {
    Busy,
    Io(String),
}

#[derive(Debug)]
pub(crate) struct UploadLock(std::fs::File);

impl Drop for UploadLock {
    fn drop(&mut self) {
        let _ = fs2::FileExt::unlock(&self.0);
    }
}

pub(crate) fn try_lock(project: &Path) -> Result<UploadLock, LockError> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(project.join(LOCK_FILE))
        .map_err(|error| LockError::Io(error.to_string()))?;
    match fs2::FileExt::try_lock_exclusive(&file) {
        Ok(()) => Ok(UploadLock(file)),
        Err(error) if error.kind() == fs2::lock_contended_error().kind() => Err(LockError::Busy),
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => Err(LockError::Busy),
        Err(error) => Err(LockError::Io(error.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> LoomUpload {
        LoomUpload::rendering(
            Origin::Editor,
            "Demo 🎬 видео",
            "UCchannel",
            "Ana Rao",
            "http://127.0.0.1:9",
            "user-1",
        )
    }

    fn project() -> tempfile::TempDir {
        tempfile::Builder::new()
            .prefix("loom-state-")
            .tempdir()
            .unwrap()
    }

    #[test]
    fn missing_state_reads_as_none() {
        let dir = project();
        assert_eq!(read(dir.path()), Ok(None));
    }

    #[test]
    fn state_round_trips_in_camel_case_without_temp_files() {
        let dir = project();
        let mut state = sample();
        state.phase = Phase::WaitingForNetwork;
        state.youtube.session_url = Some("http://x/upload/session/1".into());
        state.youtube.bytes_confirmed = 524_288;
        write(dir.path(), &state).unwrap();
        let raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.path().join(STATE_FILE)).unwrap()).unwrap();
        assert_eq!(raw["phase"], "waitingForNetwork");
        assert_eq!(raw["origin"], "editor");
        assert_eq!(raw["youtube"]["bytesConfirmed"], 524_288);
        assert_eq!(raw["server"]["ownerId"], "user-1");
        let back = read(dir.path()).unwrap().unwrap();
        assert_eq!(back.phase, Phase::WaitingForNetwork);
        assert_eq!(back.title, "Demo 🎬 видео");
        assert_eq!(back.youtube, state.youtube);
        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn every_phase_and_origin_has_a_stable_name() {
        let phases = [
            (Phase::Rendering, "rendering"),
            (Phase::Queued, "queued"),
            (Phase::Uploading, "uploading"),
            (Phase::WaitingForNetwork, "waitingForNetwork"),
            (Phase::Paused, "paused"),
            (Phase::Failed, "failed"),
            (Phase::SavingLink, "savingLink"),
            (Phase::Shared, "shared"),
        ];
        for (phase, name) in phases {
            assert_eq!(serde_json::to_value(phase).unwrap(), name);
        }
        for (origin, name) in [
            (Origin::Editor, "editor"),
            (Origin::Library, "library"),
            (Origin::Cli, "cli"),
        ] {
            assert_eq!(serde_json::to_value(origin).unwrap(), name);
        }
    }

    #[test]
    fn unknown_fields_bad_versions_and_oversized_files_are_refused() {
        let dir = project();
        let mut value = serde_json::to_value(sample()).unwrap();
        value["extra"] = serde_json::json!(true);
        std::fs::write(dir.path().join(STATE_FILE), value.to_string()).unwrap();
        assert!(read(dir.path()).is_err());

        let mut value = serde_json::to_value(sample()).unwrap();
        value["version"] = serde_json::json!(2);
        std::fs::write(dir.path().join(STATE_FILE), value.to_string()).unwrap();
        assert!(read(dir.path()).unwrap_err().contains("version"));

        std::fs::write(dir.path().join(STATE_FILE), vec![b' '; 70 * 1024]).unwrap();
        assert!(read(dir.path()).unwrap_err().contains("too large"));
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_state_is_refused_for_read_and_write() {
        let dir = project();
        let target = dir.path().join("elsewhere.json");
        std::fs::write(&target, serde_json::to_vec(&sample()).unwrap()).unwrap();
        std::os::unix::fs::symlink(&target, dir.path().join(STATE_FILE)).unwrap();
        assert!(read(dir.path()).is_err());
        assert!(write(dir.path(), &sample()).is_err());
    }

    #[test]
    fn write_wakes_the_change_listener() {
        let dir = project();
        crate::loom_mock::rt().block_on(async {
            let notified = CHANGED.notified();
            write(dir.path(), &sample()).unwrap();
            tokio::time::timeout(std::time::Duration::from_secs(1), notified)
                .await
                .unwrap();
        });
    }

    #[test]
    fn remove_deletes_the_state_and_tolerates_a_missing_file() {
        let dir = project();
        write(dir.path(), &sample()).unwrap();
        remove(dir.path()).unwrap();
        assert_eq!(read(dir.path()), Ok(None));
        remove(dir.path()).unwrap();
    }

    #[test]
    fn file_identity_is_relative_and_tracks_size() {
        let dir = project();
        std::fs::create_dir_all(dir.path().join("output")).unwrap();
        let path = dir.path().join("output/result.mp4");
        std::fs::write(&path, vec![1u8; 1234]).unwrap();
        let identity = file_identity(&path, dir.path()).unwrap();
        assert_eq!(identity.relative_path, "output/result.mp4");
        assert_eq!(identity.size, 1234);
        assert!(identity.modified_ms > 0);
        assert_eq!(file_path(dir.path(), &identity), Some(path));
        assert!(file_identity(&dir.path().join("missing.mp4"), dir.path()).is_err());
        assert!(file_identity(&std::env::temp_dir(), dir.path()).is_err());
    }

    #[test]
    fn file_path_refuses_escaping_paths() {
        let dir = project();
        for bad in ["../x.mp4", "/etc/passwd", ""] {
            let identity = FileIdentity {
                relative_path: bad.into(),
                size: 1,
                modified_ms: 1,
            };
            assert_eq!(file_path(dir.path(), &identity), None, "{bad}");
        }
    }

    #[test]
    fn lock_is_exclusive_until_dropped_and_the_file_stays() {
        let dir = project();
        let first = try_lock(dir.path()).unwrap();
        assert_eq!(try_lock(dir.path()).unwrap_err(), LockError::Busy);
        drop(first);
        let again = try_lock(dir.path()).unwrap();
        drop(again);
        assert!(dir.path().join(LOCK_FILE).is_file());
    }

    #[test]
    fn helpers_fail_and_drop_the_session() {
        let mut state = sample();
        state.youtube.session_url = Some("s".into());
        state.youtube.session_started_at = Some(1);
        state.youtube.bytes_confirmed = 9;
        state.drop_session();
        assert_eq!(state.youtube.session_url, None);
        assert_eq!(state.youtube.session_started_at, None);
        assert_eq!(state.youtube.bytes_confirmed, 0);
        state.fail(StoredError::new("file_missing", "gone"));
        assert_eq!(state.phase, Phase::Failed);
        assert_eq!(state.last_error.unwrap().code, "file_missing");
    }
}
