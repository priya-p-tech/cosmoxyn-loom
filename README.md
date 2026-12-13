<p align="center">
  <img src="docs/assets/banner.png" width="860" alt="Cosmoxyn Loom. Record. Share to YouTube. Talk about it in context. Beside it, the watch page with a video, its comment markers and comments.">
</p>

<p align="center">
  <a href="https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest"><img src="https://img.shields.io/github/v/release/priya-p-tech/cosmoxyn-loom?label=version" alt="The newest version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="AGPL-3.0 license"></a>
  <img src="https://img.shields.io/badge/platform-Mac%20(Apple%20Silicon%20%C2%B7%20Intel)%20%C2%B7%20Windows%20(x64)-lightgrey" alt="Mac with Apple Silicon or Intel, and Windows 64-bit">
</p>

<p align="center">
  <a href="https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest"><b>Download</b></a> ·
  <a href="#the-answer">How it works</a> ·
  <a href="#the-doubts">Questions</a> ·
  <a href="docs/FEATURES.md">Every feature</a>
</p>

<p align="center">
  <b>Record your screen. Click Share. Paste a link that only your team can open.<br>Your teammates watch, read the transcript and comment on the exact second.</b>
</p>

<p align="center">
  <img src="docs/assets/hero.gif" width="860" alt="The Cosmoxyn Loom home page in a browser. The Team videos tab opens, and a search for the word offline finds the videos where someone said it. The video Q4 roadmap walkthrough opens on its watch page. A click on a transcript line jumps the player to 2:26. A comment typed at that moment shows as a new marker under the player, and then a reply goes into a teammate's comment thread.">
</p>

<p align="center">
  <a href="https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest"><b>Download for Mac</b></a> · <a href="https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest"><b>Download for Windows</b></a><br>
  <sub>Free · Videos on your own YouTube channel · Company Google accounts only · Built on <a href="https://github.com/CapSoftware/Cap">Cap</a></sub>
</p>

## The problem

We are a small team, and we explain a lot of work with short screen videos: a bug, a design, a plan. Loom does this well, but its team features are on paid plans, for each person. A YouTube link is free, but it has no place for the team to talk about the video. Google Drive now has comments at a moment and transcripts, but you still record somewhere else, export, upload and share by hand, and every video fills your Drive storage. So we took Cap, the open-source screen recorder, and built the rest: a share button that goes to YouTube, and a watch page that only our company can open.

You know these moments:

- You paste a video in Slack, and the first reply is "at which minute?"
- You want to say "look at 2:14", so you type the time in a chat message, far away from the video.
- You need the demo from last month. You remember what was said, but not the title, and you scroll Slack for the link.
- You send a plain YouTube link, and now it works for anyone who gets it.

<p align="center">
  <img src="docs/assets/compare.png" width="100%" alt="Cosmoxyn Loom, Loom, a YouTube Unlisted link and a Google Drive video compared. Cost per person: Cosmoxyn Loom and YouTube are free, Loom has paid plans, Drive is included in Workspace. Videos stay in your company's Google account or YouTube channel: Cosmoxyn Loom, YouTube and Drive, not Loom. Only company accounts can watch and comment: Loom and Drive, partly Cosmoxyn Loom (see the note), not a YouTube link. Comments pinned to a moment in the video: Cosmoxyn Loom, Loom and Drive, not a YouTube link. Screen recorder and editor built in: Cosmoxyn Loom and Loom. Free to run: Cosmoxyn Loom, with nothing to run for YouTube and Drive. Open source: only Cosmoxyn Loom.">
</p>

<sub>The watch page, the transcript and the comments need a company account. The Unlisted YouTube video itself plays for anyone who has its YouTube link. Comparison as of December 2026. Loom is a trademark of its owner. Cosmoxyn Loom is not affiliated with Loom, YouTube or Google.</sub>

Three tools, and the talk about the video still happens somewhere else. You need one place.

## The answer

