# Mobile video delivery and cross-platform behaviour

Source: `frontend/src/components/JobPanel.tsx`, `frontend/src/hooks/useShareFile.ts`, `frontend/src/hooks/useJobRunner.ts`, `frontend/src/lib/device.ts`, `frontend/src/lib/save.ts`.

## Saving on each platform

| Device | "Save Video" does | Why |
| --- | --- | --- |
| iPhone / iPad (Safari or installed PWA) | Opens the native share sheet with the actual MP4 (Save Video → Photos, Files, other apps) | iOS PWAs cannot write to Photos directly; the Web Share API with a `File` is the supported route |
| Android (Chrome, Samsung Internet) with file sharing | Opens the Android share sheet; a contextual "Download to this phone instead" link appears after the sheet was used, on failure, or for large files | Android share sheets often lack a "save" target |
| Browsers without file sharing (most desktops) | Direct download (`<a download>`), optionally automatic | |

The app never claims a video was "saved": iOS and Android do not report which share action was chosen, and the server cannot see the phone's photo library.

## One transfer per video

The Web Share API needs the file in memory. To avoid downloading the same MP4 twice:

1. When the result is ready and the file is under the pre-load limit (Settings, default 150 MB; capped on phones reporting ≤ 2 GB RAM; skipped with Data Saver), the PWA downloads it **once** with `fetch()` into a `File`.
2. The preview `<video>` plays that same `File` through an object URL (`URL.createObjectURL`). No second network request is made, and no copy of the data is created.
3. "Save Video" shares the same `File` instantly (one tap, satisfying iOS's user-gesture requirement).
4. The object URL is revoked when the file is released, replaced, dropped after an error, or the result is closed.

Fallbacks: larger files, desktop browsers and devices without file sharing keep the streaming preview (Range requests, `preload="metadata"`). If loading into memory fails, the preview falls back to streaming. A streaming preview that the user already started is never swapped mid-view.

Each status refresh mints a new download token. The preview keeps its URL until that token is close to expiry, so the periodic refresh never reloads the player.

Measured in simulated iPhone/Android browsers (16.9 MB video): file requests 2 → 1, bytes sent 27.4 MB → 16.9 MB; Save Video ready ~5.5 s → ~4.8 s at 30 Mbit/s. Trade-off: on phones the preview appears when the file has finished loading (together with Save Video) instead of streaming immediately.

## Job status and foreground recovery

- While a job runs, the PWA polls every 0.9 s; once ready, every 4 minutes (to renew the download token).
- One status request at a time; each times out after 15 s and is retried with back-off (up to 8 s).
- When the app becomes visible again, regains focus, is restored from the back/forward cache or comes back online, the status is refreshed immediately. A request frozen while iOS suspended the app (older than 4 s) is replaced. This does not run anything in the background: iOS rules are respected; the app simply catches up as soon as it is in the foreground.

## Compatibility

- **Output format:** MP4 (`+faststart`) with H.264 or HEVC (`hvc1`) video and AAC audio, which iOS Photos, Android galleries and desktop players accept. HEVC is copied as offered (TikTok's 1080p is HEVC); very old Android phones may not decode high-resolution HEVC.
- **PWA:** installable on iOS (Add to Home Screen) and Android (Chrome install prompt; the app offers a discreet Install button in Settings). Android share target: "Share → DownloadPunk" from platform apps. iOS Shortcuts can open `/?url=<link>`.
- **Clipboard:** "Paste & go" uses the Clipboard API where available, with a manual paste fallback.
- **Start-up:** a short animated intro (skipped on `/admin`, respects reduced motion, tap to skip); iOS launch images match its first frame.
- **Service worker:** precaches the app shell; never caches API responses; updates automatically.
