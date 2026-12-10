use std::sync::Arc;

use cap_project::RecordingMeta;

use super::*;
use crate::{
    loom_mock::rt,
    youtube::{
        core_types::testing::client,
        fake::{self, Script},
        job::testing::{API_KEY, Rig, TEST_CHUNK, file_bytes, read},
        keychain::MemoryKeychain,
    },
};

fn context(rig: &Rig, refresh_token: Option<&str>) -> ShareContext {
    let secrets = Arc::new(match refresh_token {
        Some(token) => MemoryKeychain::holding(token),
        None => MemoryKeychain::default(),
    });
    let mut context = ShareContext::new(Endpoints::with_base(&rig.google.url), client(), secrets);
    context.policy = RetryPolicy::FAST;
    context.chunk_size = TEST_CHUNK;
    context
}

fn new_project(rig: &Rig, name: &str, size: u64) -> PathBuf {
    let project = rig.project(name, "Quarterly demo ✨", size);
    std::fs::remove_file(project.join(state::STATE_FILE)).unwrap();
    project
}

fn request(rig: &Rig, project: &Path) -> ShareRequest {
    ShareRequest {
        project: project.to_path_buf(),
        output: project.join("output/result.mp4"),
        title: "Quarterly demo ✨".into(),
        duration_secs: 12.4,
        recorded_at: Some("2026-12-10T09:12:00Z".into()),
        server_url: rig.server.url.clone(),
        api_key: API_KEY.into(),
        owner_id: String::new(),
    }
}

fn quiet() -> impl Fn(Progress) + Send + Sync {
    |_| {}
}

#[test]
fn a_new_project_uploads_once_and_returns_the_watch_link() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "fresh", 1_500_000);
        let context = context(&rig, Some("refresh-saved"));

        let outcome = upload_and_record(
            &context,
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(outcome.watch_id, "w1");
        assert_eq!(outcome.watch_url, format!("{}/v/w1", rig.server.url));
        assert!(!outcome.watch_url.contains("youtu"));
        let completed = fake::lock(&rig.google_state).completed();
        assert_eq!(completed.len(), 1);
        assert_eq!(completed[0].0, outcome.youtube_video_id);
        assert_eq!(completed[0].1, file_bytes(5, 1_500_000));
        let saved = read(&project);
        assert_eq!(saved.origin, Origin::Cli);
        assert_eq!(saved.phase, Phase::Shared);
        assert_eq!(saved.youtube.channel_id, fake::FAKE_CHANNEL_ID);
        let posts = fake::lock(&rig.server_state).posts.clone();
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0]["title"], "Quarterly demo ✨");
        assert_eq!(posts[0]["durationSec"], 12);
        assert_eq!(
            posts[0]["link"],
            format!("https://youtu.be/{}", outcome.youtube_video_id)
        );
        assert!(posts[0].get("transcript").is_none());
        let sharing = RecordingMeta::load_for_project(&project)
            .unwrap()
            .sharing
            .unwrap();
        assert_eq!(sharing.link, outcome.watch_url);
        assert_eq!(sharing.id, "w1");
    });
}

#[test]
fn a_shared_project_returns_its_link_without_any_request() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "again", 600_000);
        let context = context(&rig, Some("refresh-saved"));
        let first = upload_and_record(
            &context,
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();
        let google_requests = rig.google.requests().len();
        let server_requests = rig.server.requests().len();

        let fresh_context = self::context(&rig, Some("refresh-saved"));
        let second = upload_and_record(
            &fresh_context,
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(second, first);
        assert_eq!(rig.google.requests().len(), google_requests);
        assert_eq!(rig.server.requests().len(), server_requests);
    });
}

