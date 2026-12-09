use gpui::{Context, IntoElement as _, Window};

use crate::{i18n::tr, settings_window::SettingsWindow};

pub(crate) struct YouTubePageState;

impl YouTubePageState {
    pub(crate) fn new() -> Self {
        Self
    }

    fn sections(&self, window: &SettingsWindow) -> Vec<gpui::AnyElement> {
        vec![
            window
                .section(tr::loom::nav::youtube(), None, None, Vec::new())
                .into_any_element(),
        ]
    }
}

impl SettingsWindow {
    pub(crate) fn youtube_page_shown(&mut self, _window: &mut Window, _cx: &mut Context<Self>) {}

    pub(crate) fn render_youtube(&self, _cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        self.youtube_page.sections(self)
    }
}
