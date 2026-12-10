use std::path::Path;

use cap_project::ProjectConfiguration;

use crate::youtube::record::TranscriptSegment;

pub const MAX_TRANSCRIPT_CHARS: usize = 200_000;

#[derive(Debug, Clone, PartialEq)]
pub struct TranscriptLine {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShareTranscript {
    pub text: String,
    pub lines: Vec<TranscriptLine>,
}

pub fn share_transcript(project: &ProjectConfiguration) -> Option<ShareTranscript> {
    let output_track = project
        .timeline
        .as_ref()
        .map(|timeline| timeline.caption_segments.as_slice())
        .filter(|segments| !segments.is_empty());
    let mut lines: Vec<TranscriptLine> = match output_track {
        Some(segments) => segments
            .iter()
            .filter_map(|segment| line(segment.start, segment.end, &segment.text))
            .collect(),
        None => project
            .captions
            .iter()
            .flat_map(|captions| &captions.segments)
            .filter_map(|segment| {
                line(
                    f64::from(segment.start),
                    f64::from(segment.end),
                    &segment.text,
                )
            })
            .collect(),
    };
    lines.sort_by(|left, right| left.start_sec.total_cmp(&right.start_sec));

    let mut kept = Vec::with_capacity(lines.len());
    let mut used = 0usize;
    for mut line in lines {
        let separator = usize::from(!kept.is_empty());
        let length = line.text.chars().count();
        if used + separator + length > MAX_TRANSCRIPT_CHARS {
            if kept.is_empty() {
                line.text = line.text.chars().take(MAX_TRANSCRIPT_CHARS).collect();
                kept.push(line);
            }
            break;
        }
        used += separator + length;
        kept.push(line);
    }
    if kept.is_empty() {
        return None;
    }
    let text = kept
        .iter()
        .map(|line| line.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    Some(ShareTranscript { text, lines: kept })
}

fn line(start_sec: f64, end_sec: f64, text: &str) -> Option<TranscriptLine> {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(TranscriptLine {
        start_sec,
        end_sec,
        text,
    })
}

pub fn share_transcript_for_project(project_path: &Path) -> Option<ShareTranscript> {
    share_transcript(&ProjectConfiguration::load(project_path).ok()?)
}

pub fn share_segments_for_project(project_path: &Path) -> Option<Vec<TranscriptSegment>> {
    let transcript = share_transcript_for_project(project_path)?;
    Some(
        transcript
            .lines
            .into_iter()
            .map(|line| TranscriptSegment {
                start_sec: line.start_sec,
                end_sec: line.end_sec,
                text: line.text,
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use cap_project::{CaptionSegment, CaptionTrackSegment, CaptionsData, TimelineConfiguration};

    use super::*;

    fn source(id: &str, start: f32, end: f32, text: &str) -> CaptionSegment {
        CaptionSegment {
            id: id.into(),
            start,
            end,
            text: text.into(),
            words: Vec::new(),
        }
    }

    fn track(id: &str, start: f64, end: f64, text: &str) -> CaptionTrackSegment {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "start": start,
            "end": end,
            "text": text,
        }))
        .unwrap()
    }

    fn timeline(caption_segments: Vec<CaptionTrackSegment>) -> TimelineConfiguration {
        let mut timeline: TimelineConfiguration = serde_json::from_value(serde_json::json!({
            "segments": [
                { "recordingSegment": 0, "timescale": 1.0, "start": 0.0, "end": 30.0 }
            ],
            "zoomSegments": []
        }))
        .unwrap();
        timeline.caption_segments = caption_segments;
        timeline
    }

    fn project(
        segments: Vec<CaptionSegment>,
        track: Option<Vec<CaptionTrackSegment>>,
    ) -> ProjectConfiguration {
        ProjectConfiguration {
            captions: Some(CaptionsData {
                segments,
                source_timed: true,
                ..Default::default()
            }),
            timeline: track.map(timeline),
            ..Default::default()
        }
    }

    #[test]
    fn transcript_lines_in_time_order() {
        let transcript = share_transcript(&project(
            vec![
                source("c", 7.5, 9.0, "third\tline"),
                source("a", 0.25, 2.0, "  first  line "),
                source("b", 3.0, 4.5, "second\nline"),
            ],
            None,
        ))
        .unwrap();
        assert_eq!(transcript.text, "first line\nsecond line\nthird line");
        assert_eq!(
            transcript.lines,
            vec![
                TranscriptLine {
                    start_sec: 0.25,
                    end_sec: 2.0,
                    text: "first line".into(),
                },
                TranscriptLine {
                    start_sec: 3.0,
                    end_sec: 4.5,
                    text: "second line".into(),
                },
                TranscriptLine {
                    start_sec: 7.5,
                    end_sec: 9.0,
                    text: "third line".into(),
                },
            ]
        );
        assert!(
            transcript
                .lines
                .windows(2)
                .all(|pair| pair[0].start_sec <= pair[1].start_sec)
        );
    }

    #[test]
    fn prefers_output_time_track() {
        let transcript = share_transcript(&project(
            vec![
                source("a", 10.0, 12.0, "spoken first"),
                source("b", 20.0, 22.0, "spoken later"),
            ],
            Some(vec![
                track("b", 6.0, 8.0, "spoken later"),
                track("a", 1.0, 3.0, "spoken first"),
            ]),
        ))
        .unwrap();
        assert_eq!(transcript.text, "spoken first\nspoken later");
        assert_eq!(transcript.lines[0].start_sec, 1.0);
        assert_eq!(transcript.lines[0].end_sec, 3.0);
        assert_eq!(transcript.lines[1].start_sec, 6.0);
        assert_eq!(transcript.lines[1].end_sec, 8.0);
    }

    #[test]
    fn an_empty_output_track_falls_back_to_the_source_captions() {
        let transcript = share_transcript(&project(
            vec![source("a", 1.5, 2.5, "only source")],
            Some(Vec::new()),
        ))
        .unwrap();
        assert_eq!(transcript.text, "only source");
        assert_eq!(transcript.lines[0].start_sec, 1.5);
    }

    #[test]
    fn no_captions_gives_none() {
        assert_eq!(share_transcript(&ProjectConfiguration::default()), None);
        assert_eq!(share_transcript(&project(Vec::new(), None)), None);
        assert_eq!(
            share_transcript(&project(Vec::new(), Some(Vec::new()))),
            None
        );
        let without_captions = ProjectConfiguration {
            timeline: Some(timeline(vec![track("a", 0.0, 1.0, "track only")])),
            ..Default::default()
        };
        assert_eq!(
            share_transcript(&without_captions).map(|transcript| transcript.text),
            Some("track only".to_string())
        );
    }

    #[test]
    fn blank_segments_give_none() {
        assert_eq!(
            share_transcript(&project(
                vec![source("a", 0.0, 1.0, "   "), source("b", 1.0, 2.0, "\n\t")],
                None,
            )),
            None
        );
        assert_eq!(
            share_transcript(&project(
                vec![source("a", 0.0, 1.0, "source text")],
                Some(vec![track("a", 0.0, 1.0, " ")]),
            )),
            None
        );
        let transcript = share_transcript(&project(
            vec![source("a", 0.0, 1.0, " "), source("b", 1.0, 2.0, "kept")],
            None,
        ))
        .unwrap();
        assert_eq!(transcript.text, "kept");
        assert_eq!(transcript.lines.len(), 1);
    }

    #[test]
    fn truncates_at_200k_chars() {
        let line = "\u{939}".repeat(999);
        let segments: Vec<CaptionSegment> = (0..250)
            .map(|index| source(&index.to_string(), index as f32, index as f32 + 0.5, &line))
            .collect();
        let transcript = share_transcript(&project(segments, None)).unwrap();
        assert_eq!(transcript.lines.len(), 200);
        assert_eq!(transcript.text.chars().count(), 200 * 999 + 199);
        assert!(transcript.text.chars().count() <= MAX_TRANSCRIPT_CHARS);
        assert_eq!(
            transcript.text,
            transcript
                .lines
                .iter()
                .map(|line| line.text.as_str())
                .collect::<Vec<_>>()
                .join("\n")
        );
        assert_eq!(transcript.lines.last().unwrap().start_sec, 199.0);
    }

    #[test]
    fn a_single_line_longer_than_the_limit_is_cut_on_a_char_boundary() {
        let long = "\u{1F600}".repeat(MAX_TRANSCRIPT_CHARS + 10);
        let transcript = share_transcript(&project(
            vec![source("a", 0.0, 1.0, &long), source("b", 2.0, 3.0, "next")],
            None,
        ))
        .unwrap();
        assert_eq!(transcript.lines.len(), 1);
        assert_eq!(transcript.text.chars().count(), MAX_TRANSCRIPT_CHARS);
        assert_eq!(transcript.text, transcript.lines[0].text);
    }

    #[test]
    fn reads_the_saved_project() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(share_transcript_for_project(dir.path()), None);
        project(
            vec![source("a", 0.5, 1.5, "saved line")],
            Some(vec![track("a", 0.25, 1.25, "saved line")]),
        )
        .write(dir.path())
        .unwrap();
        let transcript = share_transcript_for_project(dir.path()).unwrap();
        assert_eq!(transcript.text, "saved line");
        assert_eq!(transcript.lines[0].start_sec, 0.25);
    }

    #[test]
    fn equal_start_times_keep_their_saved_order() {
        let transcript = share_transcript(&project(
            vec![
                source("b", 2.0, 3.0, "later"),
                source("x", 1.0, 1.5, "first said"),
                source("y", 1.0, 2.0, "then this"),
            ],
            None,
        ))
        .unwrap();
        assert_eq!(transcript.text, "first said\nthen this\nlater");
    }

    #[test]
    fn a_line_that_lands_exactly_on_the_limit_is_kept() {
        let half = MAX_TRANSCRIPT_CHARS / 2;
        let transcript = share_transcript(&project(
            vec![
                source("a", 0.0, 1.0, &"a".repeat(half)),
                source("b", 1.0, 2.0, &"b".repeat(half - 1)),
                source("c", 2.0, 3.0, "c"),
            ],
            None,
        ))
        .unwrap();
        assert_eq!(transcript.lines.len(), 2);
        assert_eq!(transcript.text.chars().count(), MAX_TRANSCRIPT_CHARS);
    }

    #[test]
    fn once_a_line_overflows_every_later_line_is_dropped() {
        let transcript = share_transcript(&project(
            vec![
                source("a", 0.0, 1.0, &"a".repeat(MAX_TRANSCRIPT_CHARS - 10)),
                source("b", 1.0, 2.0, &"b".repeat(20)),
                source("c", 2.0, 3.0, "c"),
            ],
            None,
        ))
        .unwrap();
        assert_eq!(transcript.lines.len(), 1);
        assert!(!transcript.text.contains('c'));
    }

    #[test]
    fn unicode_spaces_collapse_and_times_are_kept_exactly() {
        let transcript = share_transcript(&project(
            Vec::new(),
            Some(vec![track(
                "a",
                1.234_567,
                2.5,
                "\u{00A0}नमस्ते\u{2003}\u{3000}दुनिया\r\n",
            )]),
        ))
        .unwrap();
        assert_eq!(transcript.text, "नमस्ते दुनिया");
        assert_eq!(transcript.lines[0].start_sec, 1.234_567);
        assert_eq!(transcript.lines[0].end_sec, 2.5);
    }

    #[test]
    fn an_unreadable_project_gives_none() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("project-config.json"), "{not json").unwrap();
        assert_eq!(share_transcript_for_project(dir.path()), None);
        assert_eq!(
            share_transcript_for_project(&dir.path().join("missing")),
            None
        );
    }

    #[test]
    fn share_segments_carry_the_saved_lines_for_the_upload() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(share_segments_for_project(dir.path()), None);
        project(
            vec![
                source("a", 0.5, 1.5, "first"),
                source("b", 2.0, 3.0, "second"),
            ],
            None,
        )
        .write(dir.path())
        .unwrap();
        assert_eq!(
            share_segments_for_project(dir.path()).unwrap(),
            vec![
                TranscriptSegment {
                    start_sec: 0.5,
                    end_sec: 1.5,
                    text: "first".into(),
                },
                TranscriptSegment {
                    start_sec: 2.0,
                    end_sec: 3.0,
                    text: "second".into(),
                },
            ]
        );
    }

    #[test]
    fn dsk06_fixture_projects_give_the_expected_transcripts() {
        let root =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/fixtures/loom-transcripts");
        let english = share_segments_for_project(&root.join("english.cap")).unwrap();
        assert_eq!(english.len(), 2);
        assert_eq!(english[0].text, "Hello team, this is the weekly demo.");
        assert_eq!(english[1].start_sec, 1.0);
        let hindi = share_segments_for_project(&root.join("hindi.cap")).unwrap();
        assert_eq!(hindi.len(), 2);
        assert!(hindi[0].text.starts_with("नमस्ते"));
        assert_eq!(share_segments_for_project(&root.join("silence.cap")), None);
        assert_eq!(share_segments_for_project(&root.join("none.cap")), None);
        for case in ["english", "hindi", "silence", "none"] {
            let meta =
                cap_project::RecordingMeta::load_for_project(&root.join(format!("{case}.cap")))
                    .unwrap();
            assert_eq!(meta.pretty_name, format!("DSK-06 {case}"));
            assert!(meta.output_path().ends_with("output/result.mp4"));
        }
    }
}