#[test]
fn a_pending_record_is_sent_on_the_next_run_without_touching_youtube() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "pending", 700_000);
        fake::lock(&rig.server_state).fail_with = Some(503);
        let context = context(&rig, Some("refresh-saved"));

        let error = upload_and_record(
            &context,
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert!(matches!(error, ShareError::ServerPending(_)), "{error:?}");
        assert!(error.message().contains("Run the same command again"));
        let saved = read(&project);
        assert_eq!(saved.phase, Phase::SavingLink);
        assert!(saved.youtube.video_id.is_some());
        let google_requests = rig.google.requests().len();

        fake::lock(&rig.server_state).fail_with = None;
        let fresh_context = self::context(&rig, Some("refresh-saved"));
        let outcome = upload_and_record(
            &fresh_context,
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(rig.google.requests().len(), google_requests);
        assert_eq!(fake::lock(&rig.server_state).records.len(), 1);
        assert_eq!(Some(outcome.youtube_video_id), saved.youtube.video_id);
        assert_eq!(read(&project).phase, Phase::Shared);
    });
}

#[test]
fn a_share_the_app_started_is_resumed_on_the_same_channel() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = rig.project("from-app", "From the app", 900_000);
        let context = context(&rig, Some("refresh-saved"));

        let outcome = upload_and_record(
            &context,
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(outcome.watch_id, "w1");
        let saved = read(&project);
        assert_eq!(saved.origin, Origin::Editor);
        assert_eq!(saved.title, "From the app");
        assert_eq!(saved.phase, Phase::Shared);
    });
}

#[test]
fn a_failed_share_is_queued_again() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "failed", 400_000);
        let mut failed = LoomUpload::rendering(
            Origin::Cli,
            "Quarterly demo ✨",
            fake::FAKE_CHANNEL_ID,
            fake::FAKE_CHANNEL_TITLE,
            &rig.server.url,
            "",
        );
        failed.file =
            Some(state::file_identity(&project.join("output/result.mp4"), &project).unwrap());
        failed.fail(StoredError::new("quota_exceeded", "quota"));
        state::write(&project, &failed).unwrap();
        let context = context(&rig, Some("refresh-saved"));

        let outcome = upload_and_record(
            &context,
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(outcome.watch_id, "w1");
        assert_eq!(read(&project).last_error, None);
    });
}

#[test]
fn a_short_recording_is_refused_before_any_request() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "short", 10_000);
        let context = context(&rig, Some("refresh-saved"));
        for duration in [0.5, 0.0, f64::NAN] {
            let mut short = request(&rig, &project);
            short.duration_secs = duration;
            let error = upload_and_record(&context, &short, &Stop::default(), &quiet())
                .await
                .unwrap_err();
            assert_eq!(error, ShareError::TooShort);
            assert_eq!(error.message(), "Recording is too short to share");
        }
        assert!(rig.google.requests().is_empty());
        assert!(!project.join(state::STATE_FILE).exists());
    });
}

#[test]
fn no_api_key_means_not_signed_in() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "signed-out", 10_000);
        let mut signed_out = request(&rig, &project);
        signed_out.api_key = " ".into();
        let error = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &signed_out,
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert_eq!(error, ShareError::NotSignedIn);
        assert_eq!(
            error.message(),
            "Not signed in to Cosmoxyn Loom. Open the app and click Sign in."
        );
        assert!(rig.google.requests().is_empty());
    });
}

#[test]
fn no_refresh_token_means_youtube_is_not_connected() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "no-token", 10_000);
        let error = upload_and_record(
            &context(&rig, None),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert_eq!(error, ShareError::YouTube(YouTubeError::NotConnected));
        assert_eq!(
            error.message(),
            "YouTube is not connected. Open Cosmoxyn Loom → Settings → YouTube → Connect."
        );
        assert!(fake::lock(&rig.google_state).sessions.is_empty());
        assert!(!project.join(state::STATE_FILE).exists());
    });
}

#[test]
fn a_project_the_app_is_uploading_is_busy() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "busy", 10_000);
        let _held = state::try_lock(&project).unwrap();
        let error = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert_eq!(error, ShareError::Busy);
        assert!(rig.google.requests().is_empty());
    });
}

