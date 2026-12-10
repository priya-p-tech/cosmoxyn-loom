use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

use gpui::{
    AppContext as _, Context, Entity, Hsla, InteractiveElement as _, IntoElement as _, MouseButton,
    ParentElement as _, SharedString, StatefulInteractiveElement as _, Styled as _, Window, div,
    prelude::FluentBuilder as _, px, svg,
};

use crate::{
    i18n::tr,
    settings_window::{Page, SettingsWindow},
    sign_in::{SignIn, SignInEvent, SignInOutcome},
    store,
    team_api::{
        Comment, ListQuery, TeamApi, TeamApiError, Thread, Video, WakePolicy, search_text, threads,
    },
    ui,
};

const SEARCH_DEBOUNCE: Duration = Duration::from_millis(300);
const WAKING_AFTER: Duration = Duration::from_secs(3);
const COPIED_FOR: Duration = Duration::from_secs(2);
const TRANSCRIPT_PREVIEW: usize = 1_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Load {
    Idle,
    First,
    More,
}

#[derive(Debug, Default)]
struct Detail {
    comments: Option<Result<Vec<Thread>, TeamApiError>>,
    transcript: Option<Result<Option<String>, TeamApiError>>,
    comments_loading: bool,
}

pub(crate) struct TeamVideosState {
    search_input: Entity<ui::TextInputState>,
    query: String,
    items_query: String,
    items: Vec<Video>,
    next_cursor: Option<String>,
    load: Load,
    loaded: bool,
    waking: bool,
    error: Option<(Load, TeamApiError)>,
    action_error: Option<TeamApiError>,
    expanded: Option<String>,
    details: HashMap<String, Detail>,
    deleting: HashSet<String>,
    copied: Option<String>,
    copied_reset: Option<gpui::Task<()>>,
    debounce: Option<gpui::Task<()>>,
    waking_timer: Option<gpui::Task<()>>,
    generation: u64,
    wake: WakePolicy,
    _search_events: gpui::Subscription,
    sign_in_events: Option<gpui::Subscription>,
}

impl TeamVideosState {
    pub(crate) fn new(window: &mut Window, cx: &mut Context<SettingsWindow>) -> Self {
        let search_input = cx.new(|cx| ui::TextInputState::single_line(window, cx));
        let search_events = cx.subscribe_in(
            &search_input,
            window,
            |this: &mut SettingsWindow, input, event, window, cx| {
                this.team_videos_search_event(input, event, window, cx);
            },
        );
        Self {
            search_input,
            query: String::new(),
            items_query: String::new(),
            items: Vec::new(),
            next_cursor: None,
            load: Load::Idle,
            loaded: false,
            waking: false,
            error: None,
            action_error: None,
            expanded: None,
            details: HashMap::new(),
            deleting: HashSet::new(),
            copied: None,
            copied_reset: None,
            debounce: None,
            waking_timer: None,
            generation: 0,
            wake: WakePolicy::LIVE,
            _search_events: search_events,
            sign_in_events: None,
        }
    }

    fn next_generation(&mut self) -> u64 {
        self.generation = self.generation.wrapping_add(1);
        self.generation
    }

    fn needs_sign_in(&self) -> bool {
        matches!(self.error, Some((_, TeamApiError::SignedOut)))
            || !store::auth_snapshot().signed_in()
    }

    fn signed_out(&mut self) {
        self.forget();
        self.error = Some((Load::First, TeamApiError::SignedOut));
    }

    fn drop_page(&mut self) {
        self.items.clear();
        self.next_cursor = None;
        self.loaded = false;
        self.expanded = None;
        self.details.clear();
        self.copied = None;
    }

    fn video(&self, id: &str) -> Option<&Video> {
        self.items.iter().find(|video| video.id == id)
    }

    fn forget(&mut self) {
        self.next_generation();
        self.drop_page();
        self.items_query.clear();
        self.load = Load::Idle;
        self.waking = false;
        self.waking_timer = None;
        self.error = None;
        self.action_error = None;
    }

