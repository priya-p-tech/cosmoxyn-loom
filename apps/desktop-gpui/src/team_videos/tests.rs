use std::{
    sync::{Arc, Mutex},
    time::Instant,
};

use gpui::{AppContext as _, Entity, VisualTestContext};
use serde_json::{Value, json};

use super::*;
use crate::{
    loom_mock::{MockHttp, Reply, Request, TempStore},
    team_api::Person,
    theme::Theme,
};

const VIDEO_LIST: &str = include_str!("../../../../loom-server/contract/fixtures/video-list.json");
const VIDEO_DETAIL: &str =
    include_str!("../../../../loom-server/contract/fixtures/video-detail.json");
const COMMENT_LIST: &str =
    include_str!("../../../../loom-server/contract/fixtures/comment-list.json");

const MINE: &str = "Q2xk3_9aZtLm0PqR";
const THEIRS: &str = "b7Yt0-QnW4eRz9Xc";
const OLDER: &str = "c8Zu1-RoX5fSa0Yd";
const MINE_WATCH: &str = "https://cosmoxyn-loom-api.onrender.com/v/Q2xk3_9aZtLm0PqR";

fn json_fixture(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

fn video(id: &str) -> Video {
    Video {
        id: id.into(),
        watch_url: format!("https://loom.example/v/{id}"),
        title: "Demo".into(),
        duration_sec: 75,
        owner: Person {
            email: "ana@cosmoxyn.com".into(),
            name: Some("Ana Rao".into()),
        },
        is_owner: true,
        has_transcript: false,
        comment_count: 0,
        created_at: "2026-12-10T09:20:11.000Z".into(),
        transcript: None,
    }
}

#[test]
fn format_timestamp_m_ss_and_h_mm_ss() {
    for (secs, duration, expected) in [
        (0, 600, "0:00"),
        (134, 600, "2:14"),
        (3599, 3599, "59:59"),
        (134, 3725, "0:02:14"),
        (3600, 3725, "1:00:00"),
        (3725, 3725, "1:02:05"),
        (134, 0, "2:14"),
    ] {
        assert_eq!(
            format_timestamp(secs, duration),
            expected,
            "{secs} {duration}"
        );
    }
    assert_eq!(format_timestamp(3725, 0), "1:02:05");
}

#[test]
fn null_time_comment_opens_watch_url_without_t() {
    assert_eq!(comment_url(MINE_WATCH, None), MINE_WATCH);
    assert_eq!(
        comment_url(MINE_WATCH, Some(134)),
        format!("{MINE_WATCH}?t=134")
    );
    assert_eq!(
        comment_url(MINE_WATCH, Some(0)),
        format!("{MINE_WATCH}?t=0")
    );
    assert_eq!(
        comment_url("https://loom.example/v/x?ref=app", Some(5)),
        "https://loom.example/v/x?ref=app&t=5"
    );
    assert_eq!(comment_url("not a url", Some(5)), "not a url");
}

#[test]
fn transcript_preview_keeps_the_first_thousand_chars() {
    assert_eq!(transcript_preview("  "), None);
    assert_eq!(transcript_preview(" short \n"), Some("short".into()));
    let exact = "é".repeat(TRANSCRIPT_PREVIEW);
    assert_eq!(transcript_preview(&exact), Some(exact.clone()));
    let long = "é".repeat(TRANSCRIPT_PREVIEW + 5);
    let preview = transcript_preview(&long).unwrap();
    assert_eq!(preview.chars().count(), TRANSCRIPT_PREVIEW + 1);
    assert!(preview.ends_with('…'));
}

#[test]
fn subtitle_shows_owner_date_and_length() {
    assert_eq!(
        video_date("2026-12-10T09:20:11.000Z", &chrono::Utc).as_deref(),
        Some("Dec 10, 2026")
    );
    assert_eq!(video_date("yesterday", &chrono::Utc), None);
    let mut shown = video("a");
    shown.created_at = "garbage".into();
    assert_eq!(video_subtitle(&shown), "Ana Rao · 1:15");
    shown.owner.name = Some("  ".into());
    shown.duration_sec = 3725;
    assert_eq!(video_subtitle(&shown), "ana@cosmoxyn.com · 1:02:05");
    let dated = video("b");
    let subtitle = video_subtitle(&dated);
    assert!(subtitle.starts_with("Ana Rao · "));
    assert!(subtitle.ends_with(" · 1:15"));
    assert!(subtitle.contains("2026"));
}

#[test]
fn errors_use_the_team_api_strings() {
    assert_eq!(
        error_message(&TeamApiError::SignedOut),
        "Signed out. Sign in again."
    );
    assert_eq!(
        error_message(&TeamApiError::Forbidden),
        tr::loom::team_api::error::forbidden()
    );
    assert_eq!(
        error_message(&TeamApiError::NotFound),
        "This video was deleted."
    );
    assert_eq!(
        error_message(&TeamApiError::Validation("Title can't be empty".into())),
        "Title can't be empty"
    );
    assert_eq!(
        error_message(&TeamApiError::RateLimited),
        "Too many requests. Wait a minute."
    );
    for error in [
        TeamApiError::ServerWaking,
        TeamApiError::Network("timed out".into()),
    ] {
        assert_eq!(error_message(&error), "Can't reach the server.");
    }
    assert_eq!(
        error_message(&TeamApiError::Server(500, "internal".into())),
        "The server had a problem (500)."
    );
    assert_eq!(
        error_message(&TeamApiError::Decode("video".into())),
        "The server had a problem (bad_reply)."
    );
    assert_eq!(empty_message(""), "No videos yet.");
    assert_eq!(empty_message("zebra"), "No videos match.");
}

#[test]
fn the_client_comes_from_the_signed_in_store() {
    let store = TempStore::signed_out();
    assert!(matches!(
        team_api(WakePolicy::FAST),
        Err(TeamApiError::SignedOut)
    ));
    drop(store);
    let _store = TempStore::signed_in("http://127.0.0.1:9/", "key-1", "user-1");
    assert!(team_api(WakePolicy::FAST).is_ok());
}

#[derive(Default)]
struct Server {
    deleted: Vec<String>,
    list_status: Option<u16>,
    list_delay: Option<Duration>,
}

fn second_page() -> Value {
    let mut list = json_fixture(VIDEO_LIST);
    let mut item = list["items"][1].clone();
    item["id"] = json!(OLDER);
    item["watchUrl"] = json!(format!("https://cosmoxyn-loom-api.onrender.com/v/{OLDER}"));
    item["title"] = json!("Older video");
    list["items"] = json!([item]);
    list["nextCursor"] = Value::Null;
    list
}

fn team_server(server: &Mutex<Server>, request: &Request) -> Reply {
    let mut server = server.lock().unwrap();
    if request.bearer() != Some("loom-key") {
        return Reply::json(401, json!({ "error": "unauthorized" }));
    }
    let path = request.path().to_string();
    match (request.method.as_str(), path.as_str()) {
        ("GET", "/api/videos") => {
            if let Some(status) = server.list_status {
                return Reply::json(status, json!({ "error": "internal" }));
            }
            let mut list = if request.query("cursor").is_some() {
                second_page()
            } else {
                json_fixture(VIDEO_LIST)
            };
            if let Some(q) = request.query("q") {
                list["items"] = Value::Array(
                    list["items"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|item| {
                            item["title"]
                                .as_str()
                                .unwrap()
                                .to_lowercase()
                                .contains(&q.to_lowercase())
                        })
                        .cloned()
                        .collect(),
                );
                list["nextCursor"] = Value::Null;
            }
            let deleted = server.deleted.clone();
            if let Some(items) = list["items"].as_array_mut() {
                items.retain(|item| !deleted.iter().any(|id| item["id"] == id.as_str()));
            }
            match server.list_delay {
                Some(delay) => Reply::Delay(delay, Box::new(Reply::json(200, list))),
                None => Reply::json(200, list),
            }
        }
        ("GET", "/api/videos/Q2xk3_9aZtLm0PqR") => Reply::json(200, json_fixture(VIDEO_DETAIL)),
        ("GET", "/api/videos/Q2xk3_9aZtLm0PqR/comments") => {
            Reply::json(200, json_fixture(COMMENT_LIST))
        }
        ("GET", path) if path.ends_with("/comments") => Reply::json(200, json!({ "items": [] })),
        ("DELETE", "/api/videos/Q2xk3_9aZtLm0PqR") => {
            server.deleted.push(MINE.into());
            Reply::status(204)
        }
        ("DELETE", _) => Reply::json(403, json!({ "error": "forbidden" })),
        _ => Reply::json(404, json!({ "error": "not_found" })),
    }
}

struct Fixture {
    _store: TempStore,
    runtime: Option<tokio::runtime::Runtime>,
    mock: Option<MockHttp>,
    mock_runtime: Option<tokio::runtime::Runtime>,
    server: Arc<Mutex<Server>>,
}

impl Fixture {
    fn new(signed_in: bool) -> Self {
        let server = Arc::new(Mutex::new(Server::default()));
        let shared = server.clone();
        let mock_runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        let mock = mock_runtime.block_on(MockHttp::start(move |request| {
            team_server(&shared, request)
        }));
        let store = if signed_in {
            TempStore::signed_in(&mock.url, "loom-key", "user-1")
        } else {
            TempStore::signed_out()
        };
        let runtime = crate::auth::store_isolated_runtime(store.file());
        Self {
            _store: store,
            runtime: Some(runtime),
            mock: Some(mock),
            mock_runtime: Some(mock_runtime),
            server,
        }
    }

    fn mock(&self) -> &MockHttp {
        self.mock.as_ref().unwrap()
    }

    fn open<'a>(
        &self,
        cx: &'a mut gpui::TestAppContext,
    ) -> (Entity<SettingsWindow>, &'a mut VisualTestContext) {
        cx.executor().allow_parking();
        let handle = self.runtime.as_ref().unwrap().handle().clone();
        cx.update(|cx| gpui_tokio::init_from_handle(cx, handle));
        cx.update(SignIn::init);
        let cx = cx.add_empty_window();
        let settings = cx.update(|window, cx| {
            cx.new(|cx| {
                let mut settings =
                    SettingsWindow::new_with_theme(Page::TeamVideos, Theme::light(), window, cx);
                settings.team_videos.wake = WakePolicy::FAST;
                settings
            })
        });
        (settings, cx)
    }

    fn list_requests(&self) -> Vec<Request> {
        self.mock()
            .requests()
            .into_iter()
            .filter(|request| request.method == "GET" && request.path() == "/api/videos")
            .collect()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        drop(self.mock.take());
        for runtime in [self.runtime.take(), self.mock_runtime.take()]
            .into_iter()
            .flatten()
        {
            runtime.shutdown_background();
        }
    }
}

