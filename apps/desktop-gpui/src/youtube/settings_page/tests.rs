use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

use gpui::{AppContext as _, Entity, VisualTestContext};
use serde_json::json;

use super::*;
use crate::{
    loom_mock::{MockHttp, Reply, TempStore},
    settings_window::Page,
    sign_in::SignIn,
    theme::Theme,
    youtube::{
        core_types::{Endpoints, Timeouts, testing},
        fake::{self, FakeGoogle, FakeState, Script},
        keychain::{KeychainError, MemoryKeychain},
        status::StoreConnections,
    },
};

const COMPANY_EMAIL: &str = "smeet@cosmoxyn.com";

fn connection() -> Connection {
    testing::connection()
}

fn view_of(
    connection: Option<&Connection>,
    phase: PagePhase,
    error: Option<&YouTubeError>,
) -> PageView {
    page_view(connection, phase, error, None)
}

fn actions(view: &PageView) -> Vec<Action> {
    view.actions.iter().map(|(action, _)| *action).collect()
}

#[test]
fn not_connected_offers_connect_only() {
    let view = view_of(None, PagePhase::Idle, None);
    assert_eq!(view.channel, None);
    assert!(!view.waiting);
    assert!(view.errors.is_empty());
    assert_eq!(view.actions, vec![(Action::Connect, true)]);
}

#[test]
fn unconfigured_build_disables_connect_and_says_why() {
    let view = page_view(
        None,
        PagePhase::Idle,
        None,
        Some(&YouTubeError::NotConfigured),
    );
    assert_eq!(view.actions, vec![(Action::Connect, false)]);
    assert_eq!(
        view.errors,
        vec![tr::loom::youtube::error::not_configured().to_string()]
    );
    let connected = connection();
    let view = page_view(
        Some(&connected),
        PagePhase::Idle,
        None,
        Some(&YouTubeError::NotConfigured),
    );
    assert_eq!(
        view.actions,
        vec![
            (Action::OpenStudio, true),
            (Action::Switch, false),
            (Action::Disconnect, true),
        ]
    );
}

#[test]
fn waiting_offers_only_cancel() {
    let connected = connection();
    for current in [None, Some(&connected)] {
        let view = view_of(current, PagePhase::Waiting, None);
        assert!(view.waiting);
        assert_eq!(view.actions, vec![(Action::Cancel, true)]);
    }
}

#[test]
fn connected_shows_channel_account_date_and_studio_link() {
    let connected = connection();
    let view = view_of(Some(&connected), PagePhase::Idle, None);
    let channel = view.channel.clone().unwrap();
    assert_eq!(channel.title, fake::FAKE_CHANNEL_TITLE);
    assert_eq!(channel.account.as_deref(), Some(fake::FAKE_EMAIL));
    assert_eq!(
        channel.since,
        connected_date(connected.connected_at, &chrono::Local)
    );
    assert!(channel.since.is_some());
    assert_eq!(
        channel.studio_url,
        format!(
            "https://studio.youtube.com/channel/{}",
            fake::FAKE_CHANNEL_ID
        )
    );
    assert!(view.errors.is_empty());
    assert_eq!(
        view.actions,
        vec![
            (Action::OpenStudio, true),
            (Action::Switch, true),
            (Action::Disconnect, true),
        ]
    );
}

#[test]
fn connected_without_title_or_email_falls_back() {
    let connected = Connection {
        channel_title: "  ".into(),
        account_email: Some(" ".into()),
        connected_at: 0,
        ..connection()
    };
    let channel = view_of(Some(&connected), PagePhase::Idle, None)
        .channel
        .unwrap();
    assert_eq!(channel.title, fake::FAKE_CHANNEL_ID);
    assert_eq!(channel.account, None);
    assert_eq!(channel.since, None);
}

#[test]
fn needs_reconnect_shows_a_red_line_and_reconnect_first() {
    let connected = Connection {
        needs_reconnect: true,
        ..connection()
    };
    for error in [None, Some(&YouTubeError::ReconnectRequired)] {
        let view = view_of(Some(&connected), PagePhase::Idle, error);
        assert_eq!(
            view.errors,
            vec!["YouTube access was removed. Reconnect YouTube.".to_string()]
        );
        assert_eq!(
            actions(&view),
            vec![
                Action::Reconnect,
                Action::OpenStudio,
                Action::Switch,
                Action::Disconnect,
            ]
        );
    }
}

