# Cosmoxyn Loom — manual tests

Copied by W17 from `docs/loom/specs/GAPS.md` section C (G26), which revised the 04 test plan for the 29 Nov
scope, plus DSK-03/17/19/20 and MAN-01..08 from 06 and WP-M1..M4 from `specs/server.md`.

Run on Mac A (Apple Silicon), Mac B (Intel) and the Windows PC unless noted. Write `Pass` or `Fail` in each
machine column (`—` when a case does not apply to that machine) and anything worth keeping in Note (build
version, date, ticket). "Auto" names the automated test that covers the same logic; a green automated test
does not replace the manual run.

Automated runs that support this list (no human needed):
- `scripts/loom-ci-local.sh --strict --mongo docker` (release gate; see `docs/loom/ci-baseline.md`)
- `node scripts/loom-e2e-desktop.mjs --build --rust` (DSK-01..18; DSK-04 needs `--long`, DSK-05 `--disk`)
- `scripts/loom-ci-local.sh --only real-server` (RS-01..04: the desktop sign-in, `cap upload`, the watch page
  and the TeamApi client against a real local loom-server; only Google and YouTube are faked)

## 1. End-to-end (04 E2E; ✎ rewritten, ✚ new)

| ID | Steps | Expected | Auto | Mac A | Mac B | Windows | Note |
|---|---|---|---|---|---|---|---|
| E2E-01 | Download `.dmg` on clean Mac B; install; open | Blocked once; opens after Open Anyway; named Cosmoxyn Loom | — |  |  |  |  |
| E2E-02 | `-setup.exe` on clean Windows PC | SmartScreen → More info → Run anyway; opens | — |  |  |  |  |
| E2E-03 | First recording on macOS | Prompts name Cosmoxyn Loom; recording works | DT-01 (plist strings) |  |  |  |  |
| E2E-04 | Sign in, company account A | Browser → Google → "You're signed in" → app shows A | DT-05, SI-01, RS-01 |  |  |  |  |
| E2E-05 | Sign in with personal Gmail | Browser shows "Use your company account"; app stays signed out (Cancel or 15-min timeout) | SV-06, SI-04 |  |  |  |  |
| E2E-06 | Settings → YouTube → Connect, channel A | Channel name, picture and Google account shown | DT-07 |  |  |  |  |
| E2E-07 ✎ | Record 10 s with speech; Share | Editor shows progress, then a watch link `https://<server>/v/<16 chars>` with Copy; the clipboard and `recording-meta.json` never contain `youtu.be` | DT-16 |  |  |  |  |
| E2E-08 ✎ | Open that watch link in a private window, signed out | Sign-in page only (no title, no player). Sign in as a company account → the video plays. YouTube Studio shows it Unlisted | WP-01, WP-20, LNK-08 |  |  |  |  |
| E2E-09 | On B's machine, Team videos | E2E-07's video with owner A, title, date, transcript | DT-19, RS-04 |  |  |  |  |
| E2E-10 | Search Team videos for a spoken word | Found | SV-16 |  |  |  |  |
| E2E-11 ✎ | B opens the watch link, pauses at 1:30, comments; A opens the same link | A sees the comment at 1:30 and a marker; clicking either jumps to 1:30; the comment also shows in A's Team videos with `1:30` | WP-24, WP-25, WP-27 |  |  |  |  |
| E2E-12 | Record 5 min; Share | Watch link in under 10 min on office Wi-Fi | — |  |  |  |  |
| E2E-13 | 20 min on a phone-verified channel | Upload succeeds; full length plays on the watch page | — |  |  |  |  |
| E2E-14 | Switch channel; Share | New video lands on the new channel | — |  |  |  |  |
| E2E-15 | Disconnect YouTube; Share | App opens Settings → YouTube; nothing uploads | DT (D5 gate) |  |  |  |  |
| E2E-16 ✎ | Copy link; paste in Slack | Unfurl reads "Cosmoxyn Loom: sign in to watch" (no title, no thumbnail); teammates click through, sign in once, play | WP-01, WP-M3 |  |  |  |  |
| E2E-17 | Owner deletes a record in Team videos | Gone on both machines; the watch link shows "doesn't exist or was deleted"; YouTube video still exists | SV-19, WP-06, RS-04 |  |  |  |  |
| E2E-18 | Install newer build over the old one | Settings, sign-in, YouTube connection and recordings kept; note whether Screen Recording is asked again (S2) | — |  |  |  |  |
| E2E-19 | Real Cap on the same machine | Both run; neither sees the other's settings, recordings or keychain item | DT-01 |  |  |  |  |
| E2E-20 | Sign out | App signed out; old API key rejected (401) | SV-11, DT (revoke) |  |  |  |  |
| E2E-21 ✚ | During E2E-12, open Settings → Recordings | Row shows Uploading with a rising %, then Saving link, then Shared with Copy link and Open (scope DoD) | DT-13/16 |  |  |  |  |
| E2E-22 ✚ | A teammate who never connected YouTube (and has no channel) opens a watch link | Watches and comments | WP-20 |  |  |  |  |
| E2E-23 ✚ | On the watch page: reply to a comment, edit and delete your own, look at someone else's | Reply nested; "(edited)" shown; delete needs confirm; no Edit/Delete on others' | WP-26 |  |  |  |  |
| E2E-24 ✚ | Click a transcript line; in Team videos click a comment | Player seeks to the line; the browser opens the watch page at that moment (`?t=`) | WP-25, DT-19c |  |  |  |  |
| E2E-25 ✚ | Close the browser; reopen the watch link the next day; then Sign out on the page | Still signed in; after Sign out the link shows the sign-in page | WP-15, WP-22 |  |  |  |  |
| E2E-26 ✚ | Delete the YouTube video in Studio, then open its watch link | Page says "This video was removed from YouTube or is private." | WP-28 |  |  |  |  |
| E2E-27 ✚ | Start a 5-min Share, close the editor, record and edit another video | Upload keeps going (Recordings %) and ends Shared | DSK-16, FE-10 |  |  |  |  |
| E2E-28 ✚ | With a model installed, Share an unshared recording from Settings → Recordings | Editor opens, transcribes, uploads; the record has a transcript (G25) | `library_share_with_model…` |  |  |  |  |

