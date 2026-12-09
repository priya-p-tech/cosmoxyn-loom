use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use gpui::{
    Context, Hsla, IntoElement as _, ParentElement as _, RenderImage, Styled as _, Window, div,
    img, px, svg,
};
use serde_json::{Map, Value};

use super::{
    api::{self, Channel},
    core_types::{Connection, YouTubeEnv, YouTubeError},
    keychain::{OsKeychain, SecretStore},
    messages::{LoomUserMessage as _, callback_pages},
    oauth, status,
};
use crate::{i18n::tr, settings_window::SettingsWindow, store, ui};

const STUDIO_URL: &str = "https://studio.youtube.com/";
const CREATE_CHANNEL_URL: &str = "https://www.youtube.com/create_channel";
const AVATAR_HOSTS: &[&str] = &["ggpht.com", "googleusercontent.com", "ytimg.com"];
const MAX_AVATAR_BYTES: usize = 2 * 1024 * 1024;
const AVATAR_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PagePhase {
    Idle,
    Waiting,
    Disconnecting,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Action {
    Connect,
    Reconnect,
    Cancel,
    OpenStudio,
    Switch,
    Disconnect,
    CreateChannel,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ChannelView {
    title: String,
    account: Option<String>,
    since: Option<String>,
    studio_url: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PageView {
    channel: Option<ChannelView>,
    waiting: bool,
    errors: Vec<String>,
    actions: Vec<(Action, bool)>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Checked {
    Unchanged,
    Updated(Connection),
    MarkReconnect,
    Show(YouTubeError),
}

pub(crate) struct YouTubePageState {
    phase: PagePhase,
    cancel: Option<Arc<AtomicBool>>,
    error: Option<YouTubeError>,
    avatar: Option<(String, Arc<RenderImage>)>,
    avatar_loading: Option<String>,
    checking: bool,
    generation: u64,
    env_override: Option<Result<Arc<YouTubeEnv>, YouTubeError>>,
}

impl YouTubePageState {
    pub(crate) fn new() -> Self {
        Self {
            phase: PagePhase::Idle,
            cancel: None,
            error: None,
            avatar: None,
            avatar_loading: None,
            checking: false,
            generation: 0,
            env_override: None,
        }
    }

    fn env(&self) -> Result<Arc<YouTubeEnv>, YouTubeError> {
        match &self.env_override {
            Some(env) => env.clone(),
            None => status::live_env(),
        }
    }

    fn next_generation(&mut self) -> u64 {
        self.generation = self.generation.wrapping_add(1);
        self.generation
    }

    #[cfg(test)]
    pub(crate) fn use_env(&mut self, env: Result<Arc<YouTubeEnv>, YouTubeError>) {
        self.env_override = Some(env);
    }
}

fn page_view(
    connection: Option<&Connection>,
    phase: PagePhase,
    error: Option<&YouTubeError>,
    env_error: Option<&YouTubeError>,
) -> PageView {
    let idle = phase == PagePhase::Idle;
    let can_connect = idle && env_error.is_none();
    let needs_reconnect = connection.is_some_and(|connection| connection.needs_reconnect);
    let mut errors = Vec::new();
    if let Some(error) = env_error {
        errors.push(error.user_message());
    }
    if needs_reconnect {
        errors.push(YouTubeError::ReconnectRequired.user_message());
    }
    if let Some(error) = error
        && *error != YouTubeError::Cancelled
        && !(needs_reconnect && *error == YouTubeError::ReconnectRequired)
    {
        errors.push(error.user_message());
    }
    let mut actions = Vec::new();
    match (phase, connection) {
        (PagePhase::Waiting, _) => actions.push((Action::Cancel, true)),
        (_, None) => actions.push((Action::Connect, can_connect)),
        (_, Some(_)) => {
            if needs_reconnect {
                actions.push((Action::Reconnect, can_connect));
            }
            actions.push((Action::OpenStudio, true));
            actions.push((Action::Switch, can_connect));
            actions.push((Action::Disconnect, idle));
        }
    }
    if error == Some(&YouTubeError::NoChannel) {
        actions.push((Action::CreateChannel, true));
    }
    PageView {
        channel: connection.map(|connection| ChannelView {
            title: if connection.channel_title.trim().is_empty() {
                connection.channel_id.clone()
            } else {
                connection.channel_title.clone()
            },
            account: connection
                .account_email
                .as_deref()
                .map(str::trim)
                .filter(|email| !email.is_empty())
                .map(str::to_string),
            since: connected_date(connection.connected_at, &chrono::Local),
            studio_url: studio_url(&connection.channel_id),
        }),
        waiting: phase == PagePhase::Waiting,
        errors,
        actions,
    }
}

fn studio_url(channel_id: &str) -> String {
    let safe = !channel_id.is_empty()
        && channel_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_');
    if safe {
        format!("https://studio.youtube.com/channel/{channel_id}")
    } else {
        STUDIO_URL.to_string()
    }
}

fn connected_date<Tz: chrono::TimeZone>(millis: i64, zone: &Tz) -> Option<String>
where
    Tz::Offset: std::fmt::Display,
{
    if millis <= 0 {
        return None;
    }
    chrono::DateTime::from_timestamp_millis(millis)
        .map(|date| date.with_timezone(zone).format("%b %-d, %Y").to_string())
}

fn company_email(auth: &Map<String, Value>, profile: &Map<String, Value>) -> Option<String> {
    let user_id = auth.get("user_id").and_then(Value::as_str);
    let cached_user_id = match profile.get("userId")? {
        Value::Null => None,
        Value::String(value) => Some(value.as_str()),
        _ => return None,
    };
    if cached_user_id != user_id {
        return None;
    }
    profile
        .get("profile")
        .and_then(|profile| profile.get("email"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|email| !email.is_empty())
        .map(str::to_string)
}

fn checked_connection(current: &Connection, result: Result<Channel, YouTubeError>) -> Checked {
    match result {
        Ok(channel) if channel.id != current.channel_id => Checked::Unchanged,
        Ok(channel)
            if channel.title == current.channel_title
                && channel.thumbnail_url == current.channel_thumbnail_url =>
        {
            Checked::Unchanged
        }
        Ok(channel) => Checked::Updated(Connection {
            channel_title: channel.title,
            channel_thumbnail_url: channel.thumbnail_url,
            ..current.clone()
        }),
        Err(YouTubeError::NotConnected) => Checked::MarkReconnect,
        Err(error @ (YouTubeError::YouTubeOff | YouTubeError::NoChannel)) => Checked::Show(error),
        Err(_) => Checked::Unchanged,
    }
}

fn avatar_url_allowed(url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(url) else {
        return false;
    };
    url.scheme() == "https"
        && url.port().is_none()
        && url.host_str().is_some_and(|host| {
            AVATAR_HOSTS
                .iter()
                .any(|allowed| host == *allowed || host.ends_with(&format!(".{allowed}")))
        })
}

async fn download_avatar(http: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let response = http
        .get(url)
        .timeout(AVATAR_TIMEOUT)
        .send()
        .await
        .map_err(|error| YouTubeError::network(&error).code().to_string())?;
    if !response.status().is_success() {
        return Err(format!("status {}", response.status().as_u16()));
    }
    let is_image = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.to_ascii_lowercase().starts_with("image/"));
    if !is_image {
        return Err("not an image".to_string());
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_AVATAR_BYTES as u64)
    {
        return Err("too large".to_string());
    }
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| YouTubeError::network(&error).code().to_string())?
    {
        if bytes.len() + chunk.len() > MAX_AVATAR_BYTES {
            return Err("too large".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn fetch_avatar(url: String) -> Result<Arc<RenderImage>, String> {
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| error.to_string())?;
    let bytes = download_avatar(&http, &url).await?;
    let image = image::load_from_memory(&bytes).map_err(|error| error.to_string())?;
    Ok(crate::library::rgba_to_render_image(image.into_rgba8()))
}

fn forget_locally(secrets: &dyn SecretStore) -> Result<(), YouTubeError> {
    let deleted = secrets.delete();
    let cleared = status::clear_connection();
    deleted?;
    if cleared {
        Ok(())
    } else {
        Err(YouTubeError::Io(
            "could not clear the YouTube connection".to_string(),
        ))
    }
}

impl SettingsWindow {
    pub(crate) fn youtube_page_shown(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(connection) = status::connection() else {
            self.youtube_drop_avatar(window);
            return;
        };
        self.youtube_load_avatar(connection.channel_thumbnail_url.as_deref(), window, cx);
        let page = &self.youtube_page;
        if connection.needs_reconnect || page.phase != PagePhase::Idle || page.checking {
            return;
        }
        let Ok(env) = page.env() else {
            return;
        };
        self.youtube_page.checking = true;
        let generation = self.youtube_page.generation;
        self.spawn_tokio(
            window,
            cx,
            async move { api::my_channel(&env).await },
            move |this, result, window, cx| {
                this.youtube_page.checking = false;
                if this.youtube_page.generation != generation {
                    return;
                }
                let Some(current) = status::connection() else {
                    return;
                };
                if let Err(error) = &result {
                    tracing::info!(code = error.code(), "YouTube connection check failed");
                }
                match checked_connection(&current, result) {
                    Checked::Unchanged => {}
                    Checked::Updated(updated) => {
                        if !status::save_connection(&updated) {
                            tracing::warn!("could not save the refreshed YouTube channel");
                        }
                        this.youtube_load_avatar(
                            updated.channel_thumbnail_url.as_deref(),
                            window,
                            cx,
                        );
                    }
                    Checked::MarkReconnect => {
                        if !status::mark_needs_reconnect() {
                            tracing::warn!("could not mark YouTube for reconnect");
                        }
                    }
                    Checked::Show(error) => this.youtube_page.error = Some(error),
                }
            },
        );
    }

    pub(crate) fn render_youtube(&self, cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        let page = &self.youtube_page;
        let connection = status::connection();
        let env_error = page.env().err();
        let view = page_view(
            connection.as_ref(),
            page.phase,
            page.error.as_ref(),
            env_error.as_ref(),
        );
        vec![
            self.section(
                tr::loom::youtube::title(),
                Some(tr::loom::youtube::description()),
                None,
                vec![
                    self.card(true)
                        .child(self.youtube_card(&view, cx))
                        .into_any_element(),
                ],
            )
            .into_any_element(),
        ]
    }

    fn youtube_card(&self, view: &PageView, cx: &mut Context<Self>) -> gpui::Div {
        let theme = self.theme;
        let muted = |text: String| {
            div()
                .text_size(px(12.))
                .line_height(px(16.))
                .text_color(theme.settings_muted())
                .child(text)
        };
        let mut details = div().flex().flex_col().gap(px(2.)).min_w_0();
        match &view.channel {
            Some(channel) => {
                details = details.child(div().text_size(px(13.)).child(channel.title.clone()));
                if let Some(account) = &channel.account {
                    details = details.child(muted(tr::loom::youtube::connected_as(account)));
                }
                if let Some(since) = &channel.since {
                    details = details.child(muted(tr::loom::youtube::connected_since(since)));
                }
            }
            None => {
                details = details
                    .child(div().text_size(px(13.)).child(tr::loom::youtube::title()))
                    .child(muted(tr::loom::youtube::not_connected().to_string()));
            }
        }
        let mut card = div().flex().flex_col().gap(px(16.)).child(
            div()
                .flex()
                .flex_row()
                .items_center()
                .gap(px(12.))
                .child(self.youtube_avatar(view.channel.is_some()))
                .child(details),
        );
        if view.waiting {
            card = card.child(muted(tr::loom::youtube::waiting().to_string()));
        }
        for error in &view.errors {
            card = card.child(
                div()
                    .text_size(px(12.))
                    .line_height(px(16.))
                    .text_color(Hsla::from(theme.red_9))
                    .child(error.clone()),
            );
        }
        let studio_url = view.channel.as_ref().map_or_else(
            || STUDIO_URL.to_string(),
            |channel| channel.studio_url.clone(),
        );
        let mut buttons = div().flex().flex_row().flex_wrap().gap(px(8.));
        for (action, enabled) in &view.actions {
            buttons = buttons.child(self.youtube_button(*action, *enabled, &studio_url, cx));
        }
        card.child(buttons)
    }

    fn youtube_avatar(&self, connected: bool) -> gpui::AnyElement {
        if connected && let Some((_, image)) = &self.youtube_page.avatar {
            use gpui::StyledImage as _;
            return img(image.clone())
                .size(px(32.))
                .flex_shrink_0()
                .object_fit(gpui::ObjectFit::Cover)
                .rounded_full()
                .into_any_element();
        }
        div()
            .flex()
            .items_center()
            .justify_center()
            .size(px(32.))
            .flex_shrink_0()
            .rounded_full()
            .bg(self.theme.settings_fill())
            .child(
                svg()
                    .path("icons/video.svg")
                    .size(px(16.))
                    .text_color(self.theme.settings_muted()),
            )
            .into_any_element()
    }

    fn youtube_button(
        &self,
        action: Action,
        enabled: bool,
        studio_url: &str,
        cx: &mut Context<Self>,
    ) -> ui::Button {
        let disabled = !enabled;
        match action {
            Action::Connect => self.button(
                "youtube-connect",
                (ui::ButtonVariant::Primary, None),
                tr::loom::youtube::connect(),
                disabled,
                cx,
                |this, window, cx| {
                    let hint = this.youtube_login_hint(None);
                    this.youtube_connect(hint, window, cx);
                },
            ),
            Action::Reconnect => self.button(
                "youtube-reconnect",
                (ui::ButtonVariant::Primary, None),
                tr::loom::youtube::reconnect(),
                disabled,
                cx,
                |this, window, cx| {
                    let account =
                        status::connection().and_then(|connection| connection.account_email);
                    let hint = this.youtube_login_hint(account);
                    this.youtube_connect(hint, window, cx);
                },
            ),
            Action::Cancel => self.button(
                "youtube-cancel",
                (ui::ButtonVariant::Gray, None),
                tr::loom::youtube::cancel(),
                disabled,
                cx,
                |this, _window, cx| this.youtube_cancel(cx),
            ),
            Action::OpenStudio => {
                let url = studio_url.to_string();
                self.button(
                    "youtube-open-studio",
                    (ui::ButtonVariant::Gray, None),
                    tr::loom::youtube::open_studio(),
                    disabled,
                    cx,
                    move |_this, _window, cx| cx.open_url(&url),
                )
            }
            Action::Switch => self.button(
                "youtube-switch",
                (ui::ButtonVariant::Gray, None),
                tr::loom::youtube::switch(),
                disabled,
                cx,
                |this, window, cx| this.youtube_connect(None, window, cx),
            ),
            Action::Disconnect => self.button(
                "youtube-disconnect",
                (ui::ButtonVariant::Destructive, None),
                tr::loom::youtube::disconnect(),
                disabled,
                cx,
                |this, window, cx| this.youtube_disconnect(window, cx),
            ),
            Action::CreateChannel => self.button(
                "youtube-create-channel",
                (ui::ButtonVariant::Gray, None),
                tr::loom::youtube::create_channel(),
                disabled,
                cx,
                |_this, _window, cx| cx.open_url(CREATE_CHANNEL_URL),
            ),
        }
    }

    fn youtube_login_hint(&self, preferred: Option<String>) -> Option<String> {
        preferred
            .map(|email| email.trim().to_string())
            .filter(|email| !email.is_empty())
            .or_else(|| {
                company_email(
                    &store::store_section("auth"),
                    &store::store_section("user_profile"),
                )
            })
    }

    fn youtube_connect(
        &mut self,
        login_hint: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.youtube_page.phase != PagePhase::Idle {
            return;
        }
        let attempt = self.youtube_page.env().and_then(|env| {
            oauth::begin_connect(&env, login_hint.as_deref(), callback_pages())
                .map(|attempt| (env, attempt))
        });
        let (env, attempt) = match attempt {
            Ok(started) => started,
            Err(error) => {
                tracing::warn!(code = error.code(), "could not start YouTube connect");
                self.youtube_page.error = Some(error);
                cx.notify();
                return;
            }
        };
        let generation = self.youtube_page.next_generation();
        let cancel = Arc::new(AtomicBool::new(false));
        self.youtube_page.phase = PagePhase::Waiting;
        self.youtube_page.error = None;
        self.youtube_page.cancel = Some(cancel.clone());
        cx.open_url(&attempt.browser_url);
        cx.notify();
        self.spawn_tokio(
            window,
            cx,
            async move { oauth::finish_connect(&env, attempt, cancel).await },
            move |this, result, window, cx| {
                if this.youtube_page.generation != generation {
                    return;
                }
                this.youtube_page.phase = PagePhase::Idle;
                this.youtube_page.cancel = None;
                match result {
                    Ok(connection) => {
                        tracing::info!("YouTube connected");
                        this.youtube_page.error = None;
                        this.youtube_load_avatar(
                            connection.channel_thumbnail_url.as_deref(),
                            window,
                            cx,
                        );
                    }
                    Err(YouTubeError::Cancelled) => {}
                    Err(error) => {
                        tracing::warn!(code = error.code(), "YouTube connect failed");
                        this.youtube_page.error = Some(error);
                    }
                }
            },
        );
    }

    fn youtube_cancel(&mut self, cx: &mut Context<Self>) {
        if let Some(cancel) = self.youtube_page.cancel.take() {
            cancel.store(true, Ordering::Release);
        }
        if self.youtube_page.phase == PagePhase::Waiting {
            self.youtube_page.next_generation();
            self.youtube_page.phase = PagePhase::Idle;
        }
        self.youtube_page.error = None;
        cx.notify();
    }

    fn youtube_disconnect(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.youtube_page.phase != PagePhase::Idle {
            return;
        }
        let answer = window.prompt(
            gpui::PromptLevel::Warning,
            tr::loom::youtube::disconnect_confirm(),
            None,
            &[
                gpui::PromptButton::ok(tr::loom::youtube::disconnect()),
                gpui::PromptButton::cancel(tr::common::cancel()),
            ],
            cx,
        );
        cx.spawn_in(window, async move |this, cx| {
            if answer.await.ok() != Some(0) {
                return;
            }
            this.update_in(cx, |this, window, cx| {
                this.youtube_disconnect_confirmed(window, cx);
            })
            .ok();
        })
        .detach();
    }

    fn youtube_disconnect_confirmed(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.youtube_page.phase != PagePhase::Idle {
            return;
        }
        let generation = self.youtube_page.next_generation();
        self.youtube_page.phase = PagePhase::Disconnecting;
        self.youtube_page.error = None;
        let env = self.youtube_page.env();
        cx.notify();
        self.spawn_tokio(
            window,
            cx,
            async move {
                match env {
                    Ok(env) => oauth::disconnect(&env).await,
                    Err(_) => forget_locally(&OsKeychain::youtube()),
                }
            },
            move |this, result, window, _cx| {
                if this.youtube_page.generation != generation {
                    return;
                }
                this.youtube_page.phase = PagePhase::Idle;
                this.youtube_drop_avatar(window);
                match result {
                    Ok(()) => tracing::info!("YouTube disconnected"),
                    Err(error) => {
                        tracing::warn!(code = error.code(), "YouTube disconnect incomplete");
                        this.youtube_page.error = Some(error);
                    }
                }
            },
        );
    }

    fn youtube_load_avatar(
        &mut self,
        url: Option<&str>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let url = url
            .filter(|url| avatar_url_allowed(url))
            .map(str::to_string);
        let page = &self.youtube_page;
        let current = page.avatar.as_ref().map(|(url, _)| url);
        if url.is_some() && (current == url.as_ref() || page.avatar_loading == url) {
            return;
        }
        self.youtube_drop_avatar(window);
        let Some(url) = url else {
            return;
        };
        self.youtube_page.avatar_loading = Some(url.clone());
        let requested = url.clone();
        self.spawn_tokio(
            window,
            cx,
            fetch_avatar(url),
            move |this, result, window, _cx| {
                if this.youtube_page.avatar_loading.as_ref() != Some(&requested) {
                    return;
                }
                this.youtube_page.avatar_loading = None;
                let still_current = status::connection().is_some_and(|connection| {
                    connection.channel_thumbnail_url.as_ref() == Some(&requested)
                });
                match result {
                    Ok(image) if still_current => {
                        this.youtube_drop_avatar(window);
                        this.youtube_page.avatar = Some((requested, image));
                    }
                    Ok(image) => {
                        let _ = window.drop_image(image);
                    }
                    Err(error) => tracing::info!("YouTube channel picture not loaded: {error}"),
                }
            },
        );
    }

    fn youtube_drop_avatar(&mut self, window: &mut Window) {
        self.youtube_page.avatar_loading = None;
        if let Some((_, image)) = self.youtube_page.avatar.take() {
            let _ = window.drop_image(image);
        }
    }
}

#[cfg(test)]
mod tests;