#[test]
fn a_project_the_app_is_rendering_is_busy_until_the_render_goes_stale() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "rendering", 400_000);
        let rendering = LoomUpload::rendering(
            Origin::Library,
            "Quarterly demo ✨",
            fake::FAKE_CHANNEL_ID,
            fake::FAKE_CHANNEL_TITLE,
            &rig.server.url,
            "user-1",
        );
        state::write(&project, &rendering).unwrap();
        let context = context(&rig, Some("refresh-saved"));

        let error = upload_and_record(
            &context,
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert_eq!(error, ShareError::Busy);
        assert!(rig.google.requests().is_empty());

        let mut stale = read(&project);
        stale.updated_at = state::now_millis() - LIVE_RENDER_MS - 1;
        std::fs::write(
            project.join(state::STATE_FILE),
            serde_json::to_vec(&stale).unwrap(),
        )
        .unwrap();
        let outcome = upload_and_record(
            &context,
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();
        assert_eq!(outcome.watch_id, "w1");
        assert_eq!(read(&project).origin, Origin::Cli);
    });
}

#[test]
fn a_bare_video_shares_through_a_scratch_project_that_is_removed() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let video = rig.root.path().join("clip.mp4");
        std::fs::write(&video, file_bytes(9, 300_000)).unwrap();
        let scratch = ScratchProject::for_video(&video, "Clip").unwrap();
        let project = scratch.project().to_path_buf();
        assert_eq!(
            std::fs::read(scratch.output()).unwrap(),
            file_bytes(9, 300_000)
        );
        assert_eq!(
            RecordingMeta::load_for_project(&project)
                .unwrap()
                .pretty_name,
            "Clip"
        );
        let mut bare = request(&rig, &project);
        bare.output = scratch.output();
        bare.title = "Clip".into();

        let outcome = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &bare,
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert!(outcome.watch_url.ends_with("/v/w1"));
        drop(scratch);
        assert!(!project.exists());
        assert!(video.exists());
    });
}

#[test]
fn every_failure_has_the_cli_message() {
    let quota = ShareError::Failed(StoredError::new("quota_exceeded", "403"));
    assert_eq!(
        quota.message(),
        "YouTube daily limit reached. Try again tomorrow."
    );
    let limit = ShareError::YouTube(YouTubeError::UploadLimitExceeded);
    assert_eq!(
        limit.message(),
        "YouTube daily limit reached. Try again tomorrow."
    );
    let denied = ShareError::YouTube(YouTubeError::Keychain(KeychainError::AccessDenied));
    assert_eq!(
        denied.message(),
        "Allow Cosmoxyn Loom to use the keychain, then try again."
    );
    let reconnect = ShareError::Failed(StoredError::new("reconnect_required", "gone"));
    assert_eq!(
        reconnect.message(),
        "YouTube is not connected. Open Cosmoxyn Loom → Settings → YouTube → Connect."
    );
    let http = ShareError::YouTube(YouTubeError::Http {
        status: 400,
        reason: Some("invalidTitle".into()),
        message: "Bad title".into(),
    });
    assert_eq!(http.message(), "YouTube said: Bad title");
    let unknown = ShareError::Failed(StoredError::new("weird", ""));
    assert_eq!(unknown.message(), "Sharing failed (weird)");
    let pending = ShareError::ServerPending(StoredError::new("signed_out", "no key"));
    assert!(pending.message().contains("Not signed in to Cosmoxyn Loom"));
    assert_eq!(ShareError::Busy.code(), "busy");
    for error in [quota, limit, denied, reconnect, http, unknown, pending] {
        assert!(!error.message().contains("Cap"), "{error:?}");
    }
}

#[test]
fn same_server_ignores_a_trailing_slash() {
    assert!(same_server("http://127.0.0.1:9/", " http://127.0.0.1:9"));
    assert!(!same_server("http://127.0.0.1:9", "http://127.0.0.1:10"));
}

fn stop_after(stop: Arc<Stop>, bytes: u64) -> impl Fn(Progress) + Send + Sync {
    move |progress: Progress| {
        if progress.bytes >= bytes {
            stop.request(job::StopReason::Shutdown);
        }
    }
}

fn inserts(rig: &Rig) -> usize {
    rig.upload_requests()
        .iter()
        .filter(|request| request.method == "POST")
        .count()
}

