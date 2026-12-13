# Changelog

All notable changes to Cosmoxyn Loom, newest first. Every pull request that changes behaviour adds a line
under "Unreleased". The release commit runs `node scripts/loom-bump-version.mjs X.Y.Z`, which renames
"Unreleased" to the version and date and starts a fresh "Unreleased" above it (see
`docs/loom/07-release-standard.txt`). Write for the person using the app, not about code.

Each version section has one `Summary:` line, then the headings Highlights (optional), New, Improved,
Fixed and Known issues. `scripts/loom-release-notes.mjs` builds the release page from it.

## Unreleased

Summary: The first release of Cosmoxyn Loom: record your screen, share it to your own YouTube channel, and paste a company-only watch link, on Mac (Apple Silicon and Intel) and Windows.

### Highlights
- **Record, click Share, paste the link.** Your video goes to your own YouTube channel as Unlisted, and
  you get a watch link that only people with a cosmoxyn.com Google account can open.
- **A watch page for the team.** The video, its transcript and comments pinned to moments in the video.
- **Find any team video.** The web home page and the app's Team videos page list everyone's videos, with
  search.

### New
- **Record with Studio Mode.** Record a screen or a window with your camera and microphone, then trim in
  the editor before you share.
- **Sign in with your company Google account.** Only cosmoxyn.com accounts can sign in. The first
  sign-in of the day shows "Waking the server…" while our server starts.
- **Connect YouTube.** Settings → YouTube connects your own channel; you can switch or disconnect it
  at any time.
- **Share to YouTube as Unlisted.** Share uploads the video to your channel and keeps going if the
  connection drops. Settings → Recordings shows the progress and lets you Copy link, Open link, Retry
  or Cancel.
- **Company-only watch page.** Teammates open your watch link and sign in with their company account
  to watch. Click a transcript line to jump to that moment, and leave comments pinned to a time, with
  replies. You can edit or delete your own comments.
- **Web home page.** Open the address of any watch link without the /v/ part, sign in, and see My
  videos and Team videos, with search across the team's videos.
- **Team videos in the app.** Settings → Team videos lists your teammates' videos with search, the
  transcript and the comments. You can delete your own videos from the list.
- **Fast, verified caption downloads.** The speech-to-text models download in parallel parts, pick up
  where they left off after a dropped connection, and every file is checked before it is used.
- **Seven languages.** The app's Cosmoxyn Loom screens are in English, German, Spanish, French, Hindi,
  Japanese and Simplified Chinese.

### Improved
- Installs next to the Cap app without touching it.
- The Cosmoxyn Loom name and logo throughout the app, the installer and the watch page.

### Fixed

### Known issues
- macOS asks you to click "Open Anyway" the first time, because the app is not notarized by Apple. See
  Install or update below.
- Windows SmartScreen warns once, because the installer is not code-signed. Click More info, then Run
  anyway.
- After an update, macOS may ask for Screen Recording permission again. Turn it on in System Settings
  › Privacy & Security › Screen Recording.
- The whole team shares a YouTube limit of about 100 uploads a day. If you hit it, share again tomorrow;
  the recording stays on your computer.
- Some window titles still say "Cap", and the browser-frame style in the editor shows "Cap.so" in its
  address bar until you change it.
- Translations other than English are machine-made and may read awkwardly.
