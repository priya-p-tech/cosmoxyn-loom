# Changelog

All notable changes to Cosmoxyn Loom, newest first. Every pull request that changes behaviour adds a line
under "Unreleased". The release commit runs `node scripts/loom-bump-version.mjs X.Y.Z`, which renames
"Unreleased" to the version and date and starts a fresh "Unreleased" above it (see
`docs/loom/07-release-standard.txt`). Write for the person using the app, not about code.

Each version section has one `Summary:` line, then the headings Highlights (optional), New, Improved,
Fixed and Known issues. `scripts/loom-release-notes.mjs` builds the release page from it.

## Unreleased

Summary: First internal build of Cosmoxyn Loom for testing on Apple Silicon, Intel and Windows.

### Highlights
- **Share to YouTube.** Record, click Share, and get a company-only watch link to paste in Slack.

### New
- Sign in with your cosmoxyn.com Google account.
- Connect your YouTube channel in Settings → YouTube.
- Watch page with the transcript and comments pinned to moments in the video.
- Settings → Recordings shows every recording and its upload status.
- Settings → Team videos lists your teammates' videos.

### Improved
- Installs next to the real Cap app without touching it.

### Fixed

### Known issues
- macOS asks you to click "Open Anyway" the first time, because the app is not notarized by Apple.
- Windows SmartScreen warns once, because the installer is not code-signed. Click More info, then Run anyway.