## 2. Failure and edge cases (04 FE; ✎ rewritten)

| ID | Situation | Expected | Auto | Mac A | Mac B | Windows | Note |
|---|---|---|---|---|---|---|---|
| FE-01 | Wi-Fi off at 40%, 1 min, on | Waiting for network, then resumes from ~40% | DT-12, DSK-07 |  |  |  |  |
| FE-02 | Quit mid-upload, reopen | Resumes by itself from the saved point (Retry not needed) | DT-13 |  |  |  |  |
| FE-03 | Render asleep, sign in | "Waking the server…", then signed in | DT-05, SI-15 |  |  |  |  |
| FE-04 ✎ | Render stopped after YouTube finishes | Status "Saving link"; no link yet; after the server is back (same session or next launch) the link appears; no second YouTube upload | DT-17, DSK-15 |  |  |  |  |
| FE-05 | Revoke app access at myaccount.google.com, Share | "Reconnect YouTube"; no crash | DT-08 |  |  |  |  |
| FE-06 | YouTube off for the account | "YouTube is turned off for this account" | best effort |  |  |  |  |
| FE-07 | No channel | Message + Create a channel link | `NoChannel` |  |  |  |  |
| FE-08 | > 15 min on unverified channel | Plain message with the verify link | `VideoTooLong` |  |  |  |  |
| FE-09 | Disk nearly full during render | Clear message; nothing uploads | DSK-05 (synthetic project, no Screen Recording needed), `disk_space` |  |  |  |  |
| FE-10 | Two shares at once | Second waits ("Waiting to upload"); no mixed links | `second_share_waits_in_queue` |  |  |  |  |
| FE-11 | Emoji / non-English title | Server and watch page keep it exactly (≤ 200 chars) | DSK-14, API-04 |  |  |  |  |
| FE-12 | No audio | Upload works; no transcript | DSK-06 |  |  |  |  |
| FE-13 | API key revoked while open | "Signed out. Sign in again." | DT-19 |  |  |  |  |
| FE-14 | Clock off by 1 h | Sign-in and uploads work | monotonic token expiry |  |  |  |  |