fn run_for(
    cx: &mut VisualTestContext,
    limit: Duration,
    mut done: impl FnMut(&mut VisualTestContext) -> bool,
) {
    let deadline = Instant::now() + limit;
    loop {
        cx.run_until_parked();
        if done(cx) || Instant::now() >= deadline {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn read<T>(
    settings: &Entity<SettingsWindow>,
    cx: &mut VisualTestContext,
    read: impl FnOnce(&TeamVideosState) -> T,
) -> T {
    settings.read_with(cx, |settings, _| read(&settings.team_videos))
}

fn ids(settings: &Entity<SettingsWindow>, cx: &mut VisualTestContext) -> Vec<String> {
    read(settings, cx, |state| {
        state.items.iter().map(|video| video.id.clone()).collect()
    })
}

fn idle(settings: &Entity<SettingsWindow>, cx: &mut VisualTestContext) -> bool {
    read(settings, cx, |state| state.load == Load::Idle)
}

fn show(settings: &Entity<SettingsWindow>, cx: &mut VisualTestContext) {
    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_shown(window, cx)
    });
    run_for(cx, Duration::from_secs(5), |cx| idle(settings, cx));
}

fn renders(settings: &Entity<SettingsWindow>, cx: &mut VisualTestContext) {
    settings.update_in(cx, |settings, _window, cx| {
        assert_eq!(settings.render_team_videos(cx).len(), 1);
    });
    cx.run_until_parked();
}

#[gpui::test]
fn lists_newest_first_then_load_more_appends(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(true);
    let (settings, cx) = fixture.open(cx);
    show(&settings, cx);
    assert_eq!(ids(&settings, cx), vec![MINE, THEIRS]);
    assert!(read(&settings, cx, |state| state.loaded
        && state.next_cursor.is_some()
        && state.error.is_none()));
    renders(&settings, cx);

    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_load(Load::More, window, cx);
        settings.team_videos_load(Load::More, window, cx);
    });
    run_for(cx, Duration::from_secs(5), |cx| idle(&settings, cx));
    assert_eq!(ids(&settings, cx), vec![MINE, THEIRS, OLDER]);
    assert!(read(&settings, cx, |state| state.next_cursor.is_none()));
    let requests = fixture.list_requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(
        requests[1].query("cursor"),
        json_fixture(VIDEO_LIST)["nextCursor"]
            .as_str()
            .map(str::to_string)
    );
    assert!(
        requests
            .iter()
            .all(|request| request.bearer() == Some("loom-key"))
    );
    renders(&settings, cx);
}

