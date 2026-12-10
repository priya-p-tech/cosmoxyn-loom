//! The one sign-in flow every surface drives.
//!
//! Settings, the editor's share export and the recording overlay used to each
//! run their own attempt. Two at once fought over the single deep-link slot and
//! the loser's teardown cleared the winner's, and each surface only learned
//! about sign-ins it had started itself. Here there is at most one attempt app
//! wide: starting while one is pending re-opens its browser page, every window
//! observes the same pending state, and every window hears the outcome.

use gpui::{App, AppContext, Context, Entity, EventEmitter, Global, Task};

use crate::auth;
use crate::i18n::tr;
use crate::main_window::TargetType;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignInOrigin {
    Settings,
    Editor,
    ScreenshotEditor,
    Overlay(TargetType),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignInOutcome {
    SignedIn,
    Cancelled,
    TimedOut,
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignInEvent {
    Finished {
        origin: SignInOrigin,
        outcome: SignInOutcome,
    },
    AccountRefreshed,
}

struct Attempt {
    id: u64,
    origin: SignInOrigin,
    url: Option<String>,
    task: Task<()>,
}

pub struct SignIn {
    attempt: Option<Attempt>,
    next_id: u64,
    wake: auth::WakeBudget,
}

struct SignInGlobal(Entity<SignIn>);

impl Global for SignInGlobal {}

impl EventEmitter<SignInEvent> for SignIn {}

impl SignIn {
    pub fn init(cx: &mut App) {
        let entity = cx.new(|_| Self {
            attempt: None,
            next_id: 1,
            wake: auth::WakeBudget::default(),
        });
        cx.set_global(SignInGlobal(entity));
    }

    pub fn global(cx: &App) -> Entity<Self> {
        cx.global::<SignInGlobal>().0.clone()
    }

    pub fn is_pending(&self) -> bool {
        self.attempt.is_some()
    }

    pub fn is_waking(&self) -> bool {
        self.attempt
            .as_ref()
            .is_some_and(|attempt| attempt.url.is_none())
    }

    pub fn pending_origin(&self) -> Option<SignInOrigin> {
        self.attempt.as_ref().map(|attempt| attempt.origin)
    }

    /// Open the browser sign-in. A second call while an attempt is pending
    /// re-opens that attempt's page (the user may have closed the tab) and
    /// moves the attempt to the newer origin.
    pub fn start(&mut self, origin: SignInOrigin, cx: &mut Context<Self>) {
        if let Some(attempt) = self.attempt.as_mut() {
            attempt.origin = origin;
            if let Some(url) = &attempt.url {
                cx.open_url(url);
            }
            cx.notify();
            return;
        }

        let server = auth::server_url();
        let wake = self.wake;
        let id = self.next_id;
        self.next_id += 1;
        let task = cx.spawn(async move |this, cx| {
            let woke = gpui_tokio::Tokio::spawn(cx, {
                let server = server.clone();
                async move { auth::wake_server(&server, wake).await }
            })
            .await;
            let session = match woke {
                Ok(Ok(())) => auth::begin_sign_in(&server).map_err(|error| error.to_string()),
                _ => Err(tr::auth::server_unreachable().to_string()),
            };
            let outcome = match session {
                Ok(session) => {
                    let timeout = cx.background_executor().timer(auth::SIGN_IN_TIMEOUT);
                    let url = session.url.clone();
                    if this
                        .update(cx, |this, cx| this.open_browser(id, url, cx))
                        .is_err()
                    {
                        return;
                    }
                    let outcome = match session.wait(timeout).await {
                        Ok(params) => match auth::process_auth_data(params) {
                            Ok(()) => {
                                session.mark_completed();
                                SignInOutcome::SignedIn
                            }
                            Err(error) => SignInOutcome::Failed(error),
                        },
                        Err(auth::SignInWaitError::TimedOut) => SignInOutcome::TimedOut,
                    };
                    drop(session);
                    outcome
                }
                Err(message) => SignInOutcome::Failed(message),
            };

            let Ok(Some(origin)) = this.update(cx, |this, cx| this.finish(id, outcome.clone(), cx))
            else {
                return;
            };
            // After the update, not inside it: both re-enter the run loop. The
            // main window's prompt shows its own failures inline.
            if let Some(presentation) = presentation(origin, &outcome) {
                present(presentation);
            }
            if outcome != SignInOutcome::SignedIn {
                return;
            }
            match gpui_tokio::Tokio::spawn(cx, auth::update_auth_plan()).await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => tracing::warn!("updating auth plan after sign-in: {error}"),
                Err(error) => tracing::warn!("updating auth plan after sign-in: {error}"),
            }
            this.update(cx, |_, cx| {
                cx.emit(SignInEvent::AccountRefreshed);
                cx.notify();
            })
            .ok();
        });

        self.attempt = Some(Attempt {
            id,
            origin,
            url: None,
            task,
        });
        cx.notify();
    }

    fn open_browser(&mut self, id: u64, url: String, cx: &mut Context<Self>) {
        if let Some(attempt) = self.attempt.as_mut().filter(|attempt| attempt.id == id) {
            cx.open_url(&url);
            attempt.url = Some(url);
            cx.notify();
        }
    }

    pub fn reopen(&mut self, cx: &mut Context<Self>) {
        if let Some(url) = self
            .attempt
            .as_ref()
            .and_then(|attempt| attempt.url.as_ref())
        {
            cx.open_url(url);
        }
    }

    pub fn cancel(&mut self, cx: &mut Context<Self>) {
        let Some(attempt) = self.attempt.take() else {
            return;
        };
        drop(attempt.task);
        cx.emit(SignInEvent::Finished {
            origin: attempt.origin,
            outcome: SignInOutcome::Cancelled,
        });
        cx.notify();
    }

    /// Clear a finished attempt. Its task is detached rather than dropped
    /// because this runs from inside that task, which still has the
    /// activation, the alert and the plan refresh to do.
    fn finish(
        &mut self,
        id: u64,
        outcome: SignInOutcome,
        cx: &mut Context<Self>,
    ) -> Option<SignInOrigin> {
        if self.attempt.as_ref().map(|attempt| attempt.id) != Some(id) {
            return None;
        }
        let attempt = self.attempt.take()?;
        let origin = attempt.origin;
        attempt.task.detach();
        match &outcome {
            SignInOutcome::SignedIn => tracing::info!("signed in"),
            SignInOutcome::TimedOut => tracing::info!("sign-in timed out"),
            SignInOutcome::Failed(error) => tracing::warn!("sign-in failed: {error}"),
            SignInOutcome::Cancelled => {}
        }
        cx.emit(SignInEvent::Finished { origin, outcome });
        cx.notify();
        Some(origin)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Presentation {
    ActivateApp,
    FailureAlert(String),
}

fn presentation(origin: SignInOrigin, outcome: &SignInOutcome) -> Option<Presentation> {
    match outcome {
        SignInOutcome::SignedIn => Some(Presentation::ActivateApp),
        SignInOutcome::Failed(error) if !matches!(origin, SignInOrigin::Overlay(_)) => {
            Some(Presentation::FailureAlert(error.clone()))
        }
        _ => None,
    }
}

#[cfg(not(test))]
fn present(presentation: Presentation) {
    match presentation {
        Presentation::ActivateApp => crate::platform::activate_app(),
        Presentation::FailureAlert(error) => {
            crate::platform::alert_dialog(tr::auth::sign_in_failed(), &error)
        }
    }
}

#[cfg(test)]
thread_local! {
    static PRESENTED: std::cell::RefCell<Vec<Presentation>> = const {
        std::cell::RefCell::new(Vec::new())
    };
}

#[cfg(test)]
fn present(presentation: Presentation) {
    PRESENTED.with(|presented| presented.borrow_mut().push(presentation));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const OK: &str = "200 OK";
    const WAKING: &str = "503 Service Unavailable";

    struct Mock {
        origin: String,
        heads: Arc<Mutex<Vec<String>>>,
        gate: tokio::sync::watch::Sender<Option<&'static str>>,
    }

    impl Mock {
        fn start(runtime: &tokio::runtime::Runtime, status: Option<&'static str>) -> Self {
            let listener = runtime
                .block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))
                .unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let heads = Arc::new(Mutex::new(Vec::new()));
            let (gate, gate_rx) = tokio::sync::watch::channel(status);
            runtime.spawn({
                let heads = heads.clone();
                async move {
                    while let Ok((mut stream, _)) = listener.accept().await {
                        let heads = heads.clone();
                        let mut gate = gate_rx.clone();
                        tokio::spawn(async move {
                            let mut head = Vec::new();
                            while !head.ends_with(b"\r\n\r\n") {
                                let Ok(byte) = stream.read_u8().await else {
                                    return;
                                };
                                head.push(byte);
                            }
                            heads
                                .lock()
                                .unwrap()
                                .push(String::from_utf8_lossy(&head).into_owned());
                            let status = match gate.wait_for(Option::is_some).await {
                                Ok(status) => (*status).unwrap_or(OK),
                                Err(_) => return,
                            };
                            let body = if status == OK { r#"{"ok":true}"# } else { "waking" };
                            let response = format!(
                                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            );
                            stream.write_all(response.as_bytes()).await.ok();
                            stream.shutdown().await.ok();
                        });
                    }
                }
            });
            Self {
                origin,
                heads,
                gate,
            }
        }

        fn answer(&self, status: &'static str) {
            self.gate.send_replace(Some(status));
        }

        fn targets(&self) -> Vec<String> {
            self.heads
                .lock()
                .unwrap()
                .iter()
                .filter_map(|head| head.lines().next()?.split_whitespace().nth(1))
                .map(str::to_string)
                .collect()
        }

        fn count(&self, path: &str) -> usize {
            self.targets()
                .iter()
                .filter(|target| target.split('?').next() == Some(path))
                .count()
        }

        fn heads_for(&self, path: &str) -> Vec<String> {
            self.heads
                .lock()
                .unwrap()
                .iter()
                .filter(|head| {
                    head.lines()
                        .next()
                        .and_then(|line| line.split_whitespace().nth(1))
                        .and_then(|target| target.split('?').next())
                        == Some(path)
                })
                .cloned()
                .collect()
        }
    }

    struct Harness {
        _directory: tempfile::TempDir,
        runtime: Option<tokio::runtime::Runtime>,
        mock: Mock,
    }

    impl Harness {
        fn new(status: Option<&'static str>) -> Self {
            let directory = tempfile::tempdir().unwrap();
            let store = directory.path().join("store");
            crate::store::set_test_tauri_store_path(Some(store.clone()));
            let runtime = auth::store_isolated_runtime(store);
            let mock = Mock::start(&runtime, status);
            assert!(crate::store::set_store_setting(
                crate::store::GENERAL_SETTINGS,
                "serverUrl",
                mock.origin.clone().into()
            ));
            Self {
                _directory: directory,
                runtime: Some(runtime),
                mock,
            }
        }

        fn runtime(&self) -> &tokio::runtime::Runtime {
            self.runtime.as_ref().unwrap()
        }
    }

    impl Drop for Harness {
        fn drop(&mut self) {
            if let Some(runtime) = self.runtime.take() {
                runtime.shutdown_background();
            }
            crate::store::set_test_tauri_store_path(None);
        }
    }

    fn init(
        cx: &mut gpui::TestAppContext,
        runtime: &tokio::runtime::Runtime,
        wake: Option<auth::WakeBudget>,
    ) -> (Entity<SignIn>, Rc<RefCell<Vec<SignInEvent>>>) {
        PRESENTED.with(|presented| presented.borrow_mut().clear());
        cx.executor().allow_parking();
        let handle = runtime.handle().clone();
        cx.update(|cx| gpui_tokio::init_from_handle(cx, handle));
        cx.update(SignIn::init);
        let sign_in = cx.update(|cx| SignIn::global(cx));
        if let Some(wake) = wake {
            sign_in.update(cx, |sign_in, _| sign_in.wake = wake);
        }
        let events = Rc::new(RefCell::new(Vec::new()));
        cx.update(|cx| {
            let events = events.clone();
            cx.subscribe(&sign_in, move |_, event: &SignInEvent, _| {
                events.borrow_mut().push(event.clone())
            })
            .detach();
        });
        (sign_in, events)
    }

    fn short_wake() -> auth::WakeBudget {
        auth::WakeBudget {
            budget: Duration::from_millis(300),
            retry: Duration::from_millis(50),
        }
    }

    fn run_until(
        cx: &mut gpui::TestAppContext,
        timeout: Duration,
        mut done: impl FnMut(&mut gpui::TestAppContext) -> bool,
    ) -> bool {
        let deadline = Instant::now() + timeout;
        loop {
            cx.run_until_parked();
            if done(cx) {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn presented() -> Vec<Presentation> {
        PRESENTED.with(|presented| presented.borrow().clone())
    }

    fn attempt_id(sign_in: &Entity<SignIn>, cx: &mut gpui::TestAppContext) -> Option<u64> {
        sign_in.read_with(cx, |sign_in, _| {
            sign_in.attempt.as_ref().map(|attempt| attempt.id)
        })
    }

    fn deep_link_lock() -> std::sync::MutexGuard<'static, ()> {
        auth::DEEP_LINK_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    #[gpui::test]
    fn dt05_sign_in_wakes_the_server_before_opening_the_browser(cx: &mut gpui::TestAppContext) {
        let _deep_link = deep_link_lock();
        let harness = Harness::new(None);
        let mock = &harness.mock;
        let (sign_in, _events) = init(cx, harness.runtime(), None);

        sign_in.update(cx, |sign_in, cx| sign_in.start(SignInOrigin::Settings, cx));
        assert!(run_until(cx, Duration::from_secs(5), |_| mock
            .count("/healthz")
            == 1));
        let head = mock.heads_for("/healthz").remove(0);
        assert!(head.starts_with("GET /healthz HTTP/1.1\r\n"), "{head}");
        assert!(
            !head.to_ascii_lowercase().contains("authorization:"),
            "{head}"
        );
        let id = sign_in.update(cx, |sign_in, cx| {
            assert!(sign_in.is_pending());
            assert!(sign_in.is_waking());
            sign_in.reopen(cx);
            sign_in.start(SignInOrigin::Editor, cx);
            assert_eq!(sign_in.pending_origin(), Some(SignInOrigin::Editor));
            sign_in.attempt.as_ref().unwrap().id
        });
        assert_eq!(cx.opened_url(), None);
        assert!(!auth::deep_link_armed());

        sign_in.update(cx, |sign_in, cx| {
            sign_in.open_browser(id + 1, "http://127.0.0.1:9/stale".into(), cx)
        });
        assert_eq!(cx.opened_url(), None);
        assert!(sign_in.read_with(cx, |sign_in, _| sign_in.is_waking()));

        mock.answer(OK);
        assert!(run_until(cx, Duration::from_secs(5), |cx| cx
            .opened_url()
            .is_some()));
        let opened = cx.opened_url().unwrap();
        assert!(
            opened.starts_with(&format!(
                "{}/api/desktop/session/request?type=api_key&port=",
                mock.origin
            )),
            "{opened}"
        );
        assert!(auth::deep_link_armed());
        sign_in.update(cx, |sign_in, cx| {
            assert!(sign_in.is_pending());
            assert!(!sign_in.is_waking());
            assert_eq!(
                sign_in.attempt.as_ref().unwrap().url.as_deref(),
                Some(opened.as_str())
            );
            sign_in.cancel(cx);
            assert!(!sign_in.is_pending());
        });
        cx.run_until_parked();
        assert!(!auth::deep_link_armed());
    }

    #[gpui::test]
    fn dt05_sign_in_waits_through_503s_until_the_server_is_up(cx: &mut gpui::TestAppContext) {
        let _deep_link = deep_link_lock();
        let harness = Harness::new(Some(WAKING));
        let mock = &harness.mock;
        let (sign_in, events) = init(
            cx,
            harness.runtime(),
            Some(auth::WakeBudget {
                budget: Duration::from_secs(10),
                retry: Duration::from_millis(50),
            }),
        );

        sign_in.update(cx, |sign_in, cx| sign_in.start(SignInOrigin::Settings, cx));
        assert!(run_until(cx, Duration::from_secs(5), |_| mock
            .count("/healthz")
            >= 3));
        assert!(sign_in.read_with(cx, |sign_in, _| sign_in.is_waking()));
        assert_eq!(cx.opened_url(), None);
        assert!(!auth::deep_link_armed());

        mock.answer(OK);
        assert!(run_until(cx, Duration::from_secs(5), |cx| cx
            .opened_url()
            .is_some()));
        assert!(sign_in.read_with(cx, |sign_in, _| sign_in.is_pending()
            && !sign_in.is_waking()));
        assert!(auth::deep_link_armed());
        assert!(events.borrow().is_empty());
        assert!(presented().is_empty());
        sign_in.update(cx, |sign_in, cx| sign_in.cancel(cx));
    }

    #[gpui::test]
    fn dt05_sign_in_fails_cleanly_when_the_server_never_wakes(cx: &mut gpui::TestAppContext) {
        let _deep_link = deep_link_lock();
        let harness = Harness::new(Some(WAKING));
        let mock = &harness.mock;
        let (sign_in, events) = init(cx, harness.runtime(), Some(short_wake()));

        sign_in.update(cx, |sign_in, cx| sign_in.start(SignInOrigin::Settings, cx));
        assert!(sign_in.read_with(cx, |sign_in, _| sign_in.is_waking()));
        assert!(run_until(cx, Duration::from_secs(5), |cx| !sign_in
            .read_with(cx, |sign_in, _| sign_in.is_pending())));

        assert_eq!(cx.opened_url(), None);
        assert!(!sign_in.read_with(cx, |sign_in, _| sign_in.is_waking()));
        assert!(mock.count("/healthz") >= 2, "{:?}", mock.targets());
        assert_eq!(mock.count("/api/desktop/session/request"), 0);
        assert!(!auth::deep_link_armed());
        let unreachable = tr::auth::server_unreachable().to_string();
        assert_eq!(
            *events.borrow(),
            [SignInEvent::Finished {
                origin: SignInOrigin::Settings,
                outcome: SignInOutcome::Failed(unreachable.clone()),
            }]
        );
        assert_eq!(presented(), [Presentation::FailureAlert(unreachable)]);
    }

    #[gpui::test]
    fn dt05_sign_in_fails_inline_when_healthz_hangs_past_the_budget(cx: &mut gpui::TestAppContext) {
        let _deep_link = deep_link_lock();
        let harness = Harness::new(None);
        let mock = &harness.mock;
        let (sign_in, events) = init(cx, harness.runtime(), Some(short_wake()));
        let origin = SignInOrigin::Overlay(TargetType::Display);

        sign_in.update(cx, |sign_in, cx| sign_in.start(origin, cx));
        assert!(run_until(cx, Duration::from_secs(5), |cx| !sign_in
            .read_with(cx, |sign_in, _| sign_in.is_pending())));

        assert_eq!(cx.opened_url(), None);
        assert_eq!(mock.count("/healthz"), 1);
        assert_eq!(
            *events.borrow(),
            [SignInEvent::Finished {
                origin,
                outcome: SignInOutcome::Failed(tr::auth::server_unreachable().to_string()),
            }]
        );
        assert!(presented().is_empty());
    }

    #[gpui::test]
    fn dt05_cancel_while_waking_never_opens_the_browser(cx: &mut gpui::TestAppContext) {
        let _deep_link = deep_link_lock();
        let harness = Harness::new(None);
        let mock = &harness.mock;
        let (sign_in, events) = init(cx, harness.runtime(), None);

        sign_in.update(cx, |sign_in, cx| sign_in.start(SignInOrigin::Settings, cx));
        assert!(run_until(cx, Duration::from_secs(5), |_| mock
            .count("/healthz")
            == 1));
        let first = attempt_id(&sign_in, cx).unwrap();
        sign_in.update(cx, |sign_in, cx| {
            sign_in.cancel(cx);
            assert!(!sign_in.is_pending());
            assert!(!sign_in.is_waking());
        });
        assert_eq!(
            *events.borrow(),
            [SignInEvent::Finished {
                origin: SignInOrigin::Settings,
                outcome: SignInOutcome::Cancelled,
            }]
        );

        mock.answer(OK);
        run_until(cx, Duration::from_millis(500), |_| false);
        assert_eq!(cx.opened_url(), None);
        assert_eq!(mock.count("/healthz"), 1);
        assert!(!auth::deep_link_armed());
        assert_eq!(events.borrow().len(), 1);
        assert!(presented().is_empty());

        sign_in.update(cx, |sign_in, cx| sign_in.start(SignInOrigin::Settings, cx));
        assert!(sign_in.read_with(cx, |sign_in, _| sign_in.is_waking()));
        let second = attempt_id(&sign_in, cx).unwrap();
        assert_ne!(first, second);
        assert!(run_until(cx, Duration::from_secs(5), |cx| cx
            .opened_url()
            .is_some()));
        assert_eq!(mock.count("/healthz"), 2);
        sign_in.update(cx, |sign_in, cx| sign_in.cancel(cx));
    }

    #[gpui::test]
    fn dt05_sign_in_completes_from_the_deep_link_after_the_wake(cx: &mut gpui::TestAppContext) {
        let _deep_link = deep_link_lock();
        let _shared_client = auth::SHARED_API_CLIENT_TEST_LOCK.blocking_lock();
        auth::reset_shared_api_client();
        let harness = Harness::new(Some(OK));
        let mock = &harness.mock;
        let (sign_in, events) = init(cx, harness.runtime(), None);
        let origin = SignInOrigin::Overlay(TargetType::Window);

        sign_in.update(cx, |sign_in, cx| sign_in.start(origin, cx));
        assert!(run_until(cx, Duration::from_secs(5), |cx| cx
            .opened_url()
            .is_some()));
        let state = reqwest::Url::parse(&cx.opened_url().unwrap())
            .unwrap()
            .query_pairs()
            .find(|(key, _)| key == "state")
            .map(|(_, state)| state.into_owned())
            .expect("the sign-in URL carries a state");
        auth::submit_deep_link(&format!(
            "cap-desktop://signin?api_key=wrong&user_id=u&state={state}"
        ));
        auth::submit_deep_link("cosmoxyn-loom://signin?api_key=wrong&user_id=u");
        auth::submit_deep_link(
            "cosmoxyn-loom://signin?api_key=wrong&user_id=u&state=another-attempts-state",
        );
        run_until(cx, Duration::from_millis(100), |_| false);
        assert!(sign_in.read_with(cx, |sign_in, _| sign_in.is_pending()));
        assert!(!crate::store::auth_snapshot().signed_in());

        auth::submit_deep_link(&format!(
            "cosmoxyn-loom://signin?api_key=loom_key&user_id=user-1&state={state}"
        ));
        assert!(run_until(cx, Duration::from_secs(10), |_| events
            .borrow()
            .contains(&SignInEvent::AccountRefreshed)));

        assert_eq!(
            *events.borrow(),
            [
                SignInEvent::Finished {
                    origin,
                    outcome: SignInOutcome::SignedIn,
                },
                SignInEvent::AccountRefreshed,
            ]
        );
        assert_eq!(presented(), [Presentation::ActivateApp]);
        let snapshot = crate::store::auth_snapshot();
        assert_eq!(snapshot.token.as_deref(), Some("loom_key"));
        assert!(!sign_in.read_with(cx, |sign_in, _| sign_in.is_pending()));
        assert!(!auth::deep_link_armed());
        let plan = mock.heads_for("/api/desktop/plan");
        assert_eq!(plan.len(), 1);
        assert!(
            plan[0]
                .to_ascii_lowercase()
                .contains("authorization: bearer loom_key\r\n"),
            "{}",
            plan[0]
        );
        auth::reset_shared_api_client();
    }

    #[gpui::test]
    fn dt05_sign_in_times_out_after_15_minutes_without_a_callback(cx: &mut gpui::TestAppContext) {
        let _deep_link = deep_link_lock();
        let harness = Harness::new(Some(OK));
        let mock = &harness.mock;
        let (sign_in, events) = init(cx, harness.runtime(), None);

        sign_in.update(cx, |sign_in, cx| sign_in.start(SignInOrigin::Editor, cx));
        assert!(run_until(cx, Duration::from_secs(5), |cx| cx
            .opened_url()
            .is_some()));
        cx.executor()
            .advance_clock(auth::SIGN_IN_TIMEOUT - Duration::from_secs(1));
        cx.run_until_parked();
        assert!(sign_in.read_with(cx, |sign_in, _| sign_in.is_pending()));
        cx.executor().advance_clock(Duration::from_secs(2));
        assert!(run_until(cx, Duration::from_secs(5), |cx| !sign_in
            .read_with(cx, |sign_in, _| sign_in.is_pending())));
        assert_eq!(
            *events.borrow(),
            [SignInEvent::Finished {
                origin: SignInOrigin::Editor,
                outcome: SignInOutcome::TimedOut,
            }]
        );
        assert_eq!(mock.count("/healthz"), 1);
        assert!(presented().is_empty());
        assert!(!auth::deep_link_armed());
    }

    #[gpui::test]
    fn starting_again_after_the_browser_opened_reopens_the_same_page(
        cx: &mut gpui::TestAppContext,
    ) {
        let _deep_link = deep_link_lock();
        let harness = Harness::new(Some(OK));
        let mock = &harness.mock;
        let (sign_in, _events) = init(cx, harness.runtime(), None);

        sign_in.update(cx, |sign_in, cx| sign_in.start(SignInOrigin::Settings, cx));
        assert!(run_until(cx, Duration::from_secs(5), |cx| cx
            .opened_url()
            .is_some()));
        let first = cx.opened_url().unwrap();
        let id = attempt_id(&sign_in, cx);
        sign_in.update(cx, |sign_in, cx| {
            sign_in.start(SignInOrigin::ScreenshotEditor, cx);
            sign_in.reopen(cx);
        });
        assert_eq!(cx.opened_url().as_deref(), Some(first.as_str()));
        assert_eq!(attempt_id(&sign_in, cx), id);
        assert_eq!(
            sign_in.read_with(cx, |sign_in, _| sign_in.pending_origin()),
            Some(SignInOrigin::ScreenshotEditor)
        );
        assert_eq!(mock.count("/healthz"), 1);
        sign_in.update(cx, |sign_in, cx| sign_in.cancel(cx));
    }

    #[test]
    fn failures_alert_everywhere_except_the_overlay() {
        let failed = SignInOutcome::Failed("boom".into());
        for origin in [
            SignInOrigin::Settings,
            SignInOrigin::Editor,
            SignInOrigin::ScreenshotEditor,
        ] {
            assert_eq!(
                presentation(origin, &failed),
                Some(Presentation::FailureAlert("boom".into()))
            );
            assert_eq!(
                presentation(origin, &SignInOutcome::SignedIn),
                Some(Presentation::ActivateApp)
            );
            assert_eq!(presentation(origin, &SignInOutcome::TimedOut), None);
            assert_eq!(presentation(origin, &SignInOutcome::Cancelled), None);
        }
        let overlay = SignInOrigin::Overlay(TargetType::Area);
        assert_eq!(presentation(overlay, &failed), None);
        assert_eq!(
            presentation(overlay, &SignInOutcome::SignedIn),
            Some(Presentation::ActivateApp)
        );
    }
}