## 3. Desktop cases that stay manual (06)

| ID | Situation | Expected | Mac A | Mac B | Windows | Note |
|---|---|---|---|---|---|---|
| DSK-03 | Microphone unplugged mid-recording (`node scripts/loom-e2e-desktop.mjs --only DSK-03 --interactive`) | Recording continues without mic audio; a warning is logged | | | | |
| DSK-17 | macOS keychain access denied | Message "Allow Cosmoxyn Loom to use the keychain"; no crash | | | — | |
| DSK-19 | Laptop sleeps mid-upload, wakes 10 minutes later | Upload resumes by itself or on Retry | | | | |
| DSK-20 | Wi-Fi switches to a phone hotspot mid-upload | Upload continues or resumes | | | | |
| MAN-01 | Two displays; record the second one; unplug it mid-recording | Recording stops cleanly or continues on the main display; the file is usable | | | | |
| MAN-02 | Retina display plus a 1080p external display | The exported video is sharp and the right size | | | | |
| MAN-03 | macOS Screen Recording permission turned off in System Settings while the app is open | App shows how to turn it back on | | | — | |
| MAN-04 | macOS Do Not Disturb or Focus on | Recording and upload still work; no stuck notification | | | — | |
| MAN-05 | Windows display scaling at 150% | Picker and recorded area line up | — | — | | |
| MAN-06 | Real Google sign-in with 2-step verification | Works; the app waits up to 15 minutes for the browser | | | | |
| MAN-07 | Real YouTube channel switch to a brand channel | Next upload lands on the brand channel | | | | |
| MAN-08 | Real Cap installed next to Cosmoxyn Loom | Separate windows, settings and recordings | | | | |

## 4. Watch page on the deployed server (server.md WP-M)

| ID | Check | Expected | Chrome | Safari | Note |
|---|---|---|---|---|---|
| WP-M1 | Real watch link on Render, real Unlisted video, Chrome and Safari | The player loads and plays (no error 153, no CSP errors in the console); markers and seek work | | | |
| WP-M2 | Personal Gmail in a private window opens the watch link | Sign-in page only, then "Use your company account" | | | |
| WP-M3 | Slack unfurl of a watch link | Shows "Cosmoxyn Loom: sign in to watch"; no title, no thumbnail | | | |
| WP-M4 | Leave the page open more than 20 min (Render asleep), then post a comment | "Waking the server…", then posted | | | |

## 5. Security checks (04 SEC)

| ID | How | Status | Pass/Fail | Note |
|---|---|---|---|---|
| SEC-01 | Network monitor over a full session; DT-04 and the B3 grep | manual + auto |  |  |
| SEC-02 | `secret-scan` step (repo); `loom-smoke-cli.mjs` scans shipped binaries for test hooks, CrabNebula, Mongo URIs with credentials, PEM private keys and the exact `GOOGLE_WEB_CLIENT_SECRET` (W17) | auto |  |  |
| SEC-03 | Inspect store file and logs; DT-09; log-capture tests (desktop connect/disconnect and share run, `cap upload --log-level trace`) (W17) | manual + auto |  |  |
| SEC-04 | SV-08 | auto |  |  |
| SEC-05 | SV-18 | auto |  |  |
| SEC-06 | SV-09, API-01 | auto |  |  |
| SEC-07 | Atlas user role check | manual |  |  |
| SEC-08 | **Restated (G28, owner to confirm):** "The draft release was created by `scripts/loom-publish-draft.mjs` from the tagged commit on our fork; `SHA256SUMS.txt` matches (LNK-04)." | manual |  |  |
| SEC-09 | LICENSE kept; release notes link the source (cli-ci 4.5) | auto (`--check`) + manual |  |  |
| SEC-10 ✚ | Watch page: XSS, CSRF, cookie flags | WP-09, WP-22, WP-29 |  |  |

## Release acceptance

Local CI green (`scripts/loom-ci-local.sh --strict`: SV, CT, SI, API, WP, DT, DSK-07..16, Cap regression);
E2E-01..28 on all three machines; FE-01..05 pass; SEC-01..10 pass.