    fn remove(&mut self, id: &str) {
        self.items.retain(|video| video.id != id);
        self.details.remove(id);
        if self.expanded.as_deref() == Some(id) {
            self.expanded = None;
        }
        if self.copied.as_deref() == Some(id) {
            self.copied = None;
        }
    }
}

fn team_api(wake: WakePolicy) -> Result<TeamApi, TeamApiError> {
    let token = store::auth_snapshot()
        .token
        .filter(|token| !token.trim().is_empty())
        .ok_or(TeamApiError::SignedOut)?;
    Ok(TeamApi::new(&crate::auth::server_url(), &token, wake))
}

pub(crate) fn format_timestamp(secs: u32, duration_secs: u32) -> String {
    let seconds = secs % 60;
    if secs.max(duration_secs) >= 3_600 {
        format!("{}:{:02}:{seconds:02}", secs / 3_600, secs / 60 % 60)
    } else {
        format!("{}:{seconds:02}", secs / 60)
    }
}

fn comment_url(watch_url: &str, time_sec: Option<u32>) -> String {
    match (time_sec, reqwest::Url::parse(watch_url)) {
        (Some(time), Ok(mut url)) => {
            url.query_pairs_mut().append_pair("t", &time.to_string());
            url.to_string()
        }
        _ => watch_url.to_string(),
    }
}

fn video_date<Tz: chrono::TimeZone>(created_at: &str, zone: &Tz) -> Option<String>
where
    Tz::Offset: std::fmt::Display,
{
    chrono::DateTime::parse_from_rfc3339(created_at)
        .ok()
        .map(|date| date.with_timezone(zone).format("%b %-d, %Y").to_string())
}

fn video_subtitle(video: &Video) -> String {
    let mut parts = vec![video.owner.display_name().to_string()];
    parts.extend(video_date(&video.created_at, &chrono::Local));
    parts.push(format_timestamp(video.duration_sec, video.duration_sec));
    parts.join(" · ")
}

fn transcript_preview(text: &str) -> Option<String> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let mut preview: String = text.chars().take(TRANSCRIPT_PREVIEW).collect();
    if text.chars().nth(TRANSCRIPT_PREVIEW).is_some() {
        preview.push('…');
    }
    Some(preview)
}

fn error_message(error: &TeamApiError) -> String {
    match error {
        TeamApiError::SignedOut => tr::loom::team_api::error::signed_out().to_string(),
        TeamApiError::Forbidden => tr::loom::team_api::error::forbidden().to_string(),
        TeamApiError::NotFound => tr::loom::team_api::error::not_found().to_string(),
        TeamApiError::Validation(message) => message.clone(),
        TeamApiError::RateLimited => tr::loom::team_api::error::rate_limited().to_string(),
        TeamApiError::ServerWaking | TeamApiError::Network(_) => {
            tr::loom::team_api::error::network().to_string()
        }
        TeamApiError::Server(status, _) => tr::loom::team_api::error::server(status),
        TeamApiError::Decode(_) => tr::loom::team_api::error::server("bad_reply"),
    }
}

fn empty_message(query: &str) -> &'static str {
    if query.is_empty() {
        tr::loom::team_videos::empty()
    } else {
        tr::loom::team_videos::empty_matching()
    }
}

impl SettingsWindow {
    pub(crate) fn team_videos_shown(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.team_videos.sign_in_events.is_none() {
            let sign_in = SignIn::global(cx);
            self.team_videos.sign_in_events = Some(cx.subscribe_in(
                &sign_in,
                window,
                |this: &mut SettingsWindow, _, event, window, cx| {
                    if let SignInEvent::Finished {
                        outcome: SignInOutcome::SignedIn,
                        ..
                    } = event
                        && this.page == Page::TeamVideos
                    {
                        this.team_videos_shown(window, cx);
                    }
                },
            ));
        }
        self.team_videos.details.clear();
        self.team_videos.expanded = None;
        if !store::auth_snapshot().signed_in() {
            self.team_videos.forget();
            cx.notify();
            return;
        }
        self.team_videos_load(Load::First, window, cx);
    }

