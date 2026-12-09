<p align="center">
	<img src="docs/assets/banner.png" width="860" alt="Cosmoxyn Loom: Record your screen. Share a link. Done.">
</p>

<p align="center">
	<a href="https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest"><img src="https://img.shields.io/github/v/release/priya-p-tech/cosmoxyn-loom?label=version" alt="Latest version"></a>
	<a href="LICENSE"><img src="https://img.shields.io/badge/licence-AGPL--3.0-blue" alt="Licence: AGPL-3.0"></a>
	<img src="https://img.shields.io/badge/platforms-Mac%20(Apple%20Silicon%20%C2%B7%20Intel)%20%C2%B7%20Windows%20(x64)-lightgrey" alt="Platforms: Mac (Apple Silicon · Intel) · Windows (x64)">
</p>

<p align="center">
	<a href="https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest">Download</a>
	·
	<a href="#how-it-works">How it works</a>
	·
	<a href="INSTALL.md">Install guide</a>
	·
	<a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
	<img src="docs/assets/hero.gif" width="720" alt="Record, stop, click Share, copy the watch link and paste it in Slack">
</p>

<p align="center">
	<a href="https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest"><img src="https://img.shields.io/badge/Download_for_Mac-Apple_Silicon_%C2%B7_Intel-black?style=for-the-badge&logo=apple" alt="Download for Mac"></a>
	<a href="https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest"><img src="https://img.shields.io/badge/Download_for_Windows-10_%C2%B7_11_(x64)-0078D6?style=for-the-badge" alt="Download for Windows"></a>
</p>

<p align="center">
	Free · Videos on your own YouTube channel · cosmoxyn.com accounts only
</p>

Cosmoxyn Loom is the Cosmoxyn team's screen recorder. Record your screen, click Share, and paste a
company-only watch link in Slack. Teammates open the link, sign in with their cosmoxyn.com Google account,
watch, and leave comments pinned to moments in the video.

## How it works

1. **Record.** Pick a screen or window, camera and microphone, then record. Stop when you are done; trim
   in the editor if you need to.

   <img src="docs/assets/how-it-works/1-record.png" width="480" alt="Choosing a screen and starting a recording">

2. **Share.** Click Share. The app uploads the video to your YouTube channel as Unlisted. Settings →
   Recordings shows the progress, and you can keep working while it uploads.

   <img src="docs/assets/how-it-works/2-share.png" width="480" alt="The Share button and the upload progress">

3. **Paste the watch link.** Click Copy link and paste it into Slack. The link opens our watch page, with
   the transcript and comments beside the video.

   <img src="docs/assets/how-it-works/3-paste.png" width="480" alt="Copying the watch link and pasting it in Slack">

## Install

Pick the file for your computer from the [latest release](https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest).
Not sure which Mac you have? Apple menu › About This Mac. "Chip" means Apple Silicon; "Processor … Intel"
means Intel.

**Mac:** open the .dmg and drag Cosmoxyn Loom to Applications. The first time, macOS blocks it: go to
System Settings › Privacy & Security and click Open Anyway.

**Windows:** run the setup .exe. SmartScreen warns once: click More info, then Run anyway.

**Updating:** install the new version over the old one. Your sign-in, settings and recordings stay.

The [install guide](INSTALL.md) walks through permissions, signing in, connecting YouTube and your first
share, step by step.

## Questions

**Why does my computer warn me?**
We do not pay for an Apple developer account or a Windows code-signing certificate. The Mac app is
signed with our own free certificate, so macOS asks you to click Open Anyway once. Windows shows a
SmartScreen warning once; click More info, then Run anyway. Every release lists a SHA-256 checksum for
each file in `SHA256SUMS.txt`, so you can check your download.

**Where are my videos stored?**
Recordings stay on your computer until you click Share. Shared videos go to your own YouTube channel as
Unlisted. Our server keeps only the title, the YouTube video ID, the transcript and the comments.

**Who can see my videos?**
Anyone with the YouTube link can watch an Unlisted video, which is why the app never shows it. You share
the watch link instead, and it only plays for people signed in with a cosmoxyn.com Google account. Keep
passwords, keys, customer data and private messages off screen while you record.

## Credits and licence

Built on [Cap](https://github.com/CapSoftware/Cap), the open source Loom alternative. AGPL-3.0: see
[LICENSE](LICENSE). The original Cap README is kept in [docs/CAP-README.md](docs/CAP-README.md). Every
release links its source code.

## For developers

- Plans, specs and progress: [docs/loom/](docs/loom/)
- Server (Fastify, MongoDB, watch page): [loom-server/README.md](loom-server/README.md)
- Run every check locally: [scripts/loom-ci-local.sh](scripts/loom-ci-local.sh)
- Releases: [.github/workflows/loom-release.yml](.github/workflows/loom-release.yml) and
  [CHANGELOG.md](CHANGELOG.md); bump the version with `node scripts/loom-bump-version.mjs X.Y.Z`