#[gpui::test]
fn search_is_debounced_sends_q_and_escape_clears_it(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(true);
    let (settings, cx) = fixture.open(cx);
    show(&settings, cx);
    let input = read(&settings, cx, |state| state.search_input.clone());
    for text in ["hin", "हिंदी"] {
        input.update(cx, |input, cx| input.set_text(text, cx));
        settings.update_in(cx, |settings, window, cx| {
            settings.team_videos_search_event(&input, &ui::TextInputEvent::Changed, window, cx);
        });
    }
    cx.run_until_parked();
    assert_eq!(fixture.list_requests().len(), 1);
    cx.executor().advance_clock(SEARCH_DEBOUNCE);
    run_for(cx, Duration::from_secs(5), |cx| {
        idle(&settings, cx) && read(&settings, cx, |state| state.query == "हिंदी")
    });
    run_for(cx, Duration::from_secs(5), |cx| idle(&settings, cx));
    let requests = fixture.list_requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[1].query("q").as_deref(), Some("हिंदी"));
    assert_eq!(ids(&settings, cx), vec![THEIRS]);

    input.update(cx, |input, cx| input.set_text("zebra  ", cx));
    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_search_event(&input, &ui::TextInputEvent::Confirmed, window, cx);
    });
    run_for(cx, Duration::from_secs(5), |cx| idle(&settings, cx));
    assert_eq!(
        fixture.list_requests()[2].query("q").as_deref(),
        Some("zebra")
    );
    assert!(ids(&settings, cx).is_empty());
    renders(&settings, cx);

    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_search_event(&input, &ui::TextInputEvent::Cancelled, window, cx);
    });
    run_for(cx, Duration::from_secs(5), |cx| idle(&settings, cx));
    assert_eq!(input.read_with(cx, |input, _| input.text().to_string()), "");
    let requests = fixture.list_requests();
    assert_eq!(requests.len(), 4);
    assert_eq!(requests[3].query("q"), None);
    assert_eq!(ids(&settings, cx), vec![MINE, THEIRS]);

    cx.executor().advance_clock(SEARCH_DEBOUNCE);
    run_for(cx, Duration::from_millis(200), |_| false);
    assert_eq!(fixture.list_requests().len(), 4);
}