Cosmoxyn Loom records on your computer, uploads to your own YouTube channel, and gives you a watch link on our server. The video, the transcript and the comments are on one page.

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/assets/step-1.png" width="260" alt="Illustration of the Cosmoxyn Loom recording window in Studio Mode, with Display selected, the built-in camera and microphone turned on and system audio off"><br><b>1. Record</b><br>Pick a screen or a window, your camera and your mic. Trim in the editor.</td>
    <td align="center" width="33%"><img src="docs/assets/step-2.png" width="260" alt="Illustration of the Export window with YouTube selected as the destination, MP4 at 1080p, the Share to YouTube button and an upload at 64 percent"><br><b>2. Share</b><br>One click uploads it to your YouTube channel as Unlisted.</td>
    <td align="center" width="33%"><img src="docs/assets/step-3.png" width="260" alt="Part of the watch page: the Comments tab with Sara Khan's comment at 0:41 and Arjun Mehta's reply under it"><br><b>3. Paste the link</b><br>Your team signs in with Google and comments on the moment.</td>
  </tr>
</table>

## What it does

### Comment on the exact second

On the watch page, start to type and the video pauses. Your comment is pinned to that second, for example 2:26. It shows in the list and as a marker on the bar under the player. Click a marker or a time, and the video jumps there. Reply in a thread. Edit or delete your own comments. `⌘Enter` or `Ctrl+Enter` posts.

**So what:** nobody has to write "at about two minutes in". The comment and the moment are one click apart.

<p align="center">
  <img src="docs/assets/comments.gif" width="860" alt="On the watch page, the video plays and then pauses at 1:12. The comment Can we ship this today? is typed and posted, and a new marker shows on the bar under the player. A reply from Arjun Mehta, Yes, once the last check passes, shows up under it. Then a click on the 0:41 time of an older comment jumps the video to 0:41.">
</p>

### Read along, and click to jump

Each video has a Transcript tab next to the comments. The line that is playing now is marked. Click any line, and the player jumps to it.

The transcript is made on the computer that recorded the video, before the upload. No audio goes to a cloud service for it.

**So what:** you read a 10-minute video in one minute, and you watch only the part you need.

<p align="center">
  <img src="docs/assets/transcript.gif" width="860" alt="The Transcript tab opens next to the player on the watch page. The list of timed lines scrolls down, and a click on the line at 3:06 jumps the player there and marks that line as the one that is playing.">
</p>

### Find any team video by what was said

Open the web home page and pick Team videos. Search looks in the titles and in every transcript. Type a word that someone said, and the videos that contain it show up. The search stays in the address, so a reload keeps it.

**So what:** "the call where we decided it" is a search, not a scroll through Slack.

<p align="center">
  <img src="docs/assets/search.gif" width="860" alt="The Team videos tab on the web home page. The word invoice is typed into the search box. It is in no title, but the list narrows to the videos where someone said it. A click opens the first video, and its Transcript tab shows the line with the word.">
</p>

### One home page for your videos and your team's

Open the address of any watch link without the `/v/…` part. After you sign in, you see your name and picture, **My videos** and **Team videos**. Each card has the thumbnail, the title, the length, when it was shared, the number of comments and, on the team tab, the owner.

**So what:** you do not need the app to find a video. Any browser and your company account are enough.

<p align="center">
  <img src="docs/assets/home.gif" width="860" alt="The web home page asks you to sign in. A click on Sign in with Google and on a company account opens My videos, a grid of cards with a thumbnail, length, date and comment count. At the bottom, Load more adds the next cards.">
</p>

### Each recording shows where its upload is

Open **Settings › Recordings** in the app. Each recording shows its status: Not shared, Rendering, Waiting to upload, Uploading with a percent, Waiting for network, Paused, Upload failed with the reason, Saving link or Shared. A shared row has **Copy link** and **Open**. A failed row has **Retry**.

The upload goes on while you record or edit something else. If the network drops, or you quit the app, it picks up where it stopped. It does not start over.

**So what:** a long upload never blocks your next recording, and a bad Wi-Fi moment never costs you the upload.

