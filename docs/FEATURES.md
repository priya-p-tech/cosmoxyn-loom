# Every feature

This is the full list of what Cosmoxyn Loom 0.1.0 does, by area. The short tour is in the [README](../README.md). The setup steps are in the [install guide](../INSTALL.md).

On Windows, where this page says `⌘`, press `Ctrl`.

- [Recording](#recording)
- [Editor and captions](#editor-and-captions)
- [Sharing to YouTube](#sharing-to-youtube)
- [Watch page](#watch-page)
- [Web home page](#web-home-page)
- [Desktop pages](#desktop-pages)
- [Command line](#command-line)
- [Sign-in and privacy](#sign-in-and-privacy)
- [Server and running it](#server-and-running-it)
- [Downloads and updates](#downloads-and-updates)

## Recording

- **Studio Mode.** Record a **Display**, a **Window**, an **Area** or **Camera Only**, with your camera and your microphone. System audio is a switch.
- **Pause, resume and restart** a recording while it runs.
- **Markers.** Mark a moment while you record a Studio recording. The default shortcut is `⌃⌘M` on a Mac and `Alt+Shift+M` on Windows.
- **Your own shortcuts.** In **Settings › Shortcuts**, set keys that work from any app: start a Studio recording, record a display, a window or an area, stop, pause or resume, restart, open the recording picker, add a marker, and take a screenshot of a display, a window or an area. Include `⌘`, `⌃` or `⌥` on a Mac, or `Ctrl`, `Alt` or `Win` on Windows, so a shortcut does not get in the way of typing. Press `Esc` to cancel a new shortcut, and `Delete` to remove one.
- **What happens after.** **Settings › Shortcuts** also sets what happens after a Studio recording, after a screenshot, when you cancel and when you close the editor.
- **Screenshots** stay on your computer. Copy and Save work. Sharing a screenshot is not in this version.
- **Instant Mode is hidden** in this version. The Instant shortcut starts a Studio recording.

## Editor and captions

The editor is Cap's editor. The recording opens in it when you stop.

- **Trim and cut** on the timeline, with Undo.
- **Tracks** you can add: Captions, Zoom (smooth zoom-ins), Scene (switch layouts between screen and camera), Mask (blur or black out private parts of the screen), Shape (arrows, boxes, circles and highlights), Text, Image, Keyboard (show key presses), Audio (background music or your own), Style (background, camera and cursor over time) and 3D.
- **Background, border, corners and cursor** settings, with an animated gradient background.
- **Edit by text.** The transcript panel shows each word. Click a word to jump to it. Select words and press `Delete` to cut them from the video. **Clean up** removes filler words and shortens pauses. **Find** searches the transcript, and **Delete all** cuts every match.
- **Captions.** In the **Captions** tab, download a model one time, then click **Generate Captions**. Pick a style preset (Classic, Highlight, Karaoke, Minimal or Pop), a font, colours, position and an animation. The language can be set, or left on **Auto Detect**.
- **Caption models.** Parakeet runs on the computer. On Intel Macs, Parakeet is not available, and Whisper models are used instead. Sizes: Small, Medium, Recommended and High Accuracy.
- **Remembered terms.** In **Settings › Transcription**, add names, spellings and domains that captions should keep. "Cosmoxyn" and "Cosmoxyn Loom" are there from the start.
- **Fast, checked model downloads.**
  - Each file downloads in up to 8 parts at once.
  - A dropped connection, a failed try or a restart of the app downloads only the missing parts.
  - Each file is checked against a fixed size and SHA-256 hash before it is used. A file that does not match is thrown away.
  - If one source fails, the download moves to the next one.

## Sharing to YouTube

- **From the editor:** click **Export**, pick **YouTube** as the destination, and click **Share to YouTube**.
- **From Settings › Recordings:** click **Share** on a row. The app renders the video in the background.
- **Transcript first.** If a caption model is downloaded and the recording has no captions yet, Share first makes the transcript ("Transcribing…"). With no model, the video is shared with no transcript.
- **Your own channel, Unlisted.** The app uploads straight from your computer to your YouTube channel, as Unlisted, with embedding allowed. No video file goes to our server.
- **Resumable upload.** The upload goes in parts. If the network drops, the status says "Waiting for network", and the upload goes on from the same place when the network is back. If you quit the app, it goes on from the same place when you open the app again.
- **One at a time.** Shares wait in a queue and upload one after the other. You can record and edit while they run. Closing the editor does not stop the upload.
- **The watch link.** When YouTube has the video, the app saves the title, the YouTube video ID, the length and the transcript on our server ("Saving link"). The server answers with the watch link, `https://<server>/v/<id>`. The `<id>` is our own random ID, not the YouTube ID.
- **Copy link** shows in the editor header and on **Settings › Recordings** after the server has the link.
- **Share again** uploads a new copy after you confirm. The old link keeps the old video.
- **Clear messages** when YouTube says no: the daily upload limit is reached, the channel's upload limit is reached, a video over 15 minutes needs a verified channel, YouTube is turned off for the account, or YouTube access was removed and you need to reconnect.
- **Limits.** The whole team shares about 100 uploads a day. Videos over 15 minutes need a channel that is verified at [youtube.com/verify](https://www.youtube.com/verify).

## Watch page

The watch page is at `https://<server>/v/<id>`.

- **Company sign-in only.** Without a session, the page shows only "Sign in to watch". It is the same page for a real video, an unknown ID and a deleted video, so it tells an outsider nothing.
- **The video.** The title, the owner, the date and the YouTube player.
- **Player errors in plain words.** For example, when the video was removed or made private, or when the owner turned off embedding.
- **Comments pinned to a moment.**
  - Click into the comment box, and the video pauses. The box shows the time, for example **Comment at 2:26**.
  - `⌘Enter` (Mac) or `Ctrl+Enter` posts. A comment can have up to 2,000 characters.
  - Each comment with a time shows as a marker on the bar under the player. Comments in the same second share one marker.
  - Click a marker or a comment's time, and the video jumps there.
  - **Reply** to start a thread.
  - **Edit** and **Delete** your own comments. Delete asks once more on the page. An edited comment shows "(edited)".
  - New comments from teammates show up every 30 seconds while the page is open.
  - A posted comment is sent once, even when the connection drops and the page sends it again.
- **Transcript.** The **Transcript** tab lists each line with its time. Click a line to jump there. The line that is playing is marked.
- **Links to a moment.** `/v/<id>?t=<seconds>` opens the video at that second.
- **Times** show as `m:ss`, or `h:mm:ss` for videos over an hour.
- **A sleeping server.** If the server does not answer in 5 seconds, a banner says "Waking the server…" and the page tries again for up to 90 seconds. Text that you are typing stays.
- **An expired sign-in** shows "Your sign-in expired." with a link to sign in again. Your draft stays.
- **Sign out** is in the top bar.
- **Light and dark** follow your system, and motion is reduced when your system asks for it.

## Web home page

The home page is the server address without `/v/…`.

- **Your profile.** Your Google picture (or your initials), your name, your email and **Sign Out**.
- **My videos** (the default tab) lists the videos that you shared.
- **Team videos** lists everyone's videos, newest first.
- **Cards** show the YouTube thumbnail, the title, the length, when it was shared, the number of comments and, on Team videos, the owner. Click a card to open its watch page.
- **Search** on Team videos looks in titles and transcripts, in any case. It starts as you type. The tab and the search stay in the address, so a reload or a shared address keeps them.
- **Load more** adds the next page of 24 videos.
- **Keyboard.** `←` and `→`, `Home` and `End` switch the tabs. `Tab` reaches each card, and `Enter` opens it.
- **No videos yet?** My videos links to the app download.

## Desktop pages

### Settings › Recordings

- Every recording on this computer, newest first, with the title, the date and the length.
- **Statuses:** Not shared, Rendering, Waiting to upload, Uploading with a live percent, Waiting for network, Paused, Upload failed (hold the pointer on it to see the reason), Saving link and Shared.
- **Actions by status:**
  - Shared: **Copy link** and **Open** (the watch page in your browser).
  - Not shared: **Share**. It renders in the background, or hands the recording to the open editor.
  - Failed or Paused: **Retry**.
  - Waiting to upload, Uploading or Waiting for network: **Cancel upload**.
  - YouTube not connected: **Connect YouTube**. Signed out: **Sign in to finish sharing**.
  - Every row: Edit, Open bundle and Delete.
- Tabs: **All** and **Studio**.

### Settings › YouTube

- **Connect YouTube** opens Google in your browser. Pick your company account and allow upload access. The page waits ("Finish in your browser…"), and **Cancel** stops it.
- When connected, it shows the channel picture, the channel name, the Google account, and the date you connected.
- **Open YouTube Studio**, **Switch channel** and **Disconnect** (with a confirm).
- If the account has no channel, **Create a channel** opens YouTube. If access was removed, **Reconnect YouTube** shows.
- The page checks the channel when you open it, so a new name or picture shows.
- The sign-in key for YouTube stays in the keychain of your computer. The page has no API key field.

### Settings › Team videos

- The team's videos, newest first, with the owner, the date and the length.
- **Search titles and transcripts.** It starts 300 ms after you stop typing. `Esc` clears it.
- **Open** (the watch page), **Copy link** ("Copied") and **Comments**.
- **Comments** opens the comments in time order, with replies under them. Click a comment to open the watch page at its time. Below them is the start of the transcript (1,000 characters) and **Open watch page**.
- **Delete** shows on your own videos only. It removes the video from Team videos. The YouTube video stays on your channel.
- **Load more** for the next page. "Waking the server…" shows if the server is slow to answer.

### The Help menu

- **Help › Give Feedback…** opens this repository's issues. **Help › Changelog** opens the releases page. **Help › Documentation** opens this README.

## Command line

The app ships Cap's command-line tool as `cap-cli`. On a Mac it is at `/Applications/Cosmoxyn Loom.app/Contents/MacOS/cap-cli`. On Windows, `cap-cli.exe` is next to the app's program file. It is not put on your `PATH`, so it does not clash with a real Cap install.

- **Share a file or a project:** `cap-cli upload <file.mp4 | project.cap> [--name "Title"] [--export] [--progress]`.
  - It uses the same YouTube and server code as the Share button.
  - It prints only the watch link. It never prints a YouTube address.
  - `--export` renders a `.cap` project that has no exported video yet.
  - `--progress` reports the upload as it runs. Add `--json` for machine-readable output: with `--progress`, it prints one JSON line per event.
  - Run the same command again after a stop, and it goes on from where it stopped.
  - It checks your sign-in before it uses any YouTube upload quota.
- **Sign-in:** it uses the app's sign-in on the same computer, or `LOOM_SERVER_URL` and `LOOM_API_KEY`.
- **Export:** `cap-cli export` checks for free disk space first, and removes a half-written file if the disk fills.
- **Update:** `cap-cli update` opens the releases page. It downloads nothing.

## Sign-in and privacy

- **Sign in with Google**, limited to your company's Google Workspace domain. The server checks the domain and that the email is verified. Other accounts see "Use your company account".
- **Desktop sign-in** opens your browser, and that browser is signed in to the watch page too. Each sign-in attempt carries its own random check, so a link from someone else cannot sign your app in.
- **Web sign-in** lasts 30 days in that browser. It must finish in the same browser that started it.
- **Sign out** from **Settings** in the app, or from the top bar on the web.
- **What our server keeps:** your name, email and picture, and for each video its title, YouTube video ID, length, transcript and comments. No video or audio file.
- **What stays on your computer:** your recordings, and the YouTube sign-in key, in the system keychain.
- **What the app hides:** the raw YouTube link. Share the watch link. A signed-in teammate could still find the YouTube video ID in the page, so keep secrets off the screen.
- **Logs** never contain tokens, keys, cookies, transcripts or comment text.
- **Limits:** each person, key or address gets 120 requests a minute.
- **Admin tasks:** sign a person out everywhere, block a person, or restore a deleted video. See [loom-server/README.md](../loom-server/README.md#admin-tasks-atlas--browse-collections-or-mongosh).

## Server and running it

- **One small server:** Node 22, Fastify and MongoDB, in [loom-server/](../loom-server/README.md).
- **Free to run:** Render's free web service and the MongoDB Atlas free tier. [render.yaml](../render.yaml) sets up the service as a Render Blueprint.
- **Settings it needs:** the MongoDB address, the Google web sign-in client, the Workspace domain and a signing secret (Render makes it for you).
- **Health check:** `/healthz` answers `{"ok":true}`.
- **Sleep:** on the free plan, the server sleeps after 15 minutes with no visitors and takes up to about a minute to wake. The app and the watch page wait up to 90 seconds.
- **The server keeps no files.** If MongoDB is down at the start, the server still runs and tries again every 10 seconds.

## Downloads and updates

- **Installers** on the [releases page](https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest): a `.dmg` for Macs with Apple Silicon, a `.dmg` for Intel Macs, and a `-setup.exe` for Windows 10 and 11 (64-bit).
- **Checksums:** each release has `SHA256SUMS.txt`. Check a file with `shasum -a 256 <file>` on a Mac or `certutil -hashfile <file> SHA256` on Windows.
- **Needs:** macOS 12.3 or later, or Windows 10 or 11 (64-bit).
- **First start:** the Mac app is signed with our own certificate and is not notarized, so macOS asks you to click **Open Anyway** one time. The Windows installer is not code-signed, so SmartScreen asks you to click **More info › Run anyway** one time.
- **Updates:** no automatic updates in this version. Download the new installer and install it over the old one. Your sign-in, settings, YouTube connection and recordings stay. After an update, macOS may ask for Screen Recording again.
- **Next to Cap:** the app ID `com.cosmoxyn.loom` and the link scheme `cosmoxyn-loom://` are its own, so it installs next to the Cap app.
- **Languages:** the app's Cosmoxyn Loom screens are in English, German, Spanish, French, Hindi, Japanese and Simplified Chinese. The translations are machine-made.
- **Not yet:** a Linux build, automatic updates, Instant Mode and screenshot sharing.