fn data_ranges(rig: &Rig) -> Vec<String> {
    rig.upload_requests()
        .iter()
        .filter(|request| request.method == "PUT" && !request.body.is_empty())
        .map(job::testing::content_range)
        .collect()
}

fn bare_request(rig: &Rig, scratch: &ScratchProject, title: &str) -> ShareRequest {
    let mut bare = request(rig, scratch.project());
    bare.output = scratch.output();
    bare.title = title.into();
    bare
}

fn scratch_folders(root: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(root)
        .unwrap()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with("loom-share-"))
        .collect();
    names.sort();
    names
}

fn age(path: &Path, days: u64) {
    let when =
        std::time::SystemTime::now() - std::time::Duration::from_secs(days * 24 * 60 * 60 + 60);
    std::fs::File::open(path)
        .unwrap()
        .set_modified(when)
        .unwrap();
}

#[test]
fn a_bare_video_whose_record_is_pending_is_not_uploaded_to_youtube_twice() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let scratch_root = tempfile::tempdir().unwrap();
        let video = rig.root.path().join("clip.mp4");
        std::fs::write(&video, file_bytes(9, 300_000)).unwrap();
        fake::lock(&rig.server_state).fail_with = Some(500);

        let scratch = ScratchProject::for_video_in(scratch_root.path(), &video, "Clip").unwrap();
        let first_dir = scratch.project().to_path_buf();
        let error = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &bare_request(&rig, &scratch, "Clip"),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert!(matches!(error, ShareError::ServerPending(_)), "{error:?}");
        assert!(error.message().contains("Run the same command again"));
        drop(scratch);
        assert!(first_dir.exists());
        assert!(read(&first_dir).youtube.video_id.is_some());

        fake::lock(&rig.server_state).fail_with = None;
        let scratch = ScratchProject::for_video_in(scratch_root.path(), &video, "Clip").unwrap();
        assert_eq!(scratch.project(), first_dir);
        let outcome = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &bare_request(&rig, &scratch, "Clip"),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(inserts(&rig), 1);
        assert_eq!(fake::lock(&rig.server_state).records.len(), 1);
        assert_eq!(outcome.watch_id, "w1");
        drop(scratch);
        assert!(scratch_folders(scratch_root.path()).is_empty());
        assert!(video.exists());
    });
}

#[test]
fn a_bare_video_stopped_mid_upload_resumes_on_the_next_run() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let scratch_root = tempfile::tempdir().unwrap();
        let video = rig.root.path().join("long.mp4");
        std::fs::write(&video, file_bytes(4, 3 * TEST_CHUNK)).unwrap();

        let scratch = ScratchProject::for_video_in(scratch_root.path(), &video, "Long").unwrap();
        let stop = Arc::new(Stop::default());
        let error = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &bare_request(&rig, &scratch, "Long"),
            &stop,
            &stop_after(stop.clone(), 2 * TEST_CHUNK),
        )
        .await
        .unwrap_err();
        assert_eq!(error, ShareError::Stopped);
        assert!(error.message().contains("Run the same command again"));
        drop(scratch);
        assert_eq!(scratch_folders(scratch_root.path()).len(), 1);

        let scratch = ScratchProject::for_video_in(scratch_root.path(), &video, "Long").unwrap();
        upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &bare_request(&rig, &scratch, "Long"),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(inserts(&rig), 1);
        let ranges = data_ranges(&rig);
        assert!(
            ranges
                .last()
                .unwrap()
                .starts_with(&format!("bytes {}-", 2 * TEST_CHUNK)),
            "{ranges:?}"
        );
        assert_eq!(
            fake::lock(&rig.google_state).completed()[0].1,
            file_bytes(4, 3 * TEST_CHUNK)
        );
        assert_eq!(fake::lock(&rig.server_state).records.len(), 1);
        drop(scratch);
        assert!(scratch_folders(scratch_root.path()).is_empty());
    });
}

