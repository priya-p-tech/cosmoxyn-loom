# Install Cosmoxyn Loom

Cosmoxyn Loom is our screen recorder. You record, click Share, and paste a watch link in Slack. Only
cosmoxyn.com Google accounts can sign in. Setup takes about 10 minutes, once per computer.

Only want to watch a teammate's video? You do not need to install anything: click the watch link and
sign in with your cosmoxyn.com Google account.

## 1. Download

Open the [latest release](https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest) and pick the
file for your computer (X.Y.Z is the version number):

| Your computer | File |
| --- | --- |
| Mac with Apple Silicon (M1–M4) | `Cosmoxyn-Loom-X.Y.Z-mac-apple-silicon.dmg` |
| Mac with Intel | `Cosmoxyn-Loom-X.Y.Z-mac-intel.dmg` |
| Windows 10 or 11 (64-bit) | `Cosmoxyn-Loom-X.Y.Z-windows-x64-setup.exe` |

Not sure which Mac you have? Apple menu › About This Mac. "Chip" means Apple Silicon; "Processor … Intel"
means Intel.

## 2. Install on a Mac

1. Open the `.dmg` and drag **Cosmoxyn Loom** to **Applications**.
2. Open Cosmoxyn Loom from Applications. The first time, macOS blocks it with "Cosmoxyn Loom can't be
   opened" (it is not notarized by Apple). Click **Done**.
3. Open **System Settings › Privacy & Security**, scroll down to Security and click **Open Anyway** next
   to the Cosmoxyn Loom message. Confirm with your password or Touch ID, then click **Open Anyway** again.
   On macOS 15 and later, Control-click › Open no longer skips this step.

<img src="docs/assets/install/mac-open-anyway.png" width="520" alt="System Settings, Privacy and Security, with the Open Anyway button">

## 3. Install on Windows

1. Run `Cosmoxyn-Loom-X.Y.Z-windows-x64-setup.exe`.
2. SmartScreen shows "Windows protected your PC", because the installer is not code-signed. Click
   **More info**, then **Run anyway**.
3. Follow the installer. Cosmoxyn Loom opens when it finishes.

<img src="docs/assets/install/windows-run-anyway.png" width="520" alt="Windows protected your PC, with More info and Run anyway">

## 4. Give permissions (Mac)

The first time you record, macOS asks for **Screen Recording**, **Microphone** and **Camera**. Allow each
one. macOS may ask you to quit and reopen Cosmoxyn Loom after you allow Screen Recording.

If you said no by mistake, open **System Settings › Privacy & Security**, choose Screen Recording (then
Microphone, then Camera), turn **Cosmoxyn Loom** on, and reopen the app.

After an update, macOS may ask for Screen Recording again. Turn it on the same way.

<img src="docs/assets/install/mac-permissions.png" width="520" alt="Privacy and Security, Screen Recording, with Cosmoxyn Loom turned on">

## 5. Sign in

1. Click **Sign in**. Your browser opens Google.
2. Pick your **cosmoxyn.com** account. Other accounts are refused.
3. The browser hands you back to the app, which now shows your name.

The first sign-in of the day can show "Waking the server…" for up to a minute. That is normal.

<img src="docs/assets/install/sign-in.png" width="520" alt="The Sign in button and the Google account picker">

## 6. Connect YouTube

Videos go to your own YouTube channel as Unlisted.

1. If your cosmoxyn.com account has no YouTube channel yet, open [youtube.com](https://www.youtube.com)
   signed in with it and create one. To upload videos longer than 15 minutes, verify the channel at
   [youtube.com/verify](https://www.youtube.com/verify).
2. In Cosmoxyn Loom, open **Settings › YouTube** and click **Connect YouTube**.
3. Google opens in your browser. Pick your cosmoxyn.com account and allow upload access.
4. The YouTube page now shows your channel name.

If Google says YouTube is not available for your account, ask the Workspace admin to turn YouTube on for
cosmoxyn.com.

<img src="docs/assets/install/connect-youtube.png" width="520" alt="Settings, YouTube, with the Connect YouTube button and the channel name">

## 7. Your first share

1. Record about a minute, then stop. The recording opens in the editor.
2. Click **Share**.
3. Open **Settings › Recordings**. The recording shows **Uploading** with a percentage, then **Shared**.
4. Click **Copy link** and paste the watch link into Slack.

<img src="docs/assets/install/first-share.png" width="520" alt="Settings, Recordings, with a shared recording and the Copy link button">

## 8. Updating

Download the new installer from the [latest release](https://github.com/priya-p-tech/cosmoxyn-loom/releases/latest)
and install it over the old one. Your sign-in, settings, YouTube connection and recordings stay.

## 9. Check your download (optional)

Each release has `SHA256SUMS.txt` with one line per file. Compare it with:

- Mac: `shasum -a 256 Cosmoxyn-Loom-X.Y.Z-mac-apple-silicon.dmg`
- Windows: `certutil -hashfile Cosmoxyn-Loom-X.Y.Z-windows-x64-setup.exe SHA256`

## Troubleshooting

**Why does my computer warn me?** We do not pay for an Apple developer account or a Windows code-signing
certificate. The Mac app is signed with our own certificate, so macOS asks once (step 2). Windows warns
once (step 3).

**"YouTube daily limit reached."** The whole team shares a limit of about 100 uploads a day. Try again
tomorrow; the recording stays on your computer.

**"YouTube is not connected."** Open **Settings › YouTube** and click **Connect YouTube** again (step 6).

**macOS asks to use the keychain.** Cosmoxyn Loom keeps your YouTube connection in the keychain. Enter
your Mac password and click **Always Allow**.

**The app says it is waiting for the server.** The server sleeps when nobody uses it and takes about a
minute to wake. Wait, then try again.

## Rule

Never show passwords, keys, customer data or private messages on screen. Unlisted means anyone with the
YouTube link can watch, so treat every recording as shareable.
