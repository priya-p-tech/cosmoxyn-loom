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
use crate::platform;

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
    url: String,
    waking: bool,
    task: Task<()>,
}

pub struct SignIn {
    attempt: Option<Attempt>,
    next_id: u64,
}

struct SignInGlobal(Entity<SignIn>);

impl Global for SignInGlobal {}

impl EventEmitter<SignInEvent> for SignIn {}

impl SignIn {
    pub fn init(cx: &mut App) {
        let entity = cx.new(|_| Self {
            attempt: None,
            next_id: 1,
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
        self.attempt.as_ref().is_some_and(|attempt| attempt.waking)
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
            if !attempt.waking {
                cx.open_url(&attempt.url);
            }
            cx.notify();
            return;
        }

        let session = auth::begin_sign_in();
        let url = session.url.clone();
        let id = self.next_id;
        self.next_id += 1;
        let timeout = cx.background_executor().timer(auth::SIGN_IN_TIMEOUT);
        let task = cx.spawn(async move |this, cx| {
            let server = session.server.clone();
            let woke =
                gpui_tokio::Tokio::spawn(cx, async move { auth::wake_server(&server).await }).await;
            let outcome = if matches!(woke, Ok(Ok(()))) {
                if this
                    .update(cx, |this, cx| this.open_browser(id, cx))
                    .is_err()
                {
                    return;
                }
                match session.wait(timeout).await {
                    Ok(params) => match auth::process_auth_data(params) {
                        Ok(()) => {
                            session.mark_completed();
                            SignInOutcome::SignedIn
                        }
                        Err(error) => SignInOutcome::Failed(error),
                    },
                    Err(auth::SignInWaitError::TimedOut) => SignInOutcome::TimedOut,
                }
            } else {
                SignInOutcome::Failed(tr::auth::server_unreachable().to_string())
            };
            drop(session);

            let Ok(Some(origin)) = this.update(cx, |this, cx| this.finish(id, outcome.clone(), cx))
            else {
                return;
            };
            // After the update, not inside it: both re-enter the run loop. The
            // main window's prompt shows its own failures inline.
            match &outcome {
                SignInOutcome::SignedIn => platform::activate_app(),
                SignInOutcome::Failed(error) if !matches!(origin, SignInOrigin::Overlay(_)) => {
                    platform::alert_dialog(tr::auth::sign_in_failed(), error)
                }
                _ => {}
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
            url,
            waking: true,
            task,
        });
        cx.notify();
    }

    fn open_browser(&mut self, id: u64, cx: &mut Context<Self>) {
        if let Some(attempt) = self.attempt.as_mut().filter(|attempt| attempt.id == id) {
            attempt.waking = false;
            cx.open_url(&attempt.url);
            cx.notify();
        }
    }

    pub fn reopen(&mut self, cx: &mut Context<Self>) {
        if let Some(attempt) = self.attempt.as_ref().filter(|attempt| !attempt.waking) {
            cx.open_url(&attempt.url);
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[gpui::test]
    fn dt05_sign_in_wakes_the_server_before_opening_the_browser(cx: &mut gpui::TestAppContext) {
        let _deep_link = auth::DEEP_LINK_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        let listener = runtime
            .block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))
            .unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        let (head_tx, head_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = tokio::sync::oneshot::channel::<()>();
        runtime.spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut head = Vec::new();
            while !head.ends_with(b"\r\n\r\n") {
                head.push(stream.read_u8().await.unwrap());
            }
            head_tx.send(String::from_utf8(head).unwrap()).unwrap();
            release_rx.await.ok();
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}")
                .await
                .unwrap();
        });
        let directory = tempfile::tempdir().unwrap();
        crate::store::set_test_tauri_store_path(Some(directory.path().join("store")));
        assert!(crate::store::set_store_setting(
            crate::store::GENERAL_SETTINGS,
            "serverUrl",
            server.clone().into()
        ));
        cx.executor().allow_parking();
        let handle = runtime.handle().clone();
        cx.update(|cx| gpui_tokio::init_from_handle(cx, handle));
        cx.update(SignIn::init);
        let sign_in = cx.update(|cx| SignIn::global(cx));

        sign_in.update(cx, |sign_in, cx| sign_in.start(SignInOrigin::Settings, cx));
        cx.run_until_parked();
        let head = head_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(head.starts_with("GET /healthz HTTP/1.1\r\n"), "{head}");
        let id = sign_in.update(cx, |sign_in, cx| {
            assert!(sign_in.is_pending());
            assert!(sign_in.is_waking());
            sign_in.reopen(cx);
            sign_in.start(SignInOrigin::Editor, cx);
            let attempt = sign_in.attempt.as_ref().unwrap();
            assert_eq!(attempt.origin, SignInOrigin::Editor);
            attempt.id
        });
        assert_eq!(cx.opened_url(), None);

        sign_in.update(cx, |sign_in, cx| sign_in.open_browser(id + 1, cx));
        assert_eq!(cx.opened_url(), None);
        release_tx.send(()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while cx.opened_url().is_none() && Instant::now() < deadline {
            cx.run_until_parked();
            std::thread::sleep(Duration::from_millis(10));
        }
        let opened = cx.opened_url().expect("browser opened after the wake");
        assert!(
            opened.starts_with(&format!(
                "{server}/api/desktop/session/request?type=api_key&port="
            )),
            "{opened}"
        );
        sign_in.update(cx, |sign_in, cx| {
            assert!(sign_in.is_pending());
            assert!(!sign_in.is_waking());
            sign_in.cancel(cx);
            assert!(!sign_in.is_pending());
        });
        crate::store::set_test_tauri_store_path(None);
        runtime.shutdown_background();
    }
}