#[test]
fn no_channel_explains_and_offers_create_channel() {
    let view = view_of(None, PagePhase::Idle, Some(&YouTubeError::NoChannel));
    assert_eq!(
        view.errors,
        vec!["This Google account has no YouTube channel yet.".to_string()]
    );
    assert_eq!(
        view.actions,
        vec![(Action::Connect, true), (Action::CreateChannel, true)]
    );
    let connected = connection();
    let view = view_of(
        Some(&connected),
        PagePhase::Idle,
        Some(&YouTubeError::NoChannel),
    );
    assert_eq!(view.actions.last(), Some(&(Action::CreateChannel, true)));
}

#[test]
fn youtube_off_is_explained_without_create_channel() {
    let view = view_of(None, PagePhase::Idle, Some(&YouTubeError::YouTubeOff));
    assert_eq!(
        view.errors,
        vec!["YouTube is turned off for this account. Ask your admin.".to_string()]
    );
    assert_eq!(view.actions, vec![(Action::Connect, true)]);
}

#[test]
fn other_errors_use_their_user_message() {
    for error in [
        YouTubeError::AccessDenied,
        YouTubeError::TimedOut,
        YouTubeError::StateMismatch,
        YouTubeError::Keychain(KeychainError::AccessDenied),
    ] {
        let view = view_of(None, PagePhase::Idle, Some(&error));
        assert_eq!(view.errors, vec![error.user_message()]);
    }
}

#[test]
fn a_cancel_is_not_an_error() {
    let view = view_of(None, PagePhase::Idle, Some(&YouTubeError::Cancelled));
    assert!(view.errors.is_empty());
}

#[test]
fn disconnecting_disables_every_change() {
    let connected = connection();
    let view = view_of(Some(&connected), PagePhase::Disconnecting, None);
    assert_eq!(
        view.actions,
        vec![
            (Action::OpenStudio, true),
            (Action::Switch, false),
            (Action::Disconnect, false),
        ]
    );
}

#[test]
fn studio_url_refuses_odd_channel_ids() {
    assert_eq!(
        studio_url("UC_a-1"),
        "https://studio.youtube.com/channel/UC_a-1"
    );
    for odd in ["", "../x", "UC?x=1", "UC/a", "UC a"] {
        assert_eq!(studio_url(odd), STUDIO_URL, "{odd}");
    }
}

#[test]
fn connected_date_is_a_short_date() {
    assert_eq!(
        connected_date(1_765_000_000_000, &chrono::Utc).as_deref(),
        Some("Dec 6, 2025")
    );
    assert_eq!(connected_date(0, &chrono::Utc), None);
    assert_eq!(connected_date(-5, &chrono::Utc), None);
}

#[test]
fn company_email_needs_the_signed_in_user() {
    let auth = |user: Value| {
        json!({ "user_id": user })
            .as_object()
            .cloned()
            .unwrap_or_default()
    };
    let profile = |user: Value, email: Value| {
        json!({ "userId": user, "profile": { "name": "Smeet", "email": email } })
            .as_object()
            .cloned()
            .unwrap_or_default()
    };
    assert_eq!(
        company_email(
            &auth(json!("u1")),
            &profile(json!("u1"), json!(COMPANY_EMAIL))
        )
        .as_deref(),
        Some(COMPANY_EMAIL)
    );
    assert_eq!(
        company_email(
            &auth(json!("u2")),
            &profile(json!("u1"), json!(COMPANY_EMAIL))
        ),
        None
    );
    assert_eq!(
        company_email(&auth(json!("u1")), &profile(json!("u1"), json!("  "))),
        None
    );
    assert_eq!(
        company_email(&auth(json!("u1")), &profile(json!(5), json!(COMPANY_EMAIL))),
        None
    );
    assert_eq!(company_email(&auth(json!("u1")), &Map::new()), None);
}