#[gpui::test]
fn copy_link_and_open_use_the_watch_link(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(true);
    let (settings, cx) = fixture.open(cx);
    show(&settings, cx);
    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_copy(MINE, window, cx);
    });
    assert_eq!(
        cx.read_from_clipboard().and_then(|item| item.text()),
        Some(MINE_WATCH.to_string())
    );
    assert_eq!(
        read(&settings, cx, |state| state.copied.clone()),
        Some(MINE.into())
    );
    renders(&settings, cx);
    cx.executor().advance_clock(COPIED_FOR);
    cx.run_until_parked();
    assert_eq!(read(&settings, cx, |state| state.copied.clone()), None);

    settings.update_in(cx, |settings, _window, cx| {
        settings.team_videos_open(MINE_WATCH, cx);
    });
    assert_eq!(cx.opened_url().as_deref(), Some(MINE_WATCH));
    assert!(
        !fixture
            .mock()
            .requests()
            .iter()
            .any(|request| request.target.contains("youtu"))
    );
}

#[gpui::test]
fn comments_load_in_time_order_and_open_the_watch_page_at_their_moment(
    cx: &mut gpui::TestAppContext,
) {
    let fixture = Fixture::new(true);
    let (settings, cx) = fixture.open(cx);
    show(&settings, cx);
    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_toggle(MINE, window, cx);
    });
    let loaded = |cx: &mut VisualTestContext| {
        read(&settings, cx, |state| {
            state
                .details
                .get(MINE)
                .is_some_and(|detail| detail.comments.is_some() && detail.transcript.is_some())
        })
    };
    run_for(cx, Duration::from_secs(5), loaded);
    let (threads, transcript) = read(&settings, cx, |state| {
        let detail = state.details.get(MINE).unwrap();
        (
            detail.comments.clone().unwrap().unwrap(),
            detail.transcript.clone().unwrap().unwrap(),
        )
    });
    let times: Vec<Option<u32>> = threads
        .iter()
        .map(|thread| thread.comment.time_sec)
        .collect();
    assert_eq!(times, vec![None, Some(134), Some(250)]);
    assert_eq!(threads[1].replies.len(), 1);
    assert!(threads[2].comment.deleted);
    assert_eq!(threads[2].replies.len(), 1);
    assert_eq!(
        transcript.as_deref(),
        Some("Open the invoices tab.\nThis total looks wrong.")
    );
    assert_eq!(
        comment_url(MINE_WATCH, threads[1].comment.time_sec),
        format!("{MINE_WATCH}?t=134")
    );
    assert_eq!(
        comment_url(MINE_WATCH, threads[1].replies[0].time_sec),
        MINE_WATCH
    );
    renders(&settings, cx);

    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_toggle(THEIRS, window, cx);
    });
    run_for(cx, Duration::from_secs(5), |cx| {
        read(&settings, cx, |state| {
            state
                .details
                .get(THEIRS)
                .is_some_and(|detail| detail.comments.is_some())
        })
    });
    assert_eq!(
        read(&settings, cx, |state| state.expanded.clone()),
        Some(THEIRS.to_string())
    );
    let theirs = read(&settings, cx, |state| {
        let detail = state.details.get(THEIRS).unwrap();
        (detail.comments.clone(), detail.transcript.clone())
    });
    assert_eq!(theirs.0, Some(Ok(Vec::new())));
    assert_eq!(theirs.1, Some(Ok(None)));
    assert_eq!(
        fixture.mock().count("GET", "/api/videos/b7Yt0-QnW4eRz9Xc"),
        1
    );
    renders(&settings, cx);

    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_toggle(THEIRS, window, cx);
        settings.team_videos_toggle(MINE, window, cx);
    });
    cx.run_until_parked();
    assert_eq!(
        fixture
            .mock()
            .count("GET", "/api/videos/Q2xk3_9aZtLm0PqR/comments"),
        1
    );
}