    fn team_videos_search_event(
        &mut self,
        input: &Entity<ui::TextInputState>,
        event: &ui::TextInputEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let text = input.read(cx).text().to_string();
        match event {
            ui::TextInputEvent::Changed => {
                self.team_videos.debounce = Some(cx.spawn_in(window, async move |this, cx| {
                    cx.background_executor().timer(SEARCH_DEBOUNCE).await;
                    this.update_in(cx, |this, window, cx| {
                        this.team_videos_search(&text, window, cx);
                    })
                    .ok();
                }));
            }
            ui::TextInputEvent::Confirmed => {
                self.team_videos.debounce = None;
                self.team_videos_search(&text, window, cx);
            }
            ui::TextInputEvent::Cancelled if !text.is_empty() => {
                self.team_videos.debounce = None;
                input.update(cx, |input, cx| input.set_text("", cx));
                self.team_videos_search("", window, cx);
            }
            _ => {}
        }
    }

    fn team_videos_search(&mut self, raw: &str, window: &mut Window, cx: &mut Context<Self>) {
        let query = search_text(raw);
        let state = &self.team_videos;
        if state.needs_sign_in() {
            return;
        }
        let current = state.loaded || state.load == Load::First;
        if query == state.query && current && state.error.is_none() {
            return;
        }
        self.team_videos.query = query;
        self.team_videos_load(Load::First, window, cx);
    }

    fn team_videos_load(&mut self, load: Load, window: &mut Window, cx: &mut Context<Self>) {
        let state = &mut self.team_videos;
        let cursor = match load {
            Load::Idle => return,
            Load::First => None,
            Load::More => {
                if state.load != Load::Idle || state.needs_sign_in() {
                    return;
                }
                match state.next_cursor.clone() {
                    Some(cursor) => Some(cursor),
                    None => return,
                }
            }
        };
        let api = match team_api(state.wake) {
            Ok(api) => api,
            Err(error) => {
                state.signed_out();
                tracing::warn!(code = error.code(), "Team videos list not sent");
                cx.notify();
                return;
            }
        };
        let generation = if load == Load::First {
            state.next_generation()
        } else {
            state.generation
        };
        state.load = load;
        state.error = None;
        state.action_error = None;
        if load == Load::First {
            state.waking = false;
            state.waking_timer = Some(cx.spawn_in(window, async move |this, cx| {
                cx.background_executor().timer(WAKING_AFTER).await;
                this.update(cx, |this, cx| {
                    let state = &mut this.team_videos;
                    if state.generation == generation && state.load == Load::First {
                        state.waking = true;
                        cx.notify();
                    }
                })
                .ok();
            }));
        }
        let asked = match load {
            Load::More => state.items_query.clone(),
            _ => state.query.clone(),
        };
        let query = ListQuery {
            q: Some(asked.clone()),
            owner_me: false,
            cursor,
        };
        cx.notify();
        self.spawn_tokio(
            window,
            cx,
            async move { api.list_videos(&query).await },
            move |this, result, _window, _cx| {
                let state = &mut this.team_videos;
                if state.generation != generation {
                    return;
                }
                state.load = Load::Idle;
                state.waking = false;
                state.waking_timer = None;
                match result {
                    Ok(page) => {
                        if load == Load::First {
                            state.items = page.items;
                            let ids: HashSet<&str> =
                                state.items.iter().map(|video| video.id.as_str()).collect();
                            state.details.retain(|id, _| ids.contains(id.as_str()));
                            if state
                                .expanded
                                .as_deref()
                                .is_some_and(|id| !ids.contains(id))
                            {
                                state.expanded = None;
                            }
                        } else {
                            for video in page.items {
                                if state.video(&video.id).is_none() {
                                    state.items.push(video);
                                }
                            }
                        }
                        state.next_cursor = page.next_cursor;
                        state.items_query = asked;
                        state.loaded = true;
                    }
                    Err(TeamApiError::SignedOut) => {
                        tracing::warn!("Team videos list refused the key");
                        state.signed_out();
                    }
                    Err(error) => {
                        tracing::warn!(code = error.code(), "Team videos list failed");
                        if load == Load::First && asked != state.items_query {
                            state.drop_page();
                        }
                        state.error = Some((load, error));
                    }
                }
            },
        );
    }

