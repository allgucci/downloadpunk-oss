# Media processing pipeline

Source: `backend/src/jobs/pipeline.ts`, `backend/src/extract/`, `backend/src/media/ffmpeg.ts`.

## Stages

| Stage | What happens | Key safeguards |
| --- | --- | --- |
| 1. Validate | `platforms/detect.ts` parses the pasted text, keeps only allow-listed hosts and known path shapes, strips tracking parameters (`igsh`, `s`, `t`, `mibextid`, …) and computes a de-duplication key | Exact host allow-list; playlists, channels, Spaces, live broadcasts and unknown paths are rejected up front |
| 2. Resolve | Share links (`vm.tiktok.com`, `fb.watch`, `/share/…`, `t.co`) are expanded one redirect at a time | HTTPS only; every hop must be an allow-listed platform host resolving to a public IP ([SSRF protection](authentication.md#server-side-request-forgery)); at most 6 hops; 15 s timeout |
| 3. Extract | `yt-dlp --dump-single-json` with only the matching extractor enabled | `--use-extractors` restricted to TikTok, Instagram, Facebook, X; no generic extractor; argv arrays, no shell; output and time caps |
| 4. Enrich | Streams without codec/resolution metadata (Facebook, X) are probed with ffprobe (headers only) | Only CDN hosts on a per-platform allow-list, public IPs only, at most 3 probes in parallel |
| 5. Select | `extract/formatSelection.ts` picks the stream(s) | See below |
| 6. Download | yt-dlp downloads the chosen stream(s) into a per-job directory, reusing the extracted metadata (no second platform query) | `--max-filesize`, job timeout, files accepted only inside the job directory |
| 7. Finalize | FFmpeg builds the MP4 | Stream copy whenever possible; `+faststart`; `hvc1` tag for HEVC |
| 8. Verify | ffprobe measures the output; these measurements are what the user sees | Size limit re-checked; X duration limit re-checked |

## Format selection

1. **Highest resolution first.** Quality is never lowered to avoid conversion.
2. Among equal resolutions, prefer iPhone-native video (H.264, HEVC) when its bitrate is within 25% of the best alternative; then higher frame rate; then higher bitrate.
3. Platform rules:
   - **TikTok:** the watermarked "download" stream is excluded whenever a playback stream exists. TikTok's separate "audio" format is the music track, not the clip's own sound, and is never merged.
   - **Instagram / Facebook:** best DASH video + best audio. If Instagram's separate audio cannot be downloaded, a complete stream with its own audio is used instead of a silent higher-resolution file.
   - **X:** the highest-resolution progressive MP4 with its own audio; GIF posts become silent MP4s; in multi-video posts the first video (or the one in a `/video/N` link) is saved. Videos longer than `MAX_VIDEO_DURATION_SECONDS` (default 300) are refused from metadata, before any download, and are never trimmed.

## Conversion policy

| Source | Output |
| --- | --- |
| H.264 or HEVC video, AAC/MP3/AC-3/E-AC-3/ALAC audio | **Copied bit-for-bit** into MP4 (no quality loss, seconds) |
| VP9 / AV1 video (e.g. Facebook and Instagram 1080p) | Re-encoded to H.264: `libx264 -preset veryfast -crf 17 -pix_fmt yuv420p -profile:v high`, original resolution and frame rate |
| Opus / Vorbis audio | Re-encoded to AAC 256 kb/s |

Conversion happens only when the platform offers no compatible stream at the best resolution. The result card tells the user whether the file was copied or converted, and the server log line records why (`reencode`).

`FFMPEG_THREADS` can cap FFmpeg's threads; by default FFmpeg chooses automatically, which benchmarked fastest on an idle host.

## Audio status

The produced file is inspected, and the user is told precisely which case applies: `present`, `none` (the platform reports a silent video), `unavailable` (Instagram served no audio to the server), `retrieval-failed` or `merge-failed`. A missing soundtrack is never described as "the original is silent" unless the platform says so.

## Optional platform sessions

By default everything runs as a logged-out viewer. Operators may provide **their own** cookies (`YTDLP_COOKIES_B64`, or `INSTAGRAM_COOKIES_B64` for Instagram's age-restricted or audio-less public posts). The Instagram session is used only after a logged-out attempt fails in one of those two ways, never for private posts, and only if the result is better. Never configure other people's credentials.

## Diagnostics

Each job logs one `diag` JSON line: platform, extractor, stage reached, format counts, selection, fallbacks, audio status, stage timings (`t`), codecs (`source>output`), re-encode reason, byte counts, FFmpeg CPU usage (Linux) and the error code with a sanitised extractor message. URLs, cookies and signed media parameters are never logged.

## Temporary files

Each job gets its own directory under `TEMP_DIR`. Intermediate streams are deleted as soon as the MP4 is built; the MP4 is deleted after `FILE_TTL_MINUTES` (default 30), on failure, cancellation, account disabling/deletion, shutdown, and at start-up (leftovers from a crash).