#[test]
fn a_bare_video_that_changed_gets_a_fresh_scratch_project() {
    let root = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let video = source.path().join("clip.mp4");
    std::fs::write(&video, file_bytes(1, 10_000)).unwrap();
    let first = ScratchProject::for_video_in(root.path(), &video, "Clip").unwrap();
    let dir = first.project().to_path_buf();
    let mut held = LoomUpload::rendering(Origin::Cli, "Clip", "UC", "Ana", "http://x", "");
    held.youtube.video_id = Some("abcdefghijk".into());
    state::write(&dir, &held).unwrap();
    drop(first);
    assert!(dir.exists());

    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(&video, file_bytes(2, 12_000)).unwrap();
    let second = ScratchProject::for_video_in(root.path(), &video, "Clip").unwrap();
    assert_eq!(second.project(), dir);
    assert_eq!(
        std::fs::read(second.output()).unwrap(),
        file_bytes(2, 12_000)
    );
    assert!(state::read(&dir).unwrap().is_none());
    assert_eq!(scratch_folders(root.path()).len(), 1);
}

#[test]
fn two_different_videos_never_share_a_scratch_project() {
    let root = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let one = source.path().join("one.mp4");
    let two = source.path().join("two.mp4");
    std::fs::write(&one, file_bytes(1, 1_000)).unwrap();
    std::fs::write(&two, file_bytes(1, 1_000)).unwrap();
    let first = ScratchProject::for_video_in(root.path(), &one, "One").unwrap();
    let second = ScratchProject::for_video_in(root.path(), &two, "Two").unwrap();
    assert_ne!(first.project(), second.project());
    let name = first
        .project()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert!(
        name.starts_with("loom-share-") && name.ends_with(".cap"),
        "{name}"
    );
    assert_eq!(name.len(), "loom-share-".len() + 16 + ".cap".len());
}

#[test]
fn a_scratch_project_in_use_by_another_run_is_kept_and_reported_busy() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let root = tempfile::tempdir().unwrap();
        let video = rig.root.path().join("clip.mp4");
        std::fs::write(&video, file_bytes(3, 50_000)).unwrap();
        let running = ScratchProject::for_video_in(root.path(), &video, "Clip").unwrap();
        let held = state::try_lock(running.project()).unwrap();

        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&video, file_bytes(5, 60_000)).unwrap();
        let second = ScratchProject::for_video_in(root.path(), &video, "Clip").unwrap();
        assert_eq!(second.project(), running.project());
        let error = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &bare_request(&rig, &second, "Clip"),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert_eq!(error, ShareError::Busy);
        drop(second);
        assert!(running.project().exists());
        assert!(running.output().exists());
        drop(held);
        drop(running);
        assert!(scratch_folders(root.path()).is_empty());
    });
}

#[test]
fn a_bare_video_that_never_reached_youtube_leaves_no_scratch_project() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let root = tempfile::tempdir().unwrap();
        let video = rig.root.path().join("clip.mp4");
        std::fs::write(&video, file_bytes(3, 50_000)).unwrap();
        let scratch = ScratchProject::for_video_in(root.path(), &video, "Clip").unwrap();
        let error = upload_and_record(
            &context(&rig, None),
            &bare_request(&rig, &scratch, "Clip"),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert_eq!(error, ShareError::YouTube(YouTubeError::NotConnected));
        drop(scratch);
        assert!(scratch_folders(root.path()).is_empty());
    });
}