    fn team_videos_retry(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.team_videos.needs_sign_in() {
            return;
        }
        let load = match self.team_videos.error {
            Some((Load::More, _)) => Load::More,
            _ => Load::First,
        };
        self.team_videos_load(load, window, cx);
    }

    fn team_videos_toggle(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        if self.team_videos.expanded.as_deref() == Some(id) {
            self.team_videos.expanded = None;
            cx.notify();
            return;
        }
        self.team_videos.expanded = Some(id.to_string());
        self.team_videos_load_detail(id, window, cx);
        cx.notify();
    }

    fn team_videos_load_detail(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let state = &mut self.team_videos;
        let Some(has_transcript) = state.video(id).map(|video| video.has_transcript) else {
            return;
        };
        let api = match team_api(state.wake) {
            Ok(api) => api,
            Err(error) => {
                tracing::warn!(code = error.code(), "Team video details not sent");
                state.signed_out();
                return;
            }
        };
        let fresh = !state.details.contains_key(id);
        let detail = state.details.entry(id.to_string()).or_default();
        let need_comments = !detail.comments_loading;
        let need_transcript = fresh || matches!(detail.transcript, Some(Err(_)));
        if need_comments {
            detail.comments_loading = true;
            if matches!(detail.comments, Some(Err(_))) {
                detail.comments = None;
            }
            let (api, video_id, id) = (api.clone(), id.to_string(), id.to_string());
            self.spawn_tokio(
                window,
                cx,
                async move { api.list_comments(&video_id).await },
                move |this, result, _window, _cx| {
                    if let Some(detail) = this.team_videos.details.get_mut(&id) {
                        detail.comments_loading = false;
                    }
                    this.team_videos_detail_loaded(&id, result.map(threads), |detail, result| {
                        detail.comments = Some(result);
                    });
                },
            );
        }
        let Some(detail) = self.team_videos.details.get_mut(id) else {
            return;
        };
        if !need_transcript {
            return;
        }
        if !has_transcript {
            detail.transcript = Some(Ok(None));
            return;
        }
        detail.transcript = None;
        let (video_id, id) = (id.to_string(), id.to_string());
        self.spawn_tokio(
            window,
            cx,
            async move { api.get_video(&video_id).await },
            move |this, result, _window, _cx| {
                this.team_videos_detail_loaded(
                    &id,
                    result.map(|video| video.transcript),
                    |detail, result| detail.transcript = Some(result),
                );
            },
        );
    }

    fn team_videos_detail_loaded<T>(
        &mut self,
        id: &str,
        result: Result<T, TeamApiError>,
        store: impl FnOnce(&mut Detail, Result<T, TeamApiError>),
    ) {
        let state = &mut self.team_videos;
        match &result {
            Err(TeamApiError::SignedOut) => {
                tracing::warn!("Team video details refused the key");
                state.signed_out();
                return;
            }
            Err(TeamApiError::NotFound) => {
                tracing::info!("Team video was deleted elsewhere");
                state.remove(id);
                return;
            }
            Err(error) => tracing::warn!(code = error.code(), "Team video details failed"),
            Ok(_) => {}
        }
        if let Some(detail) = state.details.get_mut(id) {
            store(detail, result);
        }
    }

    fn team_videos_open(&mut self, url: &str, cx: &mut Context<Self>) {
        cx.open_url(url);
    }

