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