#[test]
fn stale_scratch_projects_are_swept() {
    let root = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let make = |name: &str, upload: Option<LoomUpload>, days: u64| {
        let dir = root.path().join(name);
        std::fs::create_dir_all(dir.join("output")).unwrap();
        std::fs::write(dir.join("output/result.mp4"), b"partial").unwrap();
        if let Some(upload) = upload {
            state::write(&dir, &upload).unwrap();
        }
        age(&dir, days);
        dir
    };
    let held = || {
        let mut upload = LoomUpload::rendering(Origin::Cli, "Clip", "UC", "Ana", "http://x", "");
        upload.phase = Phase::SavingLink;
        upload.youtube.video_id = Some("abcdefghijk".into());
        upload
    };
    let session = || {
        let mut upload = LoomUpload::rendering(Origin::Cli, "Clip", "UC", "Ana", "http://x", "");
        upload.phase = Phase::Uploading;
        upload.youtube.session_url = Some("https://example.invalid/s".into());
        upload
    };
    let old_partial = make("loom-share-deadbeefdeadbeef.cap", None, 2);
    let old_build = make("loom-share-0123456789abcdef.part-0000", None, 2);
    let young_partial = make("loom-share-1111111111111111.cap", None, 0);
    let old_session = make("loom-share-2222222222222222.cap", Some(session()), 8);
    let recent_session = make("loom-share-3333333333333333.cap", Some(session()), 3);
    let held_record = make("loom-share-4444444444444444.cap", Some(held()), 20);
    let ancient_record = make("loom-share-5555555555555555.cap", Some(held()), 31);
    let busy = make("loom-share-6666666666666666.cap", None, 5);
    let lock = state::try_lock(&busy).unwrap();
    age(&busy, 5);
    let unrelated = root.path().join("not-loom");
    std::fs::create_dir(&unrelated).unwrap();
    age(&unrelated, 90);

    let video = source.path().join("new.mp4");
    std::fs::write(&video, b"new video").unwrap();
    let fresh = ScratchProject::for_video_in(root.path(), &video, "New").unwrap();

    assert!(!old_partial.exists());
    assert!(!old_build.exists());
    assert!(!old_session.exists());
    assert!(!ancient_record.exists());
    assert!(young_partial.exists());
    assert!(recent_session.exists());
    assert!(held_record.exists());
    assert!(busy.exists());
    assert!(unrelated.exists());
    assert!(fresh.project().exists());
    drop(lock);
}

#[test]
fn a_cli_run_without_a_user_id_keeps_the_apps_owner() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = rig.project("from-app", "From the app", 300_000);
        assert_eq!(read(&project).server.owner_id, "user-1");
        fake::lock(&rig.server_state).fail_with = Some(500);

        let error = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert!(matches!(error, ShareError::ServerPending(_)), "{error:?}");
        assert_eq!(read(&project).server.owner_id, "user-1");

        let again = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert!(matches!(again, ShareError::ServerPending(_)), "{again:?}");
        assert_eq!(read(&project).server.owner_id, "user-1");
        assert_eq!(inserts(&rig), 1);
    });
}

#[test]
fn a_cli_run_with_a_user_id_records_it_as_the_owner() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "owned", 300_000);
        let mut owned = request(&rig, &project);
        owned.owner_id = "user-7".into();
        upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &owned,
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();
        assert_eq!(read(&project).server.owner_id, "user-7");
    });
}

#[test]
fn a_stopped_cli_share_resumes_from_the_confirmed_byte() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "stop", 3 * TEST_CHUNK);
        let stop = Arc::new(Stop::default());

        let error = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &stop,
            &stop_after(stop.clone(), 2 * TEST_CHUNK),
        )
        .await
        .unwrap_err();
        assert_eq!(error, ShareError::Stopped);
        let saved = read(&project);
        assert_eq!(saved.phase, Phase::Uploading);
        assert_eq!(saved.youtube.bytes_confirmed, 2 * TEST_CHUNK);
        let session = saved.youtube.session_url.clone().unwrap();
        let before = rig.upload_requests().len();

        let outcome = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(inserts(&rig), 1);
        let after = rig.upload_requests();
        assert_eq!(after[before].method, "PUT");
        assert!(session.ends_with(after[before].path()));
        let resumed: Vec<String> = after[before..]
            .iter()
            .filter(|request| !request.body.is_empty())
            .map(job::testing::content_range)
            .collect();
        assert_eq!(
            resumed,
            vec![format!(
                "bytes {}-{}/{}",
                2 * TEST_CHUNK,
                3 * TEST_CHUNK - 1,
                3 * TEST_CHUNK
            )]
        );
        assert_eq!(fake::lock(&rig.server_state).records.len(), 1);
        assert_eq!(outcome.watch_id, "w1");
        assert_eq!(read(&project).attempts, 0);
    });
}

