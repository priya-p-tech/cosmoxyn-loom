use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use cap_project::RecordingMeta;
use clap::Args;
use loom_core::{
    share::{
        self, MIN_DURATION_SECS, ScratchProject, ShareContext, ShareError, ShareOutcome,
        ShareRequest,
    },
    youtube::job::{Progress, Stop, StopReason},
};
use serde::Serialize;
use serde_json::json;

use crate::{OutputFormat, credentials, export, resolve_format, write_json, write_json_line};

#[derive(Args)]
pub struct UploadArgs {
    /// Path to a video file (.mp4) or a '.cap' project directory to share
    file: PathBuf,
    /// Title for the video
    #[arg(long)]
    name: Option<String>,
    /// Not supported in Cosmoxyn Loom
    #[arg(long, hide = true)]
    video_id: Option<String>,
    /// If the input is a '.cap' project with no exported video yet, export it first
    #[arg(long)]
    export: bool,
    /// Report upload progress while it runs
    #[arg(long)]
    progress: bool,
    #[arg(long, value_enum, default_value_t = OutputFormat::Text)]
    format: OutputFormat,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum UploadEvent<'a> {
    #[serde(rename_all = "camelCase")]
    Uploaded {
        id: &'a str,
        link: &'a str,
        youtube_video_id: &'a str,
        record_status: &'static str,
    },
    #[serde(rename_all = "camelCase")]
    Progress {
        phase: serde_json::Value,
        percent: u8,
    },
}

struct VideoMeta {
    duration_in_secs: f64,
}

fn is_mp4(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4"))
}

fn is_project(path: &Path) -> bool {
    path.is_dir()
        || path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("cap"))
}

fn check_duration(duration_secs: f64) -> Result<(), String> {
    if duration_secs.is_finite() && duration_secs >= MIN_DURATION_SECS {
        Ok(())
    } else {
        Err(ShareError::TooShort.message())
    }
}

fn video_id_error() -> String {
    "--video-id is not supported in Cosmoxyn Loom".to_string()
}

impl UploadArgs {
    pub async fn run(self, json: bool) -> Result<(), String> {
        let format = resolve_format(json, self.format);
        let progress = self.progress;
        match self.run_inner(format).await {
            Ok(()) => Ok(()),
            Err(error) => {
                if format == OutputFormat::Json {
                    let _ = write_error(&error, progress);
                }
                Err(error)
            }
        }
    }

    async fn run_inner(self, format: OutputFormat) -> Result<(), String> {
        if self.video_id.is_some() {
            return Err(video_id_error());
        }
        let file_path = self.resolve_upload_file().await?;
        let meta = probe_video_meta(&file_path)?;
        check_duration(meta.duration_in_secs)?;
        let project = is_project(&self.file).then(|| self.file.clone());
        let reporter = self.progress.then(|| progress_reporter(format));
        let outcome = share_video(
            &file_path,
            project.as_deref(),
            self.name.clone(),
            meta.duration_in_secs,
            reporter.as_deref(),
        )
        .await?;

        if let Some(project) = &project {
            crate::automation::run_upload_completed(project, &outcome.watch_url, &outcome.watch_id)
                .await;
        }

        match format {
            OutputFormat::Json => {
                let event = UploadEvent::Uploaded {
                    id: &outcome.watch_id,
                    link: &outcome.watch_url,
                    youtube_video_id: &outcome.youtube_video_id,
                    record_status: "saved",
                };
                if self.progress {
                    write_json_line(&event)?
                } else {
                    write_json(&event)?
                }
            }
            OutputFormat::Text => println!("{}", outcome.watch_url),
        }

        Ok(())
    }

    async fn resolve_upload_file(&self) -> Result<PathBuf, String> {
        let input = &self.file;

        if is_project(input) {
            let meta = RecordingMeta::load_for_project(input)
                .map_err(|e| format!("Failed to load project at {}: {e}", input.display()))?;
            let output = meta.output_path();
            if output.exists() {
                return Ok(output);
            }
            if self.export {
                return export::export_project_default(input.clone()).await;
            }
            Err(format!(
                "Project has no exported video at {}; run `cap export {}` first, or pass --export to export it automatically",
                output.display(),
                input.display()
            ))
        } else if input.exists() {
            if !is_mp4(input) {
                return Err(format!(
                    "cap upload only supports MP4 files; {} is not an .mp4. \
                     Export to MP4 first with `cap export <project.cap> --format mp4`.",
                    input.display()
                ));
            }
            Ok(input.clone())
        } else {
            Err(format!("File not found: {}", input.display()))
        }
    }
}