#[gpui::test]
fn deleting_an_own_video_asks_first_then_removes_the_row(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(true);
    let (settings, cx) = fixture.open(cx);
    show(&settings, cx);

    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_delete(THEIRS, window, cx);
    });
    assert!(!cx.has_pending_prompt());

    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_delete(MINE, window, cx);
    });
    assert!(cx.has_pending_prompt());
    cx.simulate_prompt_answer(tr::common::cancel());
    run_for(cx, Duration::from_millis(200), |_| false);
    assert_eq!(fixture.mock().count("DELETE", "/api/videos"), 0);
    assert_eq!(ids(&settings, cx), vec![MINE, THEIRS]);

    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_toggle(MINE, window, cx);
        settings.team_videos_delete(MINE, window, cx);
    });
    cx.simulate_prompt_answer(tr::loom::team_videos::delete());
    run_for(cx, Duration::from_secs(5), |cx| {
        ids(&settings, cx).len() == 1
    });
    assert_eq!(ids(&settings, cx), vec![THEIRS]);
    assert_eq!(
        fixture
            .mock()
            .count("DELETE", "/api/videos/Q2xk3_9aZtLm0PqR"),
        1
    );
    assert!(read(&settings, cx, |state| state.expanded.is_none()
        && !state.details.contains_key(MINE)
        && state.deleting.is_empty()
        && state.action_error.is_none()));

    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_toggle(THEIRS, window, cx);
    });
    show(&settings, cx);
    assert_eq!(ids(&settings, cx), vec![THEIRS]);
    assert!(read(&settings, cx, |state| state.expanded.is_none()));
}

#[gpui::test]
fn a_refused_delete_keeps_the_row_and_says_why(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(true);
    let (settings, cx) = fixture.open(cx);
    show(&settings, cx);
    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_delete_confirmed(THEIRS, window, cx);
    });
    run_for(cx, Duration::from_secs(5), |cx| {
        read(&settings, cx, |state| state.action_error.is_some())
    });
    assert_eq!(
        read(&settings, cx, |state| state.action_error.clone()),
        Some(TeamApiError::Forbidden)
    );
    assert_eq!(ids(&settings, cx), vec![MINE, THEIRS]);
    renders(&settings, cx);
}

