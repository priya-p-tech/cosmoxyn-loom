use crate::youtube::status::ShareStatus;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum ShareAction {
    Share,
    CopyLink(String),
    OpenLink(String),
    Retry,
    Cancel,
    ConnectYouTube,
    SignIn,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StatusTone {
    Neutral,
    Working,
    Problem,
    Done,
}

const RECONNECT_CODES: &[&str] = &[
    "not_connected",
    "youtube_not_connected",
    "reconnect",
    "reconnect_required",
];

pub(super) fn share_actions(
    status: &ShareStatus,
    youtube_connected: bool,
    signed_in: bool,
) -> Vec<ShareAction> {
    if let Some(link) = status.link() {
        return vec![
            ShareAction::CopyLink(link.to_string()),
            ShareAction::OpenLink(link.to_string()),
        ];
    }
    if status.can_cancel() {
        return vec![ShareAction::Cancel];
    }
    let blocking_code = match status {
        ShareStatus::Failed { code, .. } => Some(code.as_str()),
        ShareStatus::SavingLink { pending } => pending.as_deref(),
        _ => None,
    };
    match blocking_code {
        Some(code) if !youtube_connected && RECONNECT_CODES.contains(&code) => {
            return vec![ShareAction::ConnectYouTube];
        }
        Some("signed_out") if !signed_in => return vec![ShareAction::SignIn],
        _ => {}
    }
    if status.can_retry() {
        vec![ShareAction::Retry]
    } else if status.can_share() {
        vec![ShareAction::Share]
    } else {
        Vec::new()
    }
}

pub(super) fn status_tone(status: &ShareStatus) -> StatusTone {
    match status {
        ShareStatus::NotShared => StatusTone::Neutral,
        ShareStatus::Rendering { .. }
        | ShareStatus::Queued
        | ShareStatus::Uploading { .. }
        | ShareStatus::SavingLink { .. } => StatusTone::Working,
        ShareStatus::WaitingForNetwork { .. }
        | ShareStatus::Paused { .. }
        | ShareStatus::Failed { .. } => StatusTone::Problem,
        ShareStatus::Shared { .. } => StatusTone::Done,
    }
}

pub(super) fn format_length(seconds: f64) -> Option<String> {
    if !seconds.is_finite() || seconds <= 0.0 {
        return None;
    }
    let total = seconds.round().max(1.0) as u64;
    let hours = total / 3600;
    let minutes = (total % 3600) / 60;
    let secs = total % 60;
    Some(if hours > 0 {
        format!("{hours}:{minutes:02}:{secs:02}")
    } else {
        format!("{minutes}:{secs:02}")
    })
}

pub(super) fn format_date<Tz: chrono::TimeZone>(millis: f64, zone: &Tz) -> Option<String>
where
    Tz::Offset: std::fmt::Display,
{
    if !millis.is_finite() || millis <= 0.0 {
        return None;
    }
    chrono::DateTime::from_timestamp_millis(millis as i64)
        .map(|date| date.with_timezone(zone).format("%b %-d, %Y").to_string())
}

pub(super) fn recording_subtitle<Tz: chrono::TimeZone>(
    sort_time_millis: f64,
    length_secs: Option<f64>,
    zone: &Tz,
) -> Option<String>
where
    Tz::Offset: std::fmt::Display,
{
    let parts: Vec<String> = [
        format_date(sort_time_millis, zone),
        length_secs.and_then(format_length),
    ]
    .into_iter()
    .flatten()
    .collect();
    (!parts.is_empty()).then(|| parts.join(" · "))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINK: &str = "https://loom.example/v/abc123";

    fn failed(code: &str) -> ShareStatus {
        ShareStatus::Failed {
            code: code.into(),
            message: "reason".into(),
        }
    }

    #[test]
    fn not_shared_offers_share() {
        assert_eq!(
            share_actions(&ShareStatus::NotShared, true, true),
            [ShareAction::Share]
        );
        assert_eq!(
            share_actions(&ShareStatus::NotShared, false, false),
            [ShareAction::Share]
        );
    }

    #[test]
    fn shared_offers_copy_and_open_of_the_watch_link() {
        let shared = ShareStatus::Shared {
            watch_url: LINK.into(),
        };
        assert_eq!(
            share_actions(&shared, false, false),
            [
                ShareAction::CopyLink(LINK.into()),
                ShareAction::OpenLink(LINK.into())
            ]
        );
    }

    #[test]
    fn moving_uploads_offer_cancel() {
        for status in [
            ShareStatus::Queued,
            ShareStatus::Uploading { percent: 40 },
            ShareStatus::WaitingForNetwork { percent: 40 },
        ] {
            assert_eq!(
                share_actions(&status, true, true),
                [ShareAction::Cancel],
                "{status:?}"
            );
        }
    }

    #[test]
    fn rendering_offers_nothing_new() {
        assert!(share_actions(&ShareStatus::Rendering { fraction: None }, true, true).is_empty());
    }

    #[test]
    fn failed_and_paused_offer_retry() {
        for status in [
            ShareStatus::Paused { percent: 10 },
            failed("network"),
            failed("quota_exceeded"),
            failed("render_failed"),
            failed("file_missing"),
            failed("conflict"),
        ] {
            assert_eq!(
                share_actions(&status, true, true),
                [ShareAction::Retry],
                "{status:?}"
            );
        }
    }

    #[test]
    fn a_lost_youtube_connection_offers_connect_until_it_is_back() {
        for code in RECONNECT_CODES {
            assert_eq!(
                share_actions(&failed(code), false, true),
                [ShareAction::ConnectYouTube],
                "{code}"
            );
            assert_eq!(
                share_actions(&failed(code), true, true),
                [ShareAction::Retry],
                "{code}"
            );
        }
    }

    #[test]
    fn a_signed_out_link_save_offers_sign_in() {
        let pending = ShareStatus::SavingLink {
            pending: Some("signed_out".into()),
        };
        assert_eq!(share_actions(&pending, true, false), [ShareAction::SignIn]);
        assert!(share_actions(&pending, true, true).is_empty());
        assert_eq!(
            share_actions(&failed("signed_out"), true, false),
            [ShareAction::SignIn]
        );
        assert_eq!(
            share_actions(&failed("signed_out"), true, true),
            [ShareAction::Retry]
        );
    }

    #[test]
    fn saving_link_waits_for_the_server() {
        for pending in [None, Some("server".to_string())] {
            assert!(share_actions(&ShareStatus::SavingLink { pending }, true, false).is_empty());
        }
    }

    #[test]
    fn tones_follow_the_status() {
        assert_eq!(status_tone(&ShareStatus::NotShared), StatusTone::Neutral);
        assert_eq!(
            status_tone(&ShareStatus::Uploading { percent: 1 }),
            StatusTone::Working
        );
        assert_eq!(
            status_tone(&ShareStatus::SavingLink { pending: None }),
            StatusTone::Working
        );
        assert_eq!(
            status_tone(&ShareStatus::WaitingForNetwork { percent: 1 }),
            StatusTone::Problem
        );
        assert_eq!(status_tone(&failed("network")), StatusTone::Problem);
        assert_eq!(
            status_tone(&ShareStatus::Shared {
                watch_url: LINK.into()
            }),
            StatusTone::Done
        );
    }

    #[test]
    fn length_is_minutes_and_seconds() {
        assert_eq!(format_length(0.4).as_deref(), Some("0:01"));
        assert_eq!(format_length(65.4).as_deref(), Some("1:05"));
        assert_eq!(format_length(599.6).as_deref(), Some("10:00"));
        assert_eq!(format_length(3_725.0).as_deref(), Some("1:02:05"));
        assert_eq!(format_length(0.0), None);
        assert_eq!(format_length(f64::NAN), None);
    }

    #[test]
    fn subtitle_joins_date_and_length() {
        let millis = 1_765_324_800_000.0;
        assert_eq!(
            recording_subtitle(millis, Some(83.0), &chrono::Utc).as_deref(),
            Some("Dec 10, 2025 · 1:23")
        );
        assert_eq!(
            recording_subtitle(millis, None, &chrono::Utc).as_deref(),
            Some("Dec 10, 2025")
        );
        assert_eq!(
            recording_subtitle(0.0, Some(83.0), &chrono::Utc).as_deref(),
            Some("1:23")
        );
        assert_eq!(recording_subtitle(0.0, None, &chrono::Utc), None);
    }
}