    fn team_videos_copy(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(url) = self
            .team_videos
            .video(id)
            .map(|video| video.watch_url.clone())
        else {
            return;
        };
        cx.write_to_clipboard(gpui::ClipboardItem::new_string(url));
        self.team_videos.copied = Some(id.to_string());
        let copied = id.to_string();
        self.team_videos.copied_reset = Some(cx.spawn_in(window, async move |this, cx| {
            cx.background_executor().timer(COPIED_FOR).await;
            this.update(cx, |this, cx| {
                if this.team_videos.copied.as_deref() == Some(copied.as_str()) {
                    this.team_videos.copied = None;
                    cx.notify();
                }
            })
            .ok();
        }));
        cx.notify();
    }

    fn team_videos_delete(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let state = &self.team_videos;
        if state.deleting.contains(id) || !state.video(id).is_some_and(|video| video.is_owner) {
            return;
        }
        let answer = window.prompt(
            gpui::PromptLevel::Warning,
            tr::loom::team_videos::delete_confirm(),
            None,
            &[
                gpui::PromptButton::ok(tr::loom::team_videos::delete()),
                gpui::PromptButton::cancel(tr::common::cancel()),
            ],
            cx,
        );
        let id = id.to_string();
        cx.spawn_in(window, async move |this, cx| {
            if answer.await.ok() != Some(0) {
                return;
            }
            this.update_in(cx, |this, window, cx| {
                this.team_videos_delete_confirmed(&id, window, cx);
            })
            .ok();
        })
        .detach();
    }

    fn team_videos_delete_confirmed(
        &mut self,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let state = &mut self.team_videos;
        if !state.deleting.insert(id.to_string()) {
            return;
        }
        state.action_error = None;
        let api = match team_api(state.wake) {
            Ok(api) => api,
            Err(error) => {
                tracing::warn!(code = error.code(), "Team video delete not sent");
                state.deleting.remove(id);
                state.signed_out();
                cx.notify();
                return;
            }
        };
        let (video_id, id) = (id.to_string(), id.to_string());
        cx.notify();
        self.spawn_tokio(
            window,
            cx,
            async move { api.delete_video(&video_id).await },
            move |this, result, _window, _cx| {
                let state = &mut this.team_videos;
                state.deleting.remove(&id);
                match result {
                    Ok(()) | Err(TeamApiError::NotFound) => {
                        tracing::info!("Team video deleted");
                        state.remove(&id);
                    }
                    Err(TeamApiError::SignedOut) => {
                        tracing::warn!("Team video delete refused the key");
                        state.signed_out();
                    }
                    Err(error) => {
                        tracing::warn!(code = error.code(), "Team video delete failed");
                        state.action_error = Some(error);
                    }
                }
            },
        );
    }

    pub(crate) fn render_team_videos(&self, cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        let theme = self.theme;
        self.team_videos.search_input.update(cx, |input, _| {
            input.set_placeholder(tr::loom::team_videos::search())
        });
        if self.team_videos.needs_sign_in() {
            return vec![
                self.section(
                    tr::loom::team_videos::title(),
                    Some(tr::loom::team_videos::description()),
                    None,
                    vec![self.render_sign_in_required()],
                )
                .into_any_element(),
            ];
        }
        let search = div().flex().flex_row().items_center().w(px(260.)).child(
            ui::TextInput::search(&theme, "team-videos-search", &self.team_videos.search_input)
                .height(px(36.))
                .radius(px(8.))
                .bg(theme.settings_card_bg())
                .border(theme.settings_border())
                .text_color(theme.settings_text())
                .placeholder_color(theme.settings_muted()),
        );
        vec![
            self.section(
                tr::loom::team_videos::title(),
                Some(tr::loom::team_videos::description()),
                Some(search.into_any_element()),
                self.team_videos_body(cx),
            )
            .into_any_element(),
        ]
    }

