# Cosmoxyn Loom v0.1.0 launch video: storyboard

Workflow: the product-launch-video skill (github.com/EveryInc/product-launch-video, MIT), with the owner's
changes: HTML/CSS/JS scenes rendered frame by frame with Playwright (no Remotion), one 1920x1080 30 fps
landscape cut (78.4 s after the review pass; the first pass was 97 s), captions burned in and a Kokoro
voiceover added afterwards (script in voiceover.md), plus a
13 s GIF teaser for the README.

## Brief

- **Tagline (owner's, README, release notes):** "Record. Share to YouTube. Talk about it in context."
- **Problem (README, "The problem"):** "You paste a video in Slack, and the first reply is 'at which
  minute?'"
- **The one moment only this product delivers:** on the company-only watch page, a teammate clicks a
  transcript line, the video jumps there, they comment on that exact second, a marker shows it on the
  timeline, and a reply arrives in the thread. Everything else sets this up.
- **Proof (README "The proof" and "What the app does not need"):** $0 per person; the server runs on the
  free plans of Render and MongoDB Atlas; AGPL-3.0, built on Cap; 4,743 automated tests pass.
- **CTA:** "Download Cosmoxyn Loom", github.com/priya-p-tech/cosmoxyn-loom/releases/latest

## Claims

Only the owner's honest differentiators: free for everyone (no per-person plan); the videos stay on your own
YouTube channel; recorder, editor and share in one app, with Share to YouTube in one step; a company-only
watch page with a transcript and comments pinned to a moment; a team library searchable by what was said;
open source and free to run. No competitor is named anywhere in the video, and it makes no claim that other
products lack comments at a moment or transcripts.

## Sources of every on-screen string

| Where | Source |
| -- | -- |
| Web pages (home, Team videos, search, watch page, transcript, comments, sign-in) | Real pages of `loom-server`, captured from a seeded local server with the `loom-server/e2e/media` demo data (fake Google, fake YouTube player, made-up people Priya Patel, Arjun Mehta, Sara Khan). Nothing typed over them. |
| Recorder window, target overlay, recording bar | `apps/desktop-gpui/locales/en.toml`: `main.mode.header.studio` "Studio Mode", `main.target.*` "Display" "Window" "Area" "Camera Only", `main.device.pill.*` "On" "Off", `main.device.system_audio_off` "No System Audio", `overlay.start.start_recording` "Start Recording", `overlay.start.studio` "Studio Mode — Record and edit locally". Header row from `main_window.rs` (28 px mark, 14 px weight 500 name, the mode pill with the 9 px mode title). Device and display names ("MacBook Pro Camera", "Built-in Retina Display") are what macOS reports. Icons from `apps/desktop-gpui/assets/icons`. |
| Export screen and share progress | `editor.export.title` "Export", `editor.export.back` "Back to editor", `editor.export.section.destination` "Destination", `editor.export.destination.*` "File" "Clipboard" "YouTube", `editor.export.cta.create_link` "Share to YouTube", `loom.share.phase.transcribing` "Transcribing…", `editor.export.phase.uploading` "Creating shareable link", `loom.share.cancel_upload` "Cancel upload", `loom.share.keeps_running` "The upload keeps going if you close this.", `editor.export.phase.upload_complete` "Upload complete", `editor.export.done.uploaded` "Your video has been uploaded successfully", `editor.export.done.copy_link` "Copy link", `editor.export.done.link_copied` "Link copied", `editor.export.done.open_link` "Open link". Layout and dark palette from `editor_export.rs` and `theme.rs` (`EditorPalette::dark`). |
| Captions, headline, proof, endcard | README.md, the coordinator's review plan, the owner's tagline. |

## Shot list (30 fps, 78.4 s)

| Beat | Time | Visual | Text overlay |
| -- | -- | -- | -- |
| 1. Hook | 0.0–4.0 | The real watch page in its 3-comment state, turned in 3D (rotateY −12°), on screen from frame 0. "You paste a video in chat." and, at 0.8 s, a chat bubble. | "You paste a video in chat." / bubble "“At which minute?”" |
| 1b. Name card | 4.0–8.2 | Logo and name spring in with a cyan/pink flash gone within 0.3 s; three chips; the page turns flatter. Held 3.7 s. | "Cosmoxyn Loom" / "Free" · "Videos on your own YouTube channel" · "Watch page: company Google accounts only" |
| 2. Record | 8.2–14.6 | Recorder window mock (real header row, Display / Window / Area / Camera Only, devices) fully in shot; Display picked; the target overlay with "Start Recording / Studio Mode — Record and edit locally"; the app hides, the camera moves in on the recording bar; stop. | "Record your screen, camera and mic in one go." |
| 3. Share | 14.6–28.4 | Export mock. Tight shot on Destination with the rest dimmed and blurred: YouTube picked. Tight shot on the "Share to YouTube" button while its caption is up: click. A uniform dim-and-blur layer, then the dialog: "Transcribing…", "Creating shareable link" with the ring 0→100 %, "Upload complete" with "Copy link" → "Link copied". | "Export it, and pick YouTube as the destination." / "Then click Share to YouTube. That’s the only step." / "First the transcript is made on your computer." / "It uploads to your own YouTube channel as an unlisted video." / "Copy the watch link, then paste it anywhere." |
| 4. Company-only | 28.4–32.8 | Real signed-out page, the sign-in card centred, one 3 px ring on "Sign in with Google", the click, a 0.3 s dip to the page colour. | "Only your company’s Google accounts can open this link." |
| **5. The moment (22.4 s, the longest)** | 32.8–55.2 | Real watch page. Establishing shot; Transcript tab; the line "Next we want filters by owner and date, and better ranking." clicked, the player jumps to 1:12 / 5:04 (the whole transcript panel and the title in frame); "Comment at 1:12", the comment typed at about 3x speed; Post Comment; (a) the new marker alone, right under the playhead; (b) the chat-vs-video panel over the slide: "In a chat" “At which minute?” first, "On the video" with the real comment 0.8 s later; (c) Comments tab, Arjun Mehta's reply arrives. | "Not a bare YouTube link: a page where your team talks about it." / "Click a line in the transcript. The video jumps there." / "Comment on the exact second. It’s pinned to 1:12." / "A marker shows it on the timeline." / "No more “At which minute?”" / "Replies show up in the same thread." |
| 6. Search | 55.2–64.8 | Real Team videos tab, three columns; "invoice" typed; push in 1.3x on the one result, "Billing process walkthrough" (Sara Khan); its transcript with the line and the word "invoice" highlighted, player controls above the caption. | "Search every team video by what was said." / "“invoice” isn’t in any title. Search found it in what was said." |
| 7. Proof | 64.8–71.2 | Static lines: "$0 per person", "Runs on free server and database plans (Render, MongoDB Atlas)", "Open source (AGPL-3.0), built on Cap", "4,743 automated tests pass"; the logo's top in line with the first row. | "Free to run. Open source." |
| 8. Endcard | 71.2–78.4 | Logo, the tagline, the CTA button (#5B21B6 → #C026D3), the URL, "Needs Google Workspace · one admin sets up the free server (see the README)", "Free · Mac (Apple Silicon or Intel) · Windows (x64)". The logo's two threads run behind, clear of the logo and the button. | "Record. Share to YouTube. Talk about it in context." / "Download Cosmoxyn Loom" |

Captions: one style, always at the bottom (y 922–1022), 96 % opaque, 44 px (29 px at 720p), curly quotes.
Every shot keeps its action above y 880. UI captures are 1440x810 CSS px at 2x, scaled at least 1.33x.

## GIF teaser (12.9 s)

Beat 5, 35.6–48.5 s: the click on a transcript line, the jump to 1:12, the comment typed and posted, the new
marker, and the chat-vs-video panel. The skill's ffmpeg GIF command at 800 px wide and 10 fps, so it stays under
6 MB. Goes to `docs/assets/launch-teaser.gif`.
