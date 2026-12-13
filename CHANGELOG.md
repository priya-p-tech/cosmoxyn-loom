# Changelog

All notable changes to Cosmoxyn Loom, newest first. Every pull request that changes behaviour adds a line
under "Unreleased". The release commit runs `node scripts/loom-bump-version.mjs X.Y.Z`, which renames
"Unreleased" to the version and date and starts a fresh "Unreleased" above it (see
`docs/loom/07-release-standard.txt`). Write for the person using the app, not about code.

Each version section has one `Summary:` line, then the headings Highlights (optional), New, Improved,
Fixed and Known issues. `scripts/loom-release-notes.mjs` builds the release page from it.

## Unreleased

### New
### Improved
### Fixed
### Known issues

## [0.1.0] - 2026-12-13

Summary: The first release of Cosmoxyn Loom, for Mac (Apple Silicon and Intel) and Windows. Full release notes: [docs/releases/v0.1.0.md](docs/releases/v0.1.0.md).

### New
- Record with Studio Mode, then trim in the editor.
- Share uploads the video to your own YouTube channel as Unlisted.
- A company-only watch page with the transcript and timestamped comments.
- A web home page with My videos, Team videos and search.
- A Team videos page in the app.
- Sign in with your company Google account.
- Fast, verified caption-model downloads that resume after a dropped connection.

### Known issues
- The app is not notarized (Mac) or code-signed (Windows): the first launch needs Open Anyway or Run anyway.