#[test]
fn a_cli_resume_on_another_channel_drops_the_session() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "moved", 400_000);
        let mut uploading = LoomUpload::rendering(
            Origin::Cli,
            "Quarterly demo ✨",
            "UCother",
            "Someone else",
            &rig.server.url,
            "",
        );
        uploading.phase = Phase::Uploading;
        uploading.file =
            Some(state::file_identity(&project.join("output/result.mp4"), &project).unwrap());
        let old_session = format!("{}/upload/session/99", rig.google.url);
        uploading.youtube.session_url = Some(old_session);
        uploading.youtube.session_started_at = Some(state::now_millis());
        uploading.youtube.bytes_confirmed = TEST_CHUNK;
        uploading.attempts = 4;
        state::write(&project, &uploading).unwrap();

        let outcome = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(rig.google.count("PUT", "/upload/session/99"), 0);
        assert_eq!(inserts(&rig), 1);
        let saved = read(&project);
        assert_eq!(saved.youtube.channel_id, fake::FAKE_CHANNEL_ID);
        assert_eq!(saved.youtube.channel_title, fake::FAKE_CHANNEL_TITLE);
        assert_eq!(saved.phase, Phase::Shared);
        assert_eq!(
            fake::lock(&rig.google_state).completed()[0].1,
            file_bytes(5, 400_000)
        );
        assert_eq!(outcome.watch_id, "w1");
    });
}

#[test]
fn a_cli_resume_on_the_same_channel_keeps_the_session() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "paused", 3 * TEST_CHUNK);
        let stop = Arc::new(Stop::default());
        upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &stop,
            &stop_after(stop.clone(), TEST_CHUNK),
        )
        .await
        .unwrap_err();
        let mut paused = read(&project);
        paused.phase = Phase::Paused;
        paused.attempts = 3;
        paused.last_error = Some(StoredError::new("network", "offline"));
        state::write(&project, &paused).unwrap();

        upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(inserts(&rig), 1);
        let saved = read(&project);
        assert_eq!(saved.phase, Phase::Shared);
        assert_eq!(saved.last_error, None);
    });
}

#[test]
fn a_shared_project_re_exported_shares_the_new_file() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "re-export", 300_000);
        let first = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        job::testing::rewrite(&project, 7, 500_000);
        let second = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(inserts(&rig), 2);
        assert_eq!(fake::lock(&rig.server_state).records.len(), 2);
        assert_ne!(second.watch_id, first.watch_id);
        assert_ne!(second.youtube_video_id, first.youtube_video_id);
        let completed = fake::lock(&rig.google_state).completed();
        assert_eq!(completed[1].1, file_bytes(7, 500_000));
        let sharing = RecordingMeta::load_for_project(&project)
            .unwrap()
            .sharing
            .unwrap();
        assert_eq!(sharing.link, second.watch_url);
    });
}

#[test]
fn a_held_record_is_sent_to_the_server_the_cli_is_signed_in_to() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "moved-server", 300_000);
        let mut held = LoomUpload::rendering(
            Origin::Cli,
            "Quarterly demo ✨",
            fake::FAKE_CHANNEL_ID,
            fake::FAKE_CHANNEL_TITLE,
            "http://127.0.0.1:9",
            "",
        );
        held.phase = Phase::Failed;
        held.file =
            Some(state::file_identity(&project.join("output/result.mp4"), &project).unwrap());
        held.youtube.video_id = Some("heldVideo01".into());
        held.last_error = Some(StoredError::new("signed_out", "no key"));
        state::write(&project, &held).unwrap();

        let outcome = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();

        assert_eq!(outcome.youtube_video_id, "heldVideo01");
        assert!(rig.upload_requests().is_empty());
        assert_eq!(read(&project).server.server_url, rig.server.url);
        assert_eq!(fake::lock(&rig.server_state).records.len(), 1);
    });
}

#[test]
fn a_shared_state_without_a_saved_link_shares_again() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "half", 300_000);
        let mut broken = LoomUpload::rendering(
            Origin::Cli,
            "Quarterly demo ✨",
            fake::FAKE_CHANNEL_ID,
            fake::FAKE_CHANNEL_TITLE,
            &rig.server.url,
            "",
        );
        broken.phase = Phase::Shared;
        broken.file =
            Some(state::file_identity(&project.join("output/result.mp4"), &project).unwrap());
        state::write(&project, &broken).unwrap();

        let outcome = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();
        assert_eq!(outcome.watch_id, "w1");
        assert_eq!(inserts(&rig), 1);
    });
}