#[gpui::test]
fn a_slow_first_answer_shows_waking_the_server(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(true);
    fixture.server.lock().unwrap().list_delay = Some(Duration::from_millis(800));
    let (settings, cx) = fixture.open(cx);
    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos.wake = WakePolicy {
            request_timeout: Duration::from_secs(5),
            ..WakePolicy::FAST
        };
        settings.team_videos_shown(window, cx);
    });
    cx.run_until_parked();
    assert!(!read(&settings, cx, |state| state.waking));
    renders(&settings, cx);
    cx.executor().advance_clock(WAKING_AFTER);
    cx.run_until_parked();
    assert!(read(&settings, cx, |state| state.waking
        && state.load == Load::First));
    renders(&settings, cx);
    run_for(cx, Duration::from_secs(5), |cx| idle(&settings, cx));
    assert!(!read(&settings, cx, |state| state.waking));
    assert_eq!(ids(&settings, cx), vec![MINE, THEIRS]);
}

#[gpui::test]
fn a_failed_list_shows_a_red_line_and_retry_reloads(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(true);
    fixture.server.lock().unwrap().list_status = Some(500);
    let (settings, cx) = fixture.open(cx);
    show(&settings, cx);
    assert_eq!(
        read(&settings, cx, |state| state.error.clone()),
        Some((Load::First, TeamApiError::Server(500, "internal".into())))
    );
    renders(&settings, cx);

    fixture.server.lock().unwrap().list_status = None;
    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_retry(window, cx);
    });
    run_for(cx, Duration::from_secs(5), |cx| idle(&settings, cx));
    assert_eq!(read(&settings, cx, |state| state.error.clone()), None);
    assert_eq!(ids(&settings, cx), vec![MINE, THEIRS]);

    fixture.server.lock().unwrap().list_status = Some(429);
    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_load(Load::More, window, cx);
    });
    run_for(cx, Duration::from_secs(5), |cx| idle(&settings, cx));
    assert_eq!(
        read(&settings, cx, |state| state.error.clone()),
        Some((Load::More, TeamApiError::RateLimited))
    );
    fixture.server.lock().unwrap().list_status = None;
    settings.update_in(cx, |settings, window, cx| {
        settings.team_videos_retry(window, cx);
    });
    run_for(cx, Duration::from_secs(5), |cx| idle(&settings, cx));
    assert_eq!(ids(&settings, cx), vec![MINE, THEIRS, OLDER]);
}

#[gpui::test]
fn a_revoked_key_says_signed_out(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(true);
    let (settings, cx) = fixture.open(cx);
    assert!(crate::store::update_store_section("auth", |auth| {
        auth.insert("secret".into(), json!({ "api_key": "revoked" }));
        true
    }));
    show(&settings, cx);
    assert_eq!(
        read(&settings, cx, |state| state.error.clone()),
        Some((Load::First, TeamApiError::SignedOut))
    );
    renders(&settings, cx);
}

#[gpui::test]
fn signed_out_shows_sign_in_and_sends_nothing(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(false);
    let (settings, cx) = fixture.open(cx);
    show(&settings, cx);
    assert!(fixture.mock().requests().is_empty());
    assert!(read(&settings, cx, |state| !state.loaded
        && state.items.is_empty()));
    renders(&settings, cx);
}

#[gpui::test]
fn signing_in_while_the_page_is_open_loads_the_list(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(false);
    let (settings, cx) = fixture.open(cx);
    show(&settings, cx);
    assert!(fixture.mock().requests().is_empty());
    let url = fixture.mock().url.clone();
    assert!(crate::store::update_store_section(
        "general_settings",
        |general| {
            general.insert("serverUrl".into(), json!(url));
            true
        }
    ));
    assert!(crate::store::set_store_value(
        "auth",
        json!({ "secret": { "api_key": "loom-key" }, "user_id": "user-1" })
    ));
    let sign_in = cx.update(|_window, cx| SignIn::global(cx));
    sign_in.update(cx, |_, cx| {
        cx.emit(SignInEvent::Finished {
            origin: crate::sign_in::SignInOrigin::Settings,
            outcome: SignInOutcome::SignedIn,
        });
    });
    run_for(cx, Duration::from_secs(5), |cx| {
        ids(&settings, cx).len() == 2
    });
    assert_eq!(ids(&settings, cx), vec![MINE, THEIRS]);
    assert_eq!(fixture.list_requests().len(), 1);
}