    fn team_videos_body(&self, cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        let state = &self.team_videos;
        let mut children = Vec::new();
        if state.waking {
            children.push(
                self.team_videos_muted(tr::loom::team_videos::waking().to_string())
                    .into_any_element(),
            );
        } else if state.load == Load::First && !state.loaded {
            children.push(
                self.team_videos_muted(tr::common::loading().to_string())
                    .into_any_element(),
            );
        }
        if let Some((_, error)) = &state.error {
            children.push(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(12.))
                    .child(self.team_videos_red(error_message(error)))
                    .child(self.button(
                        "team-videos-retry",
                        (ui::ButtonVariant::Gray, None),
                        tr::loom::team_videos::retry(),
                        state.load != Load::Idle,
                        cx,
                        |this, window, cx| this.team_videos_retry(window, cx),
                    ))
                    .into_any_element(),
            );
        }
        if let Some(error) = &state.action_error {
            children.push(
                self.team_videos_red(error_message(error))
                    .into_any_element(),
            );
        }
        if state.loaded && state.items.is_empty() {
            if state.error.is_none() {
                children.push(
                    self.card(true)
                        .child(self.team_videos_muted(empty_message(&state.query).to_string()))
                        .into_any_element(),
                );
            }
            return children;
        }
        if state.items.is_empty() {
            return children;
        }
        let last = state.items.len() - 1;
        let mut rows = Vec::with_capacity(state.items.len());
        for (index, video) in state.items.iter().enumerate() {
            rows.push(self.team_video_row(video, index == last, cx));
        }
        let theme = self.theme;
        children.push(
            div()
                .flex()
                .flex_col()
                .rounded(px(10.))
                .border_1()
                .border_color(theme.settings_border())
                .bg(theme.settings_card_bg())
                .overflow_hidden()
                .children(rows)
                .when(state.next_cursor.is_some(), |list| {
                    list.child(
                        div()
                            .flex()
                            .flex_row()
                            .justify_center()
                            .p(px(12.))
                            .border_t_1()
                            .border_color(theme.settings_border())
                            .child(self.button(
                                "team-videos-load-more",
                                (ui::ButtonVariant::Gray, None),
                                tr::loom::team_videos::load_more(),
                                state.load != Load::Idle,
                                cx,
                                |this, window, cx| this.team_videos_load(Load::More, window, cx),
                            )),
                    )
                })
                .into_any_element(),
        );
        children
    }

    fn team_video_row(
        &self,
        video: &Video,
        last: bool,
        cx: &mut Context<Self>,
    ) -> gpui::AnyElement {
        let theme = self.theme;
        let state = &self.team_videos;
        let expanded = state.expanded.as_deref() == Some(video.id.as_str());
        let copied = state.copied.as_deref() == Some(video.id.as_str());
        let id = video.id.clone();
        let url = video.watch_url.clone();
        let mut actions = div()
            .flex()
            .flex_row()
            .items_center()
            .gap(px(4.))
            .flex_shrink_0()
            .child(self.team_videos_icon(
                "team-video-open",
                ("icons/link.svg", None),
                tr::loom::team_videos::open(),
                false,
                cx,
                move |this, _window, cx| this.team_videos_open(&url, cx),
            ))
            .child({
                let id = id.clone();
                self.team_videos_icon(
                    "team-video-copy",
                    (
                        if copied {
                            "icons/check.svg"
                        } else {
                            "icons/copy.svg"
                        },
                        None,
                    ),
                    if copied {
                        tr::loom::team_videos::copied()
                    } else {
                        tr::loom::team_videos::copy_link()
                    },
                    false,
                    cx,
                    move |this, window, cx| this.team_videos_copy(&id, window, cx),
                )
            })
            .child({
                let id = id.clone();
                let count = (video.comment_count > 0).then(|| video.comment_count.to_string());
                self.team_videos_icon(
                    "team-video-comments",
                    ("icons/message-bubble.svg", count),
                    tr::loom::team_videos::comments(),
                    false,
                    cx,
                    move |this, window, cx| this.team_videos_toggle(&id, window, cx),
                )
            });
        if video.is_owner {
            let id = id.clone();
            actions = actions.child(self.team_videos_icon(
                "team-video-delete",
                ("icons/trash.svg", None),
                tr::loom::team_videos::delete(),
                state.deleting.contains(&video.id),
                cx,
                move |this, window, cx| this.team_videos_delete(&id, window, cx),
            ));
        }
        div()
            .id(SharedString::from(format!("team-video-{}", video.id)))
            .flex()
            .flex_col()
            .w_full()
            .p(px(12.))
            .when(!last, |row| {
                row.border_b_1().border_color(theme.settings_border())
            })
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_between()
                    .gap(px(12.))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(4.))
                            .flex_1()
                            .min_w_0()
                            .child(
                                div()
                                    .w_full()
                                    .truncate()
                                    .text_size(px(14.))
                                    .child(video.title.clone()),
                            )
                            .child(self.team_videos_muted(video_subtitle(video))),
                    )
                    .child(actions),
            )
            .when(expanded, |row| row.child(self.team_video_detail(video, cx)))
            .into_any_element()
    }

    fn team_video_detail(&self, video: &Video, cx: &mut Context<Self>) -> gpui::Div {
        let theme = self.theme;
        let detail = self.team_videos.details.get(&video.id);
        let heading = |text: &'static str| div().text_size(px(13.)).child(text);
        let mut panel = div()
            .flex()
            .flex_col()
            .gap(px(8.))
            .mt(px(12.))
            .p(px(12.))
            .rounded(px(8.))
            .bg(theme.settings_fill())
            .child(heading(tr::loom::team_videos::comments()));
        panel = match detail.and_then(|detail| detail.comments.as_ref()) {
            None => panel.child(self.team_videos_muted(tr::common::loading().to_string())),
            Some(Err(error)) => panel.child(self.team_videos_detail_error(&video.id, error, cx)),
            Some(Ok(threads)) if threads.is_empty() => panel
                .child(self.team_videos_muted(tr::loom::team_videos::no_comments().to_string())),
            Some(Ok(threads)) => {
                let mut list = div().flex().flex_col().gap(px(2.));
                for thread in threads {
                    list = list.child(self.team_video_comment(video, &thread.comment, false, cx));
                    for reply in &thread.replies {
                        list = list.child(self.team_video_comment(video, reply, true, cx));
                    }
                }
                panel.child(list)
            }
        };
        panel = panel
            .child(div().h(px(4.)))
            .child(heading(tr::loom::team_videos::transcript()));
        panel = match detail.and_then(|detail| detail.transcript.as_ref()) {
            None => panel.child(self.team_videos_muted(tr::common::loading().to_string())),
            Some(Err(error)) => panel.child(self.team_videos_detail_error(&video.id, error, cx)),
            Some(Ok(text)) => match text.as_deref().and_then(transcript_preview) {
                Some(preview) => panel.child(
                    div()
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(theme.settings_text())
                        .child(preview),
                ),
                None => panel.child(
                    self.team_videos_muted(tr::loom::team_videos::no_transcript().to_string()),
                ),
            },
        };
        let url = video.watch_url.clone();
        panel.child(div().flex().flex_row().child(self.button(
            SharedString::from(format!("team-video-watch-{}", video.id)),
            (ui::ButtonVariant::Gray, Some("icons/link.svg")),
            tr::loom::team_videos::open_watch_page(),
            false,
            cx,
            move |this, _window, cx| this.team_videos_open(&url, cx),
        )))
    }

    fn team_videos_detail_error(
        &self,
        id: &str,
        error: &TeamApiError,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        let id = id.to_string();
        div()
            .flex()
            .flex_row()
            .items_center()
            .gap(px(12.))
            .child(self.team_videos_red(error_message(error)))
            .child(self.button(
                SharedString::from(format!("team-video-retry-{id}")),
                (ui::ButtonVariant::Gray, None),
                tr::loom::team_videos::retry(),
                false,
                cx,
                move |this, window, cx| {
                    this.team_videos_load_detail(&id, window, cx);
                    cx.notify();
                },
            ))
    }

    fn team_video_comment(
        &self,
        video: &Video,
        comment: &Comment,
        reply: bool,
        cx: &mut Context<Self>,
    ) -> gpui::AnyElement {
        let theme = self.theme;
        let url = comment_url(&video.watch_url, comment.time_sec);
        let author = comment
            .author
            .as_ref()
            .map(|author| author.display_name().to_string());
        let mut line = div()
            .id(SharedString::from(format!("team-comment-{}", comment.id)))
            .flex()
            .flex_row()
            .items_start()
            .gap(px(8.))
            .px(px(6.))
            .py(px(4.))
            .rounded(px(6.))
            .when(reply, |line| line.ml(px(24.)))
            .text_size(px(12.))
            .line_height(px(18.))
            .cursor_pointer()
            .hover(|style| style.bg(theme.settings_card_bg()))
            .on_click(cx.listener(move |this, _, _window, cx| this.team_videos_open(&url, cx)));
        if let Some(time) = comment.time_sec {
            line = line.child(
                div()
                    .flex_shrink_0()
                    .text_color(Hsla::from(theme.blue_9))
                    .child(format_timestamp(time, video.duration_sec)),
            );
        }
        if comment.deleted {
            return line
                .child(
                    div()
                        .text_color(theme.settings_muted())
                        .child(tr::loom::team_videos::comment_deleted()),
                )
                .into_any_element();
        }
        if let Some(author) = author {
            line = line.child(div().flex_shrink_0().child(author));
        }
        line.child(
            div()
                .flex_1()
                .min_w_0()
                .text_color(theme.settings_muted())
                .child(comment.body.clone()),
        )
        .into_any_element()
    }

    fn team_videos_muted(&self, text: String) -> gpui::Div {
        div()
            .text_size(px(12.))
            .line_height(px(16.))
            .text_color(self.theme.settings_muted())
            .child(text)
    }

    fn team_videos_red(&self, text: String) -> gpui::Div {
        div()
            .text_size(px(12.))
            .line_height(px(16.))
            .text_color(Hsla::from(self.theme.red_9))
            .child(text)
    }

    fn team_videos_icon(
        &self,
        id: &'static str,
        icon: (&'static str, Option<String>),
        tooltip: &'static str,
        disabled: bool,
        cx: &mut Context<Self>,
        on_click: impl Fn(&mut Self, &mut Window, &mut Context<Self>) + 'static,
    ) -> gpui::AnyElement {
        let theme = self.theme;
        let (path, badge) = icon;
        div()
            .id(id)
            .flex()
            .flex_row()
            .items_center()
            .justify_center()
            .gap(px(4.))
            .h(px(32.))
            .min_w(px(32.))
            .px(px(8.))
            .flex_shrink_0()
            .rounded_full()
            .opacity(if disabled { 0.45 } else { 0.7 })
            .child(
                svg()
                    .path(path)
                    .size(px(16.))
                    .text_color(theme.settings_text()),
            )
            .when_some(badge, |button, badge| {
                button.child(
                    div()
                        .text_size(px(12.))
                        .text_color(theme.settings_text())
                        .child(badge),
                )
            })
            .when(!disabled, |button| {
                button
                    .cursor_pointer()
                    .hover(|style| style.opacity(1.).bg(theme.settings_fill()))
                    .tooltip(move |_window, cx| {
                        ui::Tooltip::new(&theme, tooltip)
                            .style(ui::TooltipStyle::Light)
                            .view(cx)
                    })
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(move |this, _, window, cx| on_click(this, window, cx)))
            })
            .into_any_element()
    }
}

#[cfg(test)]
mod tests;