#[test]
fn a_missing_or_empty_video_is_reported_before_youtube_is_touched() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "empty", 10_000);
        std::fs::write(project.join("output/result.mp4"), b"").unwrap();
        let error = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert_eq!(error.code(), "file_missing");
        assert_eq!(error.message(), "The video file is missing.");
        std::fs::remove_file(project.join("output/result.mp4")).unwrap();
        let missing = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert_eq!(missing.code(), "file_missing");
        assert!(rig.google.requests().is_empty());
    });
}

#[test]
fn a_session_connection_is_reused_without_a_second_channels_call() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let context = context(&rig, Some("refresh-saved"));
        for name in ["one", "two"] {
            let project = new_project(&rig, name, 100_000);
            upload_and_record(
                &context,
                &request(&rig, &project),
                &Stop::default(),
                &quiet(),
            )
            .await
            .unwrap();
        }
        assert_eq!(rig.google.count("GET", "/youtube/v3/channels"), 1);
        assert_eq!(inserts(&rig), 2);
    });
}

#[test]
fn session_connections_store_save_clear_and_mark() {
    let store = SessionConnections::default();
    assert!(store.current().is_none());
    assert!(!store.mark_needs_reconnect());
    let connection = crate::youtube::core_types::testing::connection();
    assert!(store.save(&connection));
    assert_eq!(store.current(), Some(connection.clone()));
    assert!(store.mark_needs_reconnect());
    assert!(store.current().unwrap().needs_reconnect);
    assert!(store.clear());
    assert!(store.current().is_none());
}

fn key_checks(rig: &Rig) -> usize {
    rig.server
        .requests()
        .iter()
        .filter(|request| request.method == "GET" && request.path() == "/api/me")
        .count()
}

#[test]
fn a_revoked_key_is_refused_before_any_youtube_request() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "revoked", 700_000);
        let mut revoked = request(&rig, &project);
        revoked.api_key = "k-revoked".into();
        let error = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &revoked,
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert_eq!(error, ShareError::NotSignedIn);
        assert_eq!(key_checks(&rig), 1);
        assert!(rig.google.requests().is_empty());
        assert!(fake::lock(&rig.server_state).posts.is_empty());
        assert!(!project.join(state::STATE_FILE).exists());

        let outcome = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap();
        assert_eq!(key_checks(&rig), 2);
        assert_eq!(fake::lock(&rig.google_state).completed().len(), 1);
        assert_eq!(outcome.watch_id, "w1");
    });
}

#[test]
fn a_key_check_that_gets_no_clear_answer_still_uploads() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "asleep", 700_000);
        fake::lock(&rig.server_state).fail_with = Some(503);
        let error = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert!(matches!(error, ShareError::ServerPending(_)), "{error:?}");
        assert_eq!(key_checks(&rig), 1);
        assert_eq!(fake::lock(&rig.google_state).completed().len(), 1);
    });
}

#[test]
fn a_video_already_on_youtube_skips_the_key_check() {
    rt().block_on(async {
        let rig = Rig::start(Script::default()).await;
        let project = new_project(&rig, "held", 700_000);
        fake::lock(&rig.server_state).fail_with = Some(503);
        upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &request(&rig, &project),
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        fake::lock(&rig.server_state).fail_with = None;
        let checks = key_checks(&rig);

        let mut revoked = request(&rig, &project);
        revoked.api_key = "k-revoked".into();
        let error = upload_and_record(
            &context(&rig, Some("refresh-saved")),
            &revoked,
            &Stop::default(),
            &quiet(),
        )
        .await
        .unwrap_err();
        assert!(
            matches!(&error, ShareError::ServerPending(stored) if stored.code == "signed_out"),
            "{error:?}"
        );
        assert_eq!(key_checks(&rig), checks);
    });
}