fn error_event(error: &str) -> serde_json::Value {
    match crate::export_space::error_code(error) {
        Some(code) => json!({ "error": error, "code": code }),
        None => json!({ "error": error }),
    }
}

fn write_error(error: &str, progress: bool) -> Result<(), String> {
    if progress {
        write_json_line(&error_event(error))
    } else {
        write_json(&error_event(error))
    }
}

type Reporter = dyn Fn(Progress) + Send + Sync;

fn progress_reporter(format: OutputFormat) -> Box<Reporter> {
    let last = std::sync::Mutex::new(None::<(serde_json::Value, u8)>);
    Box::new(move |progress: Progress| {
        let phase = serde_json::to_value(progress.phase).unwrap_or_default();
        let percent = progress.percent();
        let mut last = last
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if last.as_ref() == Some(&(phase.clone(), percent)) {
            return;
        }
        *last = Some((phase.clone(), percent));
        match format {
            OutputFormat::Json => {
                let _ = write_json_line(&UploadEvent::Progress { phase, percent });
            }
            OutputFormat::Text => {
                eprintln!("{} {percent}%", phase.as_str().unwrap_or_default());
            }
        }
    })
}

fn recorded_at(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    let time = metadata.created().or_else(|_| metadata.modified()).ok()?;
    Some(
        chrono::DateTime::<chrono::Utc>::from(time)
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
    )
}

fn share_title(name: Option<String>, project: Option<&Path>, video: &Path) -> String {
    name.map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .or_else(|| {
            project
                .and_then(|project| RecordingMeta::load_for_project(project).ok())
                .map(|meta| meta.pretty_name)
                .filter(|name| !name.trim().is_empty())
        })
        .or_else(|| {
            video
                .file_stem()
                .map(|stem| stem.to_string_lossy().into_owned())
        })
        .unwrap_or_default()
}

fn canonical(path: &Path) -> Result<PathBuf, String> {
    std::fs::canonicalize(path)
        .map_err(|error| format!("Failed to read {}: {error}", path.display()))
}

async fn share_video(
    video: &Path,
    project: Option<&Path>,
    name: Option<String>,
    duration_secs: f64,
    progress: Option<&Reporter>,
) -> Result<ShareOutcome, String> {
    check_duration(duration_secs)?;
    let creds = credentials::resolve().map_err(|_| ShareError::NotSignedIn.message())?;
    let title = share_title(name, project, video);
    let stop = Arc::new(Stop::default());
    let interrupt = {
        let stop = stop.clone();
        tokio::spawn(async move {
            if tokio::signal::ctrl_c().await.is_ok() {
                stop.request(StopReason::Shutdown);
            }
        })
    };
    tokio::task::yield_now().await;
    let result =
        share_with_stop(video, project, title, duration_secs, creds, &stop, progress).await;
    interrupt.abort();
    result
}

async fn share_with_stop(
    video: &Path,
    project: Option<&Path>,
    title: String,
    duration_secs: f64,
    creds: credentials::Credentials,
    stop: &Stop,
    progress: Option<&Reporter>,
) -> Result<ShareOutcome, String> {
    let scratch;
    let (project_dir, output, recorded) = match project {
        Some(project) => (
            canonical(project)?,
            canonical(video)?,
            recorded_at(&project.join("recording-meta.json")),
        ),
        None => {
            scratch = ScratchProject::for_video(video, &title).map_err(|error| error.message())?;
            (
                scratch.project().to_path_buf(),
                scratch.output(),
                recorded_at(video),
            )
        }
    };
    let request = ShareRequest {
        project: project_dir,
        output,
        title,
        duration_secs,
        recorded_at: recorded,
        server_url: creds.server,
        api_key: creds.api_key,
        owner_id: creds.user_id.unwrap_or_default(),
    };
    if stop.reason().is_some() {
        return Err(ShareError::Stopped.message());
    }
    let context = ShareContext::live()
        .await
        .map_err(|error| error.message())?;
    let silent = |_: Progress| {};
    share::upload_and_record(&context, &request, stop, progress.unwrap_or(&silent))
        .await
        .map_err(|error| error.message())
}

/// Share an existing MP4 through YouTube and return its watch link. Uses the same YouTube and
/// server code as `cap upload` and the app's Share button.
pub async fn upload_video_path(
    file_path: &Path,
    name: Option<String>,
    _organization_id: Option<&str>,
) -> Result<String, String> {
    if !is_mp4(file_path) {
        return Err(format!(
            "Automation upload only supports MP4 files; {} is not an .mp4",
            file_path.display()
        ));
    }

    let meta = probe_video_meta(file_path)?;
    share_video(file_path, None, name, meta.duration_in_secs, None)
        .await
        .map(|outcome| outcome.watch_url)
}