<p align="center">
  <img src="docs/assets/install/first-share.png" width="720" alt="Settings, Recordings in the app, with a shared recording and its Copy link button">
</p>

### Only your company gets in

The app, the watch page and the home page take only Google accounts from your company's Workspace domain. A personal Gmail account sees "Use your company account". A forwarded watch link shows outsiders only a sign-in page. The browser stays signed in for 30 days.

**So what:** you can paste the link in any channel. It works for your team and for nobody else.

<p align="center">
  <img src="docs/assets/screenshots/watch.png" width="860" alt="The watch page for Q4 roadmap walkthrough by Arjun Mehta. The player is at 2:26 of 5:04, with three comment markers under it and a box that says Comment at 2:26. On the right, the Comments tab shows five comments with their times, 0:41, 1:00 and 3:06, and replies under them.">
</p>

### Also in the box

- **Team videos in the app.** **Settings › Team videos** lists the team's videos with search, the comments and the start of the transcript. Delete your own video from the list. The YouTube video stays on your channel.
- **Your own YouTube channel.** **Settings › YouTube** connects, switches or disconnects your channel. The sign-in key stays in your computer's keychain.
- **A real editor.** Cap's editor: trim and cut, captions with style presets, zoom, scenes for screen and camera, masks that blur private parts of the screen, shapes and text. Select words in the transcript and press Delete to cut them from the video.
- **Fast, checked model downloads.** The caption models download in up to 8 parts at once, resume after a dropped connection, and each file is checked against a fixed SHA-256 hash before use.
- **Share from the command line.** `cap-cli upload talk.mp4 --name "Demo"` uploads through the same code as the Share button and prints the watch link.
- **Share again.** Upload a new copy of a recording. The old link keeps the old video.
- **Seven languages.** The app's Cosmoxyn Loom screens are in English, German, Spanish, French, Hindi, Japanese and Simplified Chinese.
- **Next to Cap.** It has its own app ID and link scheme, so it installs next to the Cap app and does not touch it.

The full list, with each step and shortcut, is in [docs/FEATURES.md](docs/FEATURES.md).

## The proof

Each number is counted, not estimated.

| What | Number |
| -- | -- |
| Automatic tests that pass | 4,743 |
| Server tests (Vitest) | 569 |
| Browser tests of sign-in, the API, the watch page and the home page (Playwright) | 69 |
| Desktop app tests | 2,254 |
| Cap's own tests that still pass after our changes | 1,184 |
| Command-line and shared YouTube code tests | 413 |
| Release and CI script tests | 254 |
| Product and design decisions written down, each with its reason | 145 |

<sub>Counted on the build Mac. Server tests: <code>npm test</code> in <code>loom-server</code> on 14 Dec 2026. Browser tests: <code>npx playwright test --list</code> on 14 Dec 2026, and all 69 passed in the local CI run of 13 Dec 2026. Desktop app: <code>cap-gpui</code> plus its support crates in the local CI run of 11 Dec 2026. Cap, command-line and script tests: the local CI run of 13 Dec 2026 (<code>scripts/loom-ci-local.sh</code>). Decisions: the rows in <a href="docs/loom/DECISIONS.md">docs/loom/DECISIONS.md</a>.</sub>

What the app does not need:

- No Loom subscription.
- No paid hosting. The server runs on Render's free plan and the MongoDB Atlas free tier.
- No video storage of our own. YouTube holds the videos. Our server keeps only the title, the YouTube video ID, the transcript and the comments.
- No Cap account. The app does not call Cap's servers.

## The doubts

**Who can see my video?**<br>
The watch page plays only for people who sign in with a company Google account. The video itself is Unlisted on your YouTube channel. Unlisted is not private: anyone who has the raw YouTube link can watch it. The app never shows that link, and you share the watch link instead. But a signed-in teammate could still find the YouTube video ID in the page. So keep passwords, keys, customer data and private messages off the screen when you record.

**Does it cost money?**<br>
No. The app is free and open source. The server fits in the free plans of Render and MongoDB Atlas, and YouTube stores the videos for free. The whole team shares a YouTube limit of about 100 uploads a day.