#[test]
fn connection_check_outcomes() {
    let current = connection();
    let same = Channel {
        id: current.channel_id.clone(),
        title: current.channel_title.clone(),
        thumbnail_url: current.channel_thumbnail_url.clone(),
    };
    assert_eq!(
        checked_connection(&current, Ok(same.clone())),
        Checked::Unchanged
    );
    assert_eq!(
        checked_connection(
            &current,
            Ok(Channel {
                title: "Renamed".into(),
                ..same.clone()
            })
        ),
        Checked::Updated(Connection {
            channel_title: "Renamed".into(),
            ..current.clone()
        })
    );
    assert_eq!(
        checked_connection(
            &current,
            Ok(Channel {
                id: "UCother".into(),
                ..same
            })
        ),
        Checked::Unchanged
    );
    assert_eq!(
        checked_connection(&current, Err(YouTubeError::NotConnected)),
        Checked::MarkReconnect
    );
    for shown in [YouTubeError::YouTubeOff, YouTubeError::NoChannel] {
        assert_eq!(
            checked_connection(&current, Err(shown.clone())),
            Checked::Show(shown)
        );
    }
    for quiet in [
        YouTubeError::Network("timed out".into()),
        YouTubeError::ReconnectRequired,
        YouTubeError::QuotaExceeded,
    ] {
        assert_eq!(checked_connection(&current, Err(quiet)), Checked::Unchanged);
    }
}

#[test]
fn avatars_load_only_from_youtube_image_hosts_over_https() {
    for allowed in [
        "https://yt3.ggpht.com/abc=s88-c-k",
        "https://yt3.googleusercontent.com/abc",
        "https://i.ytimg.com/vi/x/default.jpg",
        "https://ggpht.com/a",
    ] {
        assert!(avatar_url_allowed(allowed), "{allowed}");
    }
    for refused in [
        "http://yt3.ggpht.com/abc",
        "https://evilggpht.com/a",
        "https://ggpht.com.evil.example/a",
        "https://yt3.ggpht.com:8443/a",
        "file:///etc/passwd",
        "not a url",
        fake::FAKE_CHANNEL_THUMBNAIL,
    ] {
        assert!(!avatar_url_allowed(refused), "{refused}");
    }
}

fn png() -> Vec<u8> {
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(2, 2, image::Rgba([200, 0, 0, 255]))
        .write_to(&mut bytes, image::ImageFormat::Png)
        .unwrap();
    bytes.into_inner()
}

fn image_reply(content_type: &str, body: Vec<u8>) -> Reply {
    Reply::Http {
        status: 200,
        headers: vec![("Content-Type".into(), content_type.into())],
        body,
    }
}

#[test]
fn avatar_download_checks_type_status_and_size() {
    crate::loom_mock::rt().block_on(async {
        let picture = png();
        let served = picture.clone();
        let mock = MockHttp::start(move |request| match request.path() {
            "/ok.png" => image_reply("image/png", served.clone()),
            "/page" => image_reply("text/html", b"<html></html>".to_vec()),
            "/huge" => image_reply("image/png", vec![0; MAX_AVATAR_BYTES + 1]),
            _ => Reply::status(404),
        })
        .await;
        let http = reqwest::Client::new();
        assert_eq!(
            download_avatar(&http, &format!("{}/ok.png", mock.url)).await,
            Ok(picture)
        );
        assert_eq!(
            download_avatar(&http, &format!("{}/page", mock.url)).await,
            Err("not an image".to_string())
        );
        assert_eq!(
            download_avatar(&http, &format!("{}/huge", mock.url)).await,
            Err("too large".to_string())
        );
        assert_eq!(
            download_avatar(&http, &format!("{}/missing", mock.url)).await,
            Err("status 404".to_string())
        );
        assert!(fetch_avatar(format!("{}/ok.png", mock.url)).await.is_ok());
        assert!(fetch_avatar(format!("{}/missing", mock.url)).await.is_err());
    });
}

#[test]
fn forget_locally_clears_keychain_and_store() {
    let _store = TempStore::signed_out();
    assert!(status::save_connection(&connection()));
    let secrets = MemoryKeychain::holding("refresh-saved");
    assert_eq!(forget_locally(&secrets), Ok(()));
    assert_eq!(secrets.peek(), None);
    assert_eq!(status::connection(), None);

    assert!(status::save_connection(&connection()));
    let denied = MemoryKeychain::holding("refresh-saved");
    denied.deny();
    assert_eq!(
        forget_locally(&denied),
        Err(YouTubeError::Keychain(KeychainError::AccessDenied))
    );
    assert_eq!(status::connection(), None);
}

struct Fixture {
    store: TempStore,
    runtime: Option<tokio::runtime::Runtime>,
    google: Option<MockHttp>,
    state: Arc<Mutex<FakeState>>,
    secrets: Arc<MemoryKeychain>,
    env: Arc<YouTubeEnv>,
}

