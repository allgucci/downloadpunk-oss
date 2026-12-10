# User guide

## Installing on iPhone

1. Open your DownloadPunk address in **Safari**.
2. Tap Share, then **Add to Home Screen**, then **Add**.
3. Open DownloadPunk from the home screen and sign in with the username and password your administrator gave you.
4. Copy a video link in TikTok, Instagram, Facebook or X (Share → Copy link). In DownloadPunk, tap **Paste & go**; iOS may ask to allow pasting.
5. When the video is ready, tap **Save Video**. The iOS share sheet opens: choose *Save Video* (Photos), *Save to Files*, or another app.

Optional iOS Shortcut: a Shortcut can open `https://<your-domain>/?url=<link>` and DownloadPunk starts processing that link immediately.

## Installing on Android

**Chrome (recommended):** open your DownloadPunk address, tap ⋮ → **Install app** (or **Add to Home screen**) → **Install**. When Chrome offers installation, DownloadPunk also shows a small **Install app** button in Settings.

**Samsung Internet:** menu (☰) → **Add page to › Home screen**, or the install (+) icon in the address bar if shown. If installing fails, install from Chrome on the same phone.

**Saving on Android:**

- **Save Video** opens the Android share sheet with the actual MP4 (Drive, Quick Share, Google Photos *Upload to Photos*, …).
- Android's share sheet usually has no "save to this phone" action, so after you use it (or when a video is too large to pre-load) a **Download to this phone instead** link appears. Downloads go to *Files › Downloads* (Samsung: *My Files › Downloads*).
- **Share from other apps:** once installed from Chrome, DownloadPunk appears in Android's share sheet - in TikTok, Instagram, Facebook or X choose *Share › DownloadPunk*.

## Desktop

**Save Video** downloads the MP4 directly (Settings → *Auto-download* starts it automatically).

## Settings

- **Pre-load videos for one-tap saving** and its size limit (default 150 MB): the app loads finished videos into memory so the share sheet opens instantly. Lower it on phones with little memory. Pre-loading is reduced automatically on low-memory phones and skipped with Data Saver.
- **Account:** your username, usage this day/month, limits set by your administrator, and sign-out.

## What the result card tells you

- **Resolution, size, length, FPS and codecs** are measured from the prepared file.
- **"Original streams copied bit-for-bit"**: no quality loss. **"Converted to high-quality H.264"**: the platform offered no iPhone-compatible stream at the best resolution (e.g. VP9/AV1).
- **Audio notes** explain precisely when a platform did not provide audio.
- The app never claims a video was saved to Photos: iOS and Android do not report which share-sheet action you chose.

## Known limitations

- Platforms change often; extraction depends on yt-dlp keeping up. Your administrator may need to update it.
- Platforms can offer lower quality to logged-out, data-centre clients than their own apps show (e.g. Instagram often tops out at 720p). DownloadPunk always takes the best stream actually offered.
- Private, deleted, protected, age-restricted (without the operator's optional session) and geo-blocked videos are reported, not worked around. Platforms may rate-limit server IP addresses.
- Instagram decides per viewer whether licensed music may be heard; some reels are served to servers without audio. DownloadPunk labels these "video only" instead of calling the original silent.
- "No-watermark stream selected" means TikTok's watermarked download stream was rejected; some old TikToks have the logo burned into every stream.
- Very old Android phones may not play high-resolution HEVC (shown on the result card).
- X videos longer than the configured limit (default 5 minutes) are refused, never trimmed.