**Why does my computer warn me at the first start?**<br>
We do not pay for an Apple developer account or a Windows code-signing certificate. The Mac app is signed with our own certificate and is not notarized. You allow it one time: **Open Anyway** on a Mac, **More info › Run anyway** on Windows. Each release lists a SHA-256 checksum for each file, so you can check your download.

**What if the server is asleep?**<br>
On the free plan, the server sleeps after 15 minutes with no visitors and takes up to about a minute to wake. The app and the watch page show "Waking the server…" and wait up to 90 seconds. A comment that you are typing is never lost.

**Where are transcripts made?**<br>
On the computer that records, with the Parakeet model (Whisper on Intel Macs, where Parakeet is not available). Download a model once in the editor's **Captions** tab. Without a model, the video is shared with no transcript.

**What is not there yet?**<br>
A Linux build, automatic updates, Instant Mode (record and upload at the same time), sharing of screenshots, and alerts by Slack or email for new comments. Uploads stop when you quit the app and go on when you open it again. Some window titles still say "Cap". The translations are machine-made.

## The download

[**Download the newest release**](https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest). The app needs a Mac with macOS 12.3 or later (Apple Silicon or Intel), or a 64-bit Windows 10 or 11 computer.

On a Mac:

1. Pick the `.dmg` for your Mac: `mac-apple-silicon` or `mac-intel`. Not sure? Apple menu › **About This Mac**. "Chip" means Apple Silicon, "Processor … Intel" means Intel.
2. Open the `.dmg`. Drag **Cosmoxyn Loom** to **Applications**.
3. Open the app. macOS blocks it one time. Go to **System Settings › Privacy & Security** and click **Open Anyway**.
4. Allow **Screen Recording**, **Microphone** and **Camera** when macOS asks.

On Windows:

1. Run the `windows-x64-setup.exe`. SmartScreen shows a warning one time. Click **More info**, then **Run anyway**.
2. Follow the installer. Cosmoxyn Loom opens when it is done.

Then, one time on each computer:

1. Click **Sign in** and pick your company Google account in the browser.
2. If your company account has no YouTube channel yet, open [youtube.com](https://www.youtube.com) with it and create one.
3. Open **Settings › YouTube** and click **Connect YouTube**.

There are no automatic updates yet. To update, install the new version over the old one. Your sign-in, settings and recordings stay. The [install guide](INSTALL.md) has every step with pictures.

The first three things to try:

1. Record 30 seconds and stop. In the editor, click **Export**, pick **YouTube** and click **Share to YouTube**. Open **Settings › Recordings** and click **Copy link** when it says Shared.
2. Open the link, pause on a moment, and leave a comment there.
3. Open the home page, pick **Team videos**, and search for a word that someone said.

## For developers

Cosmoxyn Loom is built on [Cap](https://github.com/CapSoftware/Cap), the open-source Loom alternative by Cap Software. We forked its native desktop app (`apps/desktop-gpui`, Rust and GPUI) and its CLI. Cap's original README is in [docs/CAP-README.md](docs/CAP-README.md).

- **Server:** [loom-server/](loom-server/README.md). Node 22, Fastify and MongoDB, with the watch page and the home page. Deploy it with [render.yaml](render.yaml).
- **Shared YouTube code:** `crates/loom-core`, used by the app and the CLI.
- **Plans, specs and decisions:** [docs/loom/](docs/loom/).
- **Run every check locally:** [scripts/loom-ci-local.sh](scripts/loom-ci-local.sh). Its steps are in [docs/loom/ci-baseline.md](docs/loom/ci-baseline.md).
- **Changes:** [CHANGELOG.md](CHANGELOG.md). Want to help? Read [CONTRIBUTING.md](CONTRIBUTING.md).

The license is [AGPL-3.0](LICENSE), as for Cap. The `cap-camera*` and `scap-*` crates are MIT ([licenses/LICENSE-MIT](licenses/LICENSE-MIT)). Each release links its source code.