fn probe_video_meta(path: &Path) -> Result<VideoMeta, String> {
    ffmpeg::init().map_err(|e| format!("Failed to initialise FFmpeg: {e}"))?;

    let input = ffmpeg::format::input(path)
        .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    let stream = input
        .streams()
        .best(ffmpeg::media::Type::Video)
        .ok_or_else(|| "No video stream found in file".to_string())?;
    let decoder = ffmpeg::codec::context::Context::from_parameters(stream.parameters())
        .map_err(|e| format!("Unable to read video codec: {e}"))?
        .decoder()
        .video()
        .map_err(|e| format!("Unable to read video decoder: {e}"))?;

    let width = decoder.width();
    let height = decoder.height();
    if width == 0 || height == 0 {
        return Err(format!(
            "{} has invalid video dimensions ({width}x{height})",
            path.display()
        ));
    }

    // ffmpeg reports AV_NOPTS_VALUE (a large negative) for the container duration of a streamed or
    // fragmented MP4; fall back to the video stream's own duration and clamp, so a probe gap never
    // sends a negative duration to the server.
    let container_duration = input.duration();
    let duration_in_secs = if container_duration > 0 {
        container_duration as f64 / f64::from(ffmpeg::ffi::AV_TIME_BASE)
    } else {
        let stream_duration = stream.duration();
        let time_base = stream.time_base();
        if stream_duration > 0 && time_base.denominator() != 0 {
            stream_duration as f64 * f64::from(time_base.numerator())
                / f64::from(time_base.denominator())
        } else {
            0.0
        }
    };

    Ok(VideoMeta { duration_in_secs })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_disk_space_error_carries_its_code() {
        assert_eq!(
            error_event("Not enough disk space to export: /tmp has only 0.10 GiB free"),
            json!({
                "error": "Not enough disk space to export: /tmp has only 0.10 GiB free",
                "code": "disk_space"
            })
        );
        assert_eq!(
            error_event("File not found: a.mp4"),
            json!({"error": "File not found: a.mp4"})
        );
    }

    #[test]
    fn short_recording_is_refused() {
        for duration in [0.5, 0.0, -1.0, f64::NAN] {
            assert_eq!(
                check_duration(duration).unwrap_err(),
                "Recording is too short to share"
            );
        }
        assert!(check_duration(1.0).is_ok());
        assert!(check_duration(600.0).is_ok());
    }

    #[test]
    fn video_id_flag_is_rejected() {
        assert_eq!(
            video_id_error(),
            "--video-id is not supported in Cosmoxyn Loom"
        );
    }

    #[test]
    fn the_title_prefers_the_flag_then_the_project_then_the_file_name() {
        let dir = tempfile::tempdir().unwrap();
        let video = dir.path().join("team-demo.mp4");
        assert_eq!(share_title(Some(" Launch ".into()), None, &video), "Launch");
        assert_eq!(share_title(Some(" ".into()), None, &video), "team-demo");
        assert_eq!(share_title(None, Some(dir.path()), &video), "team-demo");
    }

    #[test]
    fn recorded_at_is_an_rfc3339_utc_time() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.mp4");
        std::fs::write(&file, b"x").unwrap();
        let stamp = recorded_at(&file).unwrap();
        assert!(stamp.ends_with('Z'), "{stamp}");
        assert!(chrono::DateTime::parse_from_rfc3339(&stamp).is_ok());
        assert_eq!(recorded_at(&dir.path().join("missing")), None);
    }

    #[test]
    fn progress_events_carry_the_phase_and_percent() {
        let event = UploadEvent::Progress {
            phase: serde_json::to_value(loom_core::youtube::state::Phase::Uploading).unwrap(),
            percent: 42,
        };
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            json!({ "type": "progress", "phase": "uploading", "percent": 42 })
        );
        let uploaded = UploadEvent::Uploaded {
            id: "w1",
            link: "http://127.0.0.1:9/v/w1",
            youtube_video_id: "abcdefghijk",
            record_status: "saved",
        };
        assert_eq!(
            serde_json::to_value(uploaded).unwrap(),
            json!({
                "type": "uploaded",
                "id": "w1",
                "link": "http://127.0.0.1:9/v/w1",
                "youtubeVideoId": "abcdefghijk",
                "recordStatus": "saved",
            })
        );
    }
}
