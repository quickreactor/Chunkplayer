# Clip export tail-end debug runbook

Branch: `videotest`

Goal: catch the end-of-clip fault *during* export and correlate four timelines:

1. Preview/editor duration
2. Source video/audio tail samples
3. Encoder submissions
4. Exported MP4 track/sample durations

Reported symptoms:

- **Chrome Android:** final ~0.5s is a frozen frame while audio continues.
- **Chrome Desktop:** end of the exported clip is cut off relative to preview.
- Fault appears only when the out point is near the source end.

## Probe safety

`tests/clip-export-probe.js` is loaded by `index.html` but returns immediately
unless the URL contains `?clipProbe=1` (or `clipProbe=true`). Normal users get
no panel and no wrapping.

With the flag enabled you'll see a **Clip probe** panel at bottom-left with:

- **Refresh** — re-analyse the open source session and settle pending output analysis
- **Copy JSON** — copy the full evidence report (best for Android)
- **Download JSON** — save the same report as a file
- **Download MP4** — save the last captured export blob
- **Export no audio** — Run C variant
- **Export forced AVC** — Run D variant (temporarily forces the session output to baseline AVC)
- **Reset** — clears captured evidence; patches remain installed

Console equivalents: `ClipProbe.report()`, `await ClipProbe.refresh({analyzeSourceNow:true})`,
`await ClipProbe.copy()`, `ClipProbe.exportNoAudio()`, `ClipProbe.exportForcedAvc()`.

Desktop DevTools path if needed:
`window.chunkPlayerApp.domService.player.clipExporter`.

## Before any run

1. Serve the site from an **HTTPS, CORS-allowed origin**. The exporter
   requires `isSecureContext === true` and range-read access to the video
   storage bucket. Use the LAN/Tailscale HTTPS origin already used for clip
   testing, e.g. `https://chipmunk-mermaid.ts.net:5500/index.html?clipProbe=1`.
   Allowed origins and required B2/S3 headers are documented in
   `docs/clip-export-storage-cors.md`. If your phone origin is not listed there,
   add it before debugging — otherwise every run fails for the wrong reason.
2. Hard-refresh once after pulling `videotest` so the versioned probe script loads.
3. Open the page with `?clipProbe=1`. Confirm the **Clip probe** panel appears.
4. Start the daily chunk video, open the clip editor, and confirm the report's
   `capabilities.supported` is `true`. If it is `false`, stop and fix origin /
   secure-context / WebCodecs support first.
5. Use the **same source video** for every run in the matrix.

## Run matrix

Wait for **Refresh** to finish (output analysis is asynchronous) before copying.
On the panel, Refresh re-analyses the source and waits for pending output analysis.

| Run | What to do | Purpose |
|---|---|---|
| **A — failing (required)** | Drag/set the end handle to the final frame at the absolute end of the source. Export from the normal editor. Then Refresh → Copy JSON. | The bug, instrumented |
| **B — control** | Same source, same start. Move the end ~1s before the end. Export normally. Refresh → Copy JSON. | Confirms the fault is tail-specific |
| **C — no audio** | Repeat Run A selection, then use panel **Export no audio** instead of the editor export. Refresh → Copy JSON. | Splits video timing from the audio-copy path |
| **D — forced AVC** | Repeat Run A selection, then use panel **Export forced AVC**. Refresh → Copy JSON. Skip only if the report already shows AVC was selected. | Splits encoder/muxer behaviour from auto encoder selection |

Send back, per run: the copied JSON (paste is fine). The raw MP4 is optional
secondary evidence this time — include Run A's MP4 only if it's easy to transfer.

## What to look for

The report contains `comparisons` plus per-run `encoderSummary`. Read them in
this order:

| Pattern in evidence | Diagnosis |
|---|---|
| `media.duration` (preview) is longer than video-track/session duration, and output audio ends after output video | **H1 — wrong duration source.** Editor clamps to video-track metadata while preview/audio run longer. Android holds the last frame while audio continues. |
| Last source video samples show a final sample with tiny/zero `duration`, or `trim.end` lands at/before the last frame timestamp | **H2 — end-boundary arithmetic.** `inclusiveEnd` excludes the final frame(s). |
| `endSample.timestamp` is earlier than the final source sample timestamp, and session/gesture events show the marker resolving backwards near the tail | **H3 — marker resolution.** The "next frame" lookup drops the last frames. |
| Encoder log shows the final frame submitted (timestamp ≈ trim end minus one frame), but output video samples/duration end early | **H4 — muxer/container timing.** Fix MP4 sample durations/composition offsets, not selection logic. |
| Run C (no audio) differs from Run A | Audio copy/transcode path affects video duration reporting or playback. |
| Run D (forced AVC) differs from Run A | Encoder selection (AVC vs HEVC) is part of the fault. |
| Run B passes while Run A fails on the same source | Tail-specific path confirmed; interior trimming is healthy. |

## After evidence lands

Do not change production export logic until the four timelines are lined up.
The fix should be the smallest change at the implicated stage (duration source,
end boundary, marker resolution, or muxer timing), then re-run A–D on both
Chrome Android and Chrome Desktop with the probe still armed.