impl Fixture {
    fn new(script: Script, refresh_token: Option<&str>) -> Self {
        let store = TempStore::signed_in("http://127.0.0.1:9", "loom-key", "user-1");
        assert!(store::set_store_value(
            "user_profile",
            json!({
                "userId": "user-1",
                "profile": { "name": "Smeet", "email": COMPANY_EMAIL, "imageUrl": null }
            })
        ));
        let runtime = crate::auth::store_isolated_runtime(store.file());
        let (google, state) = runtime.block_on(FakeGoogle::start(script));
        Self::assemble(store, runtime, google, state, refresh_token)
    }

    fn with_google(
        handler: impl Fn(&crate::loom_mock::Request) -> Reply + Send + Sync + 'static,
        refresh_token: Option<&str>,
    ) -> Self {
        let store = TempStore::signed_out();
        let runtime = crate::auth::store_isolated_runtime(store.file());
        let google = runtime.block_on(MockHttp::start(handler));
        Self::assemble(store, runtime, google, Arc::default(), refresh_token)
    }

    fn assemble(
        store: TempStore,
        runtime: tokio::runtime::Runtime,
        google: MockHttp,
        state: Arc<Mutex<FakeState>>,
        refresh_token: Option<&str>,
    ) -> Self {
        let secrets = Arc::new(match refresh_token {
            Some(token) => MemoryKeychain::holding(token),
            None => MemoryKeychain::default(),
        });
        let mut env = YouTubeEnv::new(
            Endpoints::with_base(&google.url),
            testing::client(),
            secrets.clone(),
            Arc::new(StoreConnections),
        );
        env.timeouts = Timeouts {
            api: Duration::from_secs(5),
            chunk: Duration::from_secs(5),
            revoke: Duration::from_secs(2),
        };
        Self {
            store,
            runtime: Some(runtime),
            google: Some(google),
            state,
            secrets,
            env: Arc::new(env),
        }
    }

    fn runtime(&self) -> &tokio::runtime::Runtime {
        self.runtime.as_ref().unwrap()
    }

