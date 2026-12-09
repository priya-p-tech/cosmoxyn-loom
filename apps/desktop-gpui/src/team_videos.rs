use gpui::{
    AppContext as _, Context, Entity, IntoElement as _, ParentElement as _, Styled as _, Window,
    div, px,
};

use crate::{i18n::tr, settings_window::SettingsWindow, ui};

pub(crate) struct TeamVideosState {
    search_input: Entity<ui::TextInputState>,
}

impl TeamVideosState {
    pub(crate) fn new(window: &mut Window, cx: &mut Context<SettingsWindow>) -> Self {
        Self {
            search_input: cx.new(|cx| ui::TextInputState::single_line(window, cx)),
        }
    }
}

impl SettingsWindow {
    pub(crate) fn team_videos_shown(&mut self, _window: &mut Window, _cx: &mut Context<Self>) {}

    pub(crate) fn render_team_videos(&self, cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        let theme = self.theme;
        self.team_videos
            .search_input
            .update(cx, |input, _| input.set_placeholder(tr::common::search()));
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
                tr::loom::nav::team_videos(),
                None,
                None,
                vec![search.into_any_element()],
            )
            .into_any_element(),
        ]
    }
}