    fn open<'a>(
        &self,
        cx: &'a mut gpui::TestAppContext,
    ) -> (Entity<SettingsWindow>, &'a mut VisualTestContext) {
        cx.executor().allow_parking();
        let handle = self.runtime().handle().clone();
        cx.update(|cx| gpui_tokio::init_from_handle(cx, handle));
        cx.update(SignIn::init);
        let cx = cx.add_empty_window();
        let env = self.env.clone();
        let settings = cx.update(|window, cx| {
            cx.new(|cx| {
                let mut settings =
                    SettingsWindow::new_with_theme(Page::YouTube, Theme::light(), window, cx);
                settings.youtube_page.use_env(Ok(env));
                settings
            })
        });
        (settings, cx)
    }

    fn play_browser(&self, browser_url: &str, redirect_uri: &str) -> String {
        let state = reqwest::Url::parse(browser_url)
            .unwrap()
            .query_pairs()
            .find(|(name, _)| name == "state")
            .map(|(_, value)| value.into_owned())
            .unwrap();
        let callback = reqwest::Url::parse_with_params(
            &format!("{redirect_uri}/"),
            &[("code", "c"), ("state", state.as_str())],
        )
        .unwrap();
        self.runtime()
            .block_on(async { reqwest::get(callback).await.unwrap().text().await.unwrap() })
    }

    fn revoked(&self) -> Vec<String> {
        fake::lock(&self.state).revoked.clone()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        drop(self.google.take());
        if let Some(runtime) = self.runtime.take() {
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

fn phase(settings: &Entity<SettingsWindow>, cx: &mut VisualTestContext) -> PagePhase {
    settings.read_with(cx, |settings, _| settings.youtube_page.phase)
}

fn view(settings: &Entity<SettingsWindow>, cx: &mut VisualTestContext) -> PageView {
    settings.read_with(cx, |settings, _| {
        let page = &settings.youtube_page;
        page_view(
            status::connection().as_ref(),
            page.phase,
            page.error.as_ref(),
            page.env().err().as_ref(),
        )
    })
}

fn start_connect(
    settings: &Entity<SettingsWindow>,
    cx: &mut VisualTestContext,
    hint: Option<String>,
) -> String {
    settings.update_in(cx, |settings, window, cx| {
        settings.youtube_connect(hint, window, cx);
    });
    cx.opened_url().expect("the browser opened Google")
}

fn redirect_of(browser_url: &str) -> String {
    reqwest::Url::parse(browser_url)
        .unwrap()
        .query_pairs()
        .find(|(name, _)| name == "redirect_uri")
        .map(|(_, value)| value.into_owned())
        .unwrap()
}

#[gpui::test]
fn connect_opens_google_with_the_company_email_and_shows_the_channel(
    cx: &mut gpui::TestAppContext,
) {
    let fixture = Fixture::new(Script::default(), None);
    let (settings, cx) = fixture.open(cx);
    let hint = settings.read_with(cx, |settings, _| settings.youtube_login_hint(None));
    assert_eq!(hint.as_deref(), Some(COMPANY_EMAIL));
    let browser_url = start_connect(&settings, cx, hint);
    assert!(browser_url.starts_with(&fixture.env.endpoints.auth));
    assert!(browser_url.contains("login_hint=smeet%40cosmoxyn.com"));
    assert_eq!(phase(&settings, cx), PagePhase::Waiting);
    assert_eq!(view(&settings, cx).actions, vec![(Action::Cancel, true)]);

    let page = fixture.play_browser(&browser_url, &redirect_of(&browser_url));
    assert!(page.contains(tr::loom::youtube::callback::title()));
    run_for(cx, Duration::from_secs(10), |cx| {
        phase(&settings, cx) == PagePhase::Idle
    });

    let shown = view(&settings, cx);
    assert!(shown.errors.is_empty(), "{:?}", shown.errors);
    let channel = shown.channel.unwrap();
    assert_eq!(channel.title, fake::FAKE_CHANNEL_TITLE);
    assert_eq!(channel.account.as_deref(), Some(fake::FAKE_EMAIL));
    assert_eq!(fixture.secrets.peek().as_deref(), Some("refresh-1"));
    assert!(
        !std::fs::read_to_string(fixture.store.file())
            .unwrap()
            .contains("refresh-1")
    );
    assert!(fixture.revoked().is_empty());
}

#[gpui::test]
fn cancel_stops_waiting_without_an_error_and_allows_a_new_attempt(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(Script::default(), None);
    let (settings, cx) = fixture.open(cx);
    let first = start_connect(&settings, cx, None);
    settings.update_in(cx, |settings, _window, cx| settings.youtube_cancel(cx));
    assert_eq!(phase(&settings, cx), PagePhase::Idle);
    run_for(cx, Duration::from_millis(400), |_| false);
    let shown = view(&settings, cx);
    assert!(shown.errors.is_empty(), "{:?}", shown.errors);
    assert_eq!(shown.actions, vec![(Action::Connect, true)]);
    assert_eq!(status::connection(), None);

    let second = start_connect(&settings, cx, None);
    assert_ne!(first, second);
    assert_eq!(phase(&settings, cx), PagePhase::Waiting);
    fixture.play_browser(&second, &redirect_of(&second));
    run_for(cx, Duration::from_secs(10), |cx| {
        phase(&settings, cx) == PagePhase::Idle
    });
    assert!(status::connection().is_some());
    assert_eq!(fake::lock(&fixture.state).token_requests.len(), 1);
}

#[gpui::test]
fn switch_channel_replaces_the_connection_and_revokes_the_old_token(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(Script::default(), Some("refresh-old"));
    assert!(status::save_connection(&Connection {
        channel_id: "UColdchannel".into(),
        channel_title: "Old channel".into(),
        ..connection()
    }));
    let (settings, cx) = fixture.open(cx);
    let browser_url = start_connect(&settings, cx, None);
    assert!(!browser_url.contains("login_hint"));
    assert_eq!(view(&settings, cx).actions, vec![(Action::Cancel, true)]);
    fixture.play_browser(&browser_url, &redirect_of(&browser_url));
    run_for(cx, Duration::from_secs(10), |cx| {
        phase(&settings, cx) == PagePhase::Idle
    });
    let saved = status::connection().unwrap();
    assert_eq!(saved.channel_id, fake::FAKE_CHANNEL_ID);
    assert_eq!(saved.channel_title, fake::FAKE_CHANNEL_TITLE);
    assert_eq!(fixture.secrets.peek().as_deref(), Some("refresh-1"));
    assert_eq!(fixture.revoked(), vec!["refresh-old".to_string()]);
}

#[gpui::test]
fn account_without_a_channel_offers_create_channel(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(
        Script {
            channels_empty: true,
            ..Script::default()
        },
        None,
    );
    let (settings, cx) = fixture.open(cx);
    let browser_url = start_connect(&settings, cx, None);
    fixture.play_browser(&browser_url, &redirect_of(&browser_url));
    run_for(cx, Duration::from_secs(10), |cx| {
        phase(&settings, cx) == PagePhase::Idle
    });
    let shown = view(&settings, cx);
    assert_eq!(
        shown.errors,
        vec![tr::loom::youtube::error::no_channel().to_string()]
    );
    assert!(shown.actions.contains(&(Action::CreateChannel, true)));
    assert_eq!(status::connection(), None);
    assert_eq!(fixture.secrets.peek(), None);
}

#[gpui::test]
fn disconnect_asks_first_then_revokes_and_forgets(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(Script::default(), Some("refresh-saved"));
    assert!(status::save_connection(&connection()));
    let (settings, cx) = fixture.open(cx);

    settings.update_in(cx, |settings, window, cx| {
        settings.youtube_disconnect(window, cx)
    });
    assert!(cx.has_pending_prompt());
    cx.simulate_prompt_answer(tr::common::cancel());
    run_for(cx, Duration::from_millis(200), |_| false);
    assert_eq!(status::connection(), Some(connection()));
    assert!(fixture.revoked().is_empty());

    settings.update_in(cx, |settings, window, cx| {
        settings.youtube_disconnect(window, cx)
    });
    cx.simulate_prompt_answer(tr::loom::youtube::disconnect());
    run_for(cx, Duration::from_secs(10), |cx| {
        phase(&settings, cx) == PagePhase::Idle && status::connection().is_none()
    });
    assert_eq!(status::connection(), None);
    assert_eq!(fixture.secrets.peek(), None);
    assert_eq!(fixture.revoked(), vec!["refresh-saved".to_string()]);
    let shown = view(&settings, cx);
    assert!(shown.errors.is_empty(), "{:?}", shown.errors);
    assert_eq!(shown.actions, vec![(Action::Connect, true)]);
}

#[gpui::test]
fn page_shown_reports_youtube_turned_off(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::with_google(
        |request| match request.path() {
            "/token" => Reply::json(
                200,
                json!({ "access_token": "access-x", "expires_in": 3599, "token_type": "Bearer" }),
            ),
            "/youtube/v3/channels" => Reply::json(
                403,
                json!({ "error": { "code": 403, "message": "Forbidden", "errors": [{ "reason": "forbidden" }] } }),
            ),
            _ => Reply::status(404),
        },
        Some("refresh-saved"),
    );
    assert!(status::save_connection(&connection()));
    let (settings, cx) = fixture.open(cx);
    settings.update_in(cx, |settings, window, cx| {
        settings.youtube_page_shown(window, cx)
    });
    run_for(cx, Duration::from_secs(10), |cx| {
        settings.read_with(cx, |settings, _| !settings.youtube_page.checking)
    });
    let shown = view(&settings, cx);
    assert_eq!(
        shown.errors,
        vec!["YouTube is turned off for this account. Ask your admin.".to_string()]
    );
    assert_eq!(status::connection(), Some(connection()));
}

#[gpui::test]
fn page_shown_refreshes_a_renamed_channel(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(Script::default(), Some("refresh-saved"));
    assert!(status::save_connection(&Connection {
        channel_title: "Old name".into(),
        ..connection()
    }));
    let (settings, cx) = fixture.open(cx);
    settings.update_in(cx, |settings, window, cx| {
        settings.youtube_page_shown(window, cx)
    });
    run_for(cx, Duration::from_secs(10), |cx| {
        settings.read_with(cx, |settings, _| !settings.youtube_page.checking)
    });
    assert_eq!(status::connection(), Some(connection()));
    assert!(view(&settings, cx).errors.is_empty());
}

#[gpui::test]
fn page_shown_with_an_empty_keychain_asks_to_reconnect(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(Script::default(), None);
    assert!(status::save_connection(&connection()));
    let (settings, cx) = fixture.open(cx);
    settings.update_in(cx, |settings, window, cx| {
        settings.youtube_page_shown(window, cx)
    });
    run_for(cx, Duration::from_secs(10), |cx| {
        settings.read_with(cx, |settings, _| !settings.youtube_page.checking)
    });
    assert!(status::connection().unwrap().needs_reconnect);
    let shown = view(&settings, cx);
    assert_eq!(shown.actions.first(), Some(&(Action::Reconnect, true)));
    assert_eq!(
        shown.errors,
        vec![tr::loom::youtube::error::reconnect().to_string()]
    );
}

#[gpui::test]
fn unconfigured_build_never_opens_the_browser(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(Script::default(), None);
    let (settings, cx) = fixture.open(cx);
    settings.update_in(cx, |settings, window, cx| {
        settings
            .youtube_page
            .use_env(Err(YouTubeError::NotConfigured));
        settings.youtube_connect(None, window, cx);
    });
    assert_eq!(cx.opened_url(), None);
    assert_eq!(phase(&settings, cx), PagePhase::Idle);
    let shown = view(&settings, cx);
    assert_eq!(shown.actions, vec![(Action::Connect, false)]);
    assert!(
        shown
            .errors
            .contains(&tr::loom::youtube::error::not_configured().to_string())
    );
}

#[gpui::test]
fn the_page_renders_in_every_state(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(Script::default(), Some("refresh-saved"));
    let (settings, cx) = fixture.open(cx);
    cx.run_until_parked();
    settings.update_in(cx, |settings, _window, cx| {
        assert_eq!(settings.render_youtube(cx).len(), 1);
    });
    assert!(status::save_connection(&Connection {
        needs_reconnect: true,
        ..connection()
    }));
    settings.update_in(cx, |settings, _window, cx| {
        settings.youtube_page.error = Some(YouTubeError::NoChannel);
        assert_eq!(settings.render_youtube(cx).len(), 1);
    });
    cx.run_until_parked();
}

#[gpui::test]
fn a_cancelled_attempt_never_ends_the_next_one(cx: &mut gpui::TestAppContext) {
    let fixture = Fixture::new(Script::default(), None);
    let (settings, cx) = fixture.open(cx);
    start_connect(&settings, cx, None);
    settings.update_in(cx, |settings, window, cx| {
        settings.youtube_cancel(cx);
        settings.youtube_connect(None, window, cx);
    });
    run_for(cx, Duration::from_millis(500), |_| false);
    assert_eq!(phase(&settings, cx), PagePhase::Waiting);
    assert!(view(&settings, cx).errors.is_empty());
    let second = cx.opened_url().unwrap();
    fixture.play_browser(&second, &redirect_of(&second));
    run_for(cx, Duration::from_secs(10), |cx| {
        phase(&settings, cx) == PagePhase::Idle
    });
    assert!(status::connection().is_some());
}

#[gpui::test]
fn connect_and_disconnect_never_log_tokens_or_the_oauth_state(cx: &mut gpui::TestAppContext) {
    let (logs, _guard) = crate::loom_mock::LogCapture::start();
    let fixture = Fixture::new(Script::default(), None);
    let (settings, cx) = fixture.open(cx);
    let browser_url = start_connect(&settings, cx, None);
    fixture.play_browser(&browser_url, &redirect_of(&browser_url));
    run_for(cx, Duration::from_secs(10), |cx| {
        phase(&settings, cx) == PagePhase::Idle
    });
    assert!(status::connection().is_some());

    settings.update_in(cx, |settings, window, cx| {
        settings.youtube_disconnect(window, cx)
    });
    cx.simulate_prompt_answer(tr::loom::youtube::disconnect());
    run_for(cx, Duration::from_secs(10), |cx| {
        phase(&settings, cx) == PagePhase::Idle && status::connection().is_none()
    });
    assert_eq!(fixture.revoked(), vec!["refresh-1".to_string()]);

    let text = logs.text();
    assert!(text.contains("YouTube connected"), "{text}");
    assert!(text.contains("YouTube disconnected"), "{text}");
    let state = fake::lock(&fixture.state);
    let mut secrets = state.access_tokens.clone();
    secrets.push("refresh-1".into());
    for form in &state.token_requests {
        secrets.extend(form.get("code_verifier").cloned());
    }
    secrets.extend(
        reqwest::Url::parse(&browser_url)
            .unwrap()
            .query_pairs()
            .filter(|(name, _)| name == "state" || name == "code_challenge")
            .map(|(_, value)| value.into_owned()),
    );
    assert!(secrets.len() >= 4, "{}", secrets.len());
    logs.assert_never_logged(&secrets);
}
