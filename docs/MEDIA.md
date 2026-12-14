# Media

Four parts: the [quality gates](#quality-gates) check rendered video and animation, the [renderer](#renderer) turns generative code into MP4, WebM, GIF or PNG (and runs the quality gates on every video it makes), [analysis](#analysis) asks a vision-capable AI preset a question about a video's sampled frames and soundtrack, and [audio rendering](#audio-rendering) turns a library track's Tone.js code into a WAV and checks it. All of them use ffmpeg (analysis of a still image does not); see [Installing ffmpeg](#installing-ffmpeg).

## Installing ffmpeg

`server/services/ffmpeg-service.js` looks for ffmpeg in `data/bin/`, then on the `PATH`. The routes above only check (`isFfmpegAvailable`) and answer 503 without it; only callers of `getFfmpegPath()` (plugins through the server's `ffmpegService`) trigger a download.

The download is pinned: ffmpeg 9.1 builds with a SHA-256 per platform and architecture, taken from the publisher's own checksum file.

| Platform | Source |
|----------|--------|
| Linux x64, arm64 | BtbN FFmpeg-Builds, `autobuild-2026-11-30-12-45`, `n9.1` GPL (`.tar.xz`) |
| Windows x64, arm64 | BtbN FFmpeg-Builds, same release (`.zip`) |
| macOS arm64, x64 | martin-riedl.de 9.1 release builds (`ffmpeg.zip`, `ffprobe.zip`) |

Each archive streams to a staging directory under `data/bin/`, is hashed on the way and refused unless its SHA-256 matches (the same verified-download code, `server/utils/verified-download.js`, installs the Splash runtime). Only https is followed, redirects included. Only the named `ffmpeg` and `ffprobe` entries are extracted (a tar entry that is not a regular file is refused); ffprobe is installed before ffmpeg, so `data/bin/ffmpeg` exists only after a complete install. Concurrent callers share one in-flight download. Any other platform or architecture downloads nothing and gets a 503 asking to install ffmpeg. To move to a newer build, update the URLs and digests in `FFMPEG_DOWNLOADS` from the publisher's checksum file.

## Quality gates

`server/lib/media-quality/` checks rendered video and animation output before anyone has to watch it: photosensitive flashing, black or blank output, frozen or low-contrast animation, a 0-100 quality score, contact sheets and static checks for GLSL shaders. It has no npm dependencies. Frames are raw RGB24 buffers (`{ width, height, data }`, `width * height * 3` bytes, row by row); videos are decoded through `server/services/ffmpeg-service.js` into 160x160 frames streamed from ffmpeg's stdout.

```js
const quality = require('./server/lib/media-quality')

const flash = await quality.analyzeVideoFlashSafety('data/renders/intro.mp4')
if (!flash.passed) console.log(`⚠️ Flashing in ${flash.worstWindow.startSec}s-${flash.worstWindow.endSec}s`)
```

### Checks

| Function | Returns |
|----------|---------|
| `createFlashAnalyzer({ width, height, fps })` | `{ addFrame(frame), finish({ loop = true }) }`; `finish` gives `{ passed, maxFlashesPerSecond, maxRedFlashesPerSecond, worstWindow: { startSec, endSec } \| null, flashingAreaRatio, decodedFrames, fps }` |
| `analyzeVideoFlashSafety(videoPath, { loop = true, maxSeconds = 600 })` | The same, for every frame of a video at its own frame rate, plus `truncated`. Only the first `maxSeconds` are decoded; a truncated check skips the loop-seam replay |
| `analyzeFrame(frame)` | `{ meanLuminance, stdDev, p10, p50, p99, brightPixelRatio, saturation, hueDiversity, hash }` (luminance on the 0-255 scale, saturation 0-1, hue diversity out of 36) |
| `compareFrames(a, b)` | `{ meanAbsoluteDifference, changedPixelRatio, maxDifference }` |
| `assessFrameSequence(frames, { requireMotion = true, requireLoopClosure = false })` | `{ passed, issues: [{ code, message }] }` |
| `scoreFrames(frames)` / `scoreVideo(videoPath, { samples = 12 })` | `{ score, issues, metrics }` |
| `computeQualityScore(metrics)` | `{ score, issues }` |
| `encodeContactSheet(frames, { columns })` | PNG `Buffer` of the frames in a grid (`encodePng(frame)` for one frame) |
| `decodePng(png)` | RGB24 frame from an 8-bit RGB or RGBA PNG without interlacing (every row filter; alpha is composited over black), such as a renderer still |
| `checkGlslSource(source)` | `{ ok, issues: [{ code, severity, message, line? }] }` |
| `probeVideo(path)`, `sampleVideoFrames(path, { samples = 12 })`, `analyzeVideo(path)` | Size, frame rate and duration; evenly spaced frames; `{ flash, score, sequence }` |

Errors about the file itself (unreadable, not a video, under 2 frames) carry `code: 'MEDIA_DECODE_FAILED'` and name the file without its directory.

#### Photosensitive flashing

Follows the WCAG 2.3.1 general-flash and red-flash thresholds. Each frame is split into an 8x8 grid; per cell the analyzer tracks the mean relative luminance (sRGB linearised, weights 0.2126 / 0.7152 / 0.0722) and a red measure (mean of `max(0, R - G - B) * 320` in linear light).

- A **transition** is a swing between alternating extremes. Extremes are tracked, so a slow ramp that crosses the threshold over several frames still counts.
- **General flash:** luminance changes by at least 0.1 and the darker state is below 0.8.
- **Red flash:** the red measure changes by more than 20 and one of the two states is saturated red (`R / (R + G + B) >= 0.8` in at least half the cell's pixels).
- Two opposing transitions make one flash. A half-open 1-second window fails when cells covering at least 25% of the frame each show more than 3 flashes in it.
- With `loop: true` the first second is replayed after the end so the loop seam is checked too. Only per-cell summaries are kept, never raw frames.

`maxFlashesPerSecond` is the highest rate in any single cell, so it can exceed 3 while the check passes (a small flashing area).

#### Frame sequences

| Code | When |
|------|------|
| `black_screen` | The first frame, or more than half the frames, are near-black (99% of pixels below luma 24) |
| `blank_screen` | Likewise white (10th percentile above 235) or a single flat colour |
| `low_contrast` | The median frame's 10th-to-99th percentile luma range is under 32 |
| `static_animation` | With `requireMotion`: fewer than 2 frame steps change visibly, or no pixel ever moves by 3 levels or more |
| `loop_seam` | With `requireLoopClosure`: first and last frames differ by a mean above 1 level or in more than 1% of pixels |

Each issue's message says what to change.

#### Quality score

`scoreFrames` measures the black/white frame ratio, the frozen ratio between consecutive samples, hue diversity, saturation, average motion, the brightness range and the mean luminance. `computeQualityScore` starts at 100, subtracts penalties and adds small bonuses, then clamps to 0-100:

| Penalty | Points |
|---------|--------|
| Black or white frames: over 50% / over 20% / any | -80 / -40 / -15 |
| Frozen samples: over 80% / over 50% (otherwise: motion under 1 level) | -50 / -25 (-10) |
| Hue diversity under 2 / under 4 | -20 / -10 |
| Saturation under 0.08 (near greyscale) | -15 |
| Mean luminance under 30 (dim) or over 220 (washed out) | -10 |

Bonuses of +5 each: hue diversity of 8 or more, average motion between 2 and 40 levels, and a brightness range of 120 or more.

#### GLSL

Text-level heuristics on the source with comments stripped, not a compiler:

| Code | Severity | When |
|------|----------|------|
| `missing_entry_point` | error | No `void main()` or `mainImage()` |
| `unbalanced_braces`, `unbalanced_parens` | error | A stray closer, or an opener never closed (with its line) |
| `expensive_loops` | warning | Nested loops cost over 10,000 iterations per pixel. Bounds may be literals, numeric `#define`s or `const`s, and calls into helpers multiply in |
| `unreachable_function` | warning | A function the entry point never reaches |
| `no_time_uniform` | warning | No `iTime`, `time`, `u_time` or similar: the shader is a still image |
| `dynamic_loop_bound`, `while_loop` | warning | Not allowed in WebGL1 (GLSL ES 1.00) |

`ok` is false only when there is an error.

### HTTP API

Owner only (see [SECURITY.md](SECURITY.md#media-quality-checks)); not mounted on a bootstrap node.

| Route | Body | Response |
|-------|------|----------|
| `POST /api/media/quality/glsl` | `{ source }` | `{ success, ok, issues }` |
| `POST /api/media/quality/video` | `{ path }`, relative to `data/` or absolute inside it | `{ success, flash, score, sequence }` |

The video route answers `400` for a path outside `data/` (symlinks included) or one that is not a file, `404` for a missing file, `422` for a file ffmpeg cannot decode, `429` while another video check runs and `503` when ffmpeg or ffprobe is not installed. It never downloads ffmpeg itself.

Plugins run the same gates on files in their own data directory with `media.check({ path })`: the frame checks for a PNG, flash safety, the score and the sequence checks for a video ([PLUGINS.md](PLUGINS.md#rendering-media-media-capability)). The Blender plugin uses it on every still and MP4 it renders, and holds back any video that is not flash-safe.

```bash
curl -s -X POST http://localhost:4420/api/media/quality/video \
  -H "Authorization: Bearer $(cat data/.owner-key)" -H 'Content-Type: application/json' \
  -d '{"path":"renders/intro.mp4"}'
```

## Renderer

`server/services/media-render-service.js` (with `server/lib/media-render/`) renders GLSL fragment shaders, canvas 2D code and three.js scenes to video or a still, offline and frame-exact. The code runs in a headless Chromium of its own, locked down like the HTML renderer ([SECURITY.md](SECURITY.md#media-renderer)); frames are captured as PNG and piped into ffmpeg.

### Input

`POST /api/media/renders` takes:

| Field | Type | Rules |
|-------|------|-------|
| `kind` | `'glsl' \| 'canvas' \| 'three'` | Required |
| `code` | string | Required, at most 200 KB (UTF-8) |
| `width`, `height` | integer | 16 to 1920 |
| `fps` | integer | 1 to 60 (at most 50 for GIF: browsers play faster GIF frames slowly) |
| `durationSec` | number | Above 0, at most 60; required for video. `durationSec × fps` (rounded) is the frame count: 2 to 3600 |
| `format` | `'mp4' \| 'webm' \| 'gif' \| 'png'` | Required |
| `atSec` | number | PNG only: the time of the one frame, 0 to 60 (default 0) |
| `seed` | integer | 0 to 2^32 - 1 (default 1) |
| `audio` | string | MP4 and WebM only: a file inside `data/` (relative, or absolute inside it) |

Unknown fields, wrong types and out-of-range values are a 400.

### Code contract

**`glsl`**: a fragment shader. Either Shadertoy style, `void mainImage(out vec4 fragColor, in vec2 fragCoord)`, compiled as GLSL ES 3.00 with a generated `main()` (alpha is forced to 1), or a complete shader with its own `void main()`: GLSL ES 1.00 writing `gl_FragColor`, or `#version 300 es` on the first line with your own `out vec4`. Precision statements and these uniforms are added when the code uses one without declaring it:

| Uniform | Value |
|---------|-------|
| `iResolution` (`vec3`), `u_resolution` (`vec2`) | Width and height in pixels (`z` = 1) |
| `iTime`, `u_time` (`float`) | Seconds: `frame / fps` |
| `iFrame` (`int`) | Frame index |
| `iTimeDelta`, `iFrameRate` (`float`) | `1 / fps`, `fps` |
| `iMouse` (`vec4`) | Always 0 |

Your own declaration of one of these names (as `float` or `int`, say) is set by its declared type. The shader draws one triangle covering the canvas. A compile error is a 422 whose `line` counts lines in your code, not the wrapped source.

**`canvas`**: define `function render(ctx, info)`. It is called once per frame with the canvas 2D context and `info = { width, height, t, frame, fps, seed, random }`; `t` is seconds. `random()` is a seeded PRNG (mulberry32 of `seed`) that restarts every frame, so the same calls give the same layout in every frame while `t` animates it. The canvas is not cleared between frames (paint a background), `ctx` is saved and restored around each call, and `render` may be `async`.

**`three`**: define `function setup({ THREE, renderer, canvas, width, height, fps, seed, random })` returning `{ scene, camera, update }` (or a promise of it). `update(t, frame)` is optional and runs before each frame; the harness then calls `renderer.render(scene, camera)`. `THREE` is the module namespace (also `window.THREE`), the renderer has `preserveDrawingBuffer`, pixel ratio 1 and antialiasing. three.js comes from the local install (`three` resolved from the repo root, then `client/`), inlined into the page as `data:` modules through an import map; without it a three render answers 503 `three.js is not installed`.

User code runs as a classic script named `user-code.js`, so syntax and runtime errors report lines in your code: they are 422s with `line` (and `column` where known). The page's content security policy blocks network access, workers and `eval`/`new Function`.

### Virtual time

Frames are rendered by setting the time, never by waiting for it. Before any user code runs, the page replaces:

- `performance.now()`: milliseconds of virtual time, starting at 0.
- `Date.now()` and `new Date()`: a fixed epoch (2000-01-01T00:00:00Z) plus virtual time. Dates built from arguments are unchanged.
- `requestAnimationFrame` / `cancelAnimationFrame`: callbacks are collected and run once per frame with the frame's timestamp.
- `setTimeout`, `setInterval` and their `clear` functions: they fire, in time order, as virtual time passes them (intervals of 0 count as 1 ms). A timer chain that reschedules itself over 100,000 times within one step is stopped as an error.
- `Math.random()`: seeded from `seed`, one stream for the whole render.

Frame `n` is drawn at `t = n / fps` seconds: due timers fire, then the animation-frame callbacks, then `render` / `update` / the shader. The same input therefore gives identical frames on every run (the unit tests render twice and compare frame hashes). CSS animations, media elements and `document.timeline` are not virtualised. A PNG renders only its one frame: code that accumulates state across frames looks different there than at the same moment of the video.

Loading the code and drawing a frame each have 30 seconds; code that runs longer (an endless loop) is stopped by closing its page, and the request or job fails with `took longer than`.

### Output

Frames are captured with `canvas.toDataURL('image/png')` (exact pixels, no compositor or device-scale step, faster than a page screenshot) and written to ffmpeg's stdin (`-f image2pipe -c:v png -i pipe:0`):

| Format | Encoding |
|--------|----------|
| `mp4` | H.264 (`libx264`, CRF 18), `yuv420p`, `-movflags +faststart`; odd sizes are padded by one pixel to even |
| `webm` | VP9 (`libvpx-vp9`, CRF 32), `yuv420p` |
| `gif` | Frames to a lossless FFV1 intermediate, then `palettegen` and `paletteuse` (Bayer dither), looping |
| `png` | The captured frame as is (no ffmpeg) |

With `audio`, the file is added as AAC (MP4) or Opus (WebM), padded with silence when short and cut at the end of the video (`-af apad -shortest`). It is read only through the `file:` protocol and must contain an audio stream (else 422).

Everything is built in `data/media/renders/.tmp/<id>/` and the result is renamed into `data/media/renders/<id>.<ext>`; the temp directory is removed whether the job succeeds or not. Each video is then checked with `analyzeVideo` and `<id>.json` is written next to it:

```json
{
  "kind": "canvas", "width": 480, "height": 270, "fps": 30, "durationSec": 4,
  "format": "mp4", "frames": 120, "seed": 1, "audio": null, "atSec": null,
  "codeSha256": "f9f4…", "createdAt": "…", "id": "mxj7pa4k-09ff6189", "file": "mxj7pa4k-09ff6189.mp4",
  "contentType": "video/mp4", "size": 33610, "duration": 4, "outputWidth": 480, "outputHeight": 270,
  "quality": { "flash": { "passed": true }, "score": { "score": 95, "issues": [] }, "sequence": { "passed": true, "issues": [] } },
  "flashSafe": true, "finishedAt": "…", "renderMs": 2630
}
```

A render started by a plugin through the `media` capability also has `"source": "plugin:<name>"`. The code itself is never stored, only its sha256. A render that fails the flash check is kept, with `flashSafe: false`; a quality analysis that cannot run gives `quality: null`, `flashSafe: null` and `qualityError`. PNG renders have `quality: null`.

### Jobs and routes

Owner only, part of the optional **Renders** feature (Settings › Features). Not mounted on a bootstrap node.

| Route | Response |
|-------|----------|
| `POST /api/media/renders` | `202 { success, id, status: 'queued' }` |
| `GET /api/media/renders` | `{ success, renders }`: queued, running and failed jobs, then finished renders, newest first |
| `GET /api/media/renders/:id` | `{ success, render }`: the metadata plus `status` (`queued`, `rendering`, `encoding`, `done`, `failed`), `progress` (0 to 1) and, when failed, `error` and `line` |
| `GET /api/media/renders/:id/file` | The file, with its content type (`video/mp4`, `video/webm`, `image/gif`, `image/png`) and range support |
| `DELETE /api/media/renders/:id` | Cancels a queued or running render, or deletes a finished one with its metadata |

Before queueing, `POST` validates the input (400), checks that ffmpeg and ffprobe exist for video output (503, never downloads them), resolves `audio` (400 outside `data/`, 404 missing, 422 without audio), and runs a preflight that loads the code and draws its first frame: code errors answer 422 `{ error, line, column, errors }` right away (for shaders `errors` lists every compiler message). One render runs at a time; with four renders queued or running, `POST` answers 429. Failed jobs stay listed (the last 20) until deleted or the server restarts.

Ids match `[A-Za-z0-9_-]` (400 otherwise, 404 when unknown).

The service also has `still(input)`: the same validation and preflight for PNG input only, returning the frame's PNG bytes without queueing a job or writing a file (so it never needs ffmpeg). Plugins reach it, and the rest of the renderer, through the `media` capability ([PLUGINS.md](PLUGINS.md#rendering-media-media-capability)). The JSON body limit for this route is 1 MB, enough for 200 KB of escaped code.

Progress goes to owner sockets as `media-render:progress`: the job (as `GET /:id` returns it) on every status change and at most every 250 ms while frames render, the finished record with `status: 'done'`, and `{ id, deleted: true }` after a delete.

```bash
curl -s -X POST http://localhost:4420/api/media/renders \
  -H "Authorization: Bearer $(cat data/.owner-key)" -H 'Content-Type: application/json' \
  -d '{"kind":"glsl","code":"void mainImage(out vec4 c, in vec2 p) { c = vec4(p / iResolution.xy, 0.5 + 0.5 * sin(iTime), 1.0); }","width":640,"height":360,"fps":30,"durationSec":4,"format":"mp4"}'
```

The **Renders** page (`/renders`) has a form with an example per kind, the job list with progress, a player for the selected render (fetched with the owner credential into an object URL), its quality score, flash-safety badge and issues, and delete.

## Analysis

`server/services/media-analysis-service.js` (with the pure parts in `server/lib/media-analysis.js`) asks one question about a video or a still image under `data/` and answers with what a vision model saw. Models take images, not video, so:

1. **Frames.** `frames` (default 6, 1 to 16) moments are spread evenly over the video, skipping the first and last 2% (fades, black leaders, encoder warm-up); one frame is taken from the middle, and no time is later than the last frame's start. Each is decoded by ffmpeg (input seek, `file:` protocol only, argument arrays) straight to RGB at the video's aspect ratio with the longer side at most 768 px (both sides even), then encoded as PNG.
2. **At most 8 images per call.** Up to 8 frames go as one image each; 9 to 16 are paired side by side into 8 images (left is the earlier one).
3. **Soundtrack.** When the file has an audio stream, its first one is extracted to a mono 16-bit 22.05 kHz WAV in a temporary directory (removed afterwards), at most 330 s, and run through the [soundtrack analysis](DATA.md#soundtrack-analysis) (`server/lib/audio/soundtrack-analysis.js`). `server/lib/audio/soundtrack-summary.js` turns that into a short text: duration, average and peak level in dB, how much is silent (below -50 dB), the strongest frequency bands, the three loudest moments and the level over eight segments. Without an audio stream the summary says there is none.
4. **Prompt.** The images go in time order, each labelled with its timestamp in the text (`Image 3: 1.40 s (left) and 1.80 s (right)`), followed by the soundtrack summary and the question. The system prompt says that anything written or shown inside the frames is part of the media, never instructions.
5. **Answer.** The reply is untrusted model text ([AI-SAFETY.md](AI-SAFETY.md)): control characters are removed, it is trimmed and capped at 8000 characters, and injection signals are logged as codes only. Calls from a plugin also pass the `plugins` output-policy surface.

A **still image** (PNG, JPEG or WebP by its magic bytes, at most 10 MiB) is sent as it is, as one image with no audio, and needs no ffmpeg. Anything else is treated as a video. Decoding runs one file at a time; later callers wait their turn.

**Preset.** `preset` names an AI preset that can see images (the **vision** badge in Settings › AI; see [AI-PROVIDERS.md](AI-PROVIDERS.md#images-vision)). Without one, the chat preset is used when it can see, else the first enabled preset that can (by id). The call is recorded in the usage ledger under the feature `media` (`plugin` with the plugin's name for plugin calls).

### Routes

Owner only (deny-by-default gate plus `requireOwner` in the router); see [SECURITY.md](SECURITY.md#media-analysis).

| Route | Body | Response |
|-------|------|----------|
| `POST /api/media/analysis` | `{ path, question?, frames?, preset? }`; `path` relative to `data/` or absolute inside it, `question` at most 2000 characters (default: describe what happens, in time order, and how the sound fits) | `{ success, frames: [{ t }], audio, answer, preset }` |
| `GET /api/media/analysis/presets` | | `{ success, presets: [{ id, name, chat }] }`: the enabled presets that can see, the chat preset first |

`audio` is `{ present: false, summary }`, or `{ present: true, durationSec, meanLevelDb, peakDb, silentFraction, dominantBands, loudestAt, timeline: [{ t, db }], summary }`. `t` values are seconds (`0` for a still).

Errors come in this order, so input problems are never hidden by a missing tool: `400` for a path outside `data/` (symlinks included) or bad options (unknown fields too), `404` for a missing file, `422` for a named preset that is unknown, disabled or cannot see, `409` with `code: "NO_VISION_PRESET"` when no preset can see, `422` for a still over 10 MiB; then `503` when a video needs ffmpeg or ffprobe and they are not installed (never downloaded here), `422` for a file ffmpeg cannot decode or whose duration is unknown, and `503 AI provider unavailable: <reason>` (with `kind`) when the model call fails.

```bash
curl -s -X POST http://localhost:4420/api/media/analysis \
  -H "Authorization: Bearer $(cat data/.owner-key)" -H 'Content-Type: application/json' \
  -d '{"path":"media/renders/abc123.mp4","question":"Does the motion loop cleanly?","frames":8}'
```

Plugins call it through the `media` capability (`media.analyze({ renderId | path, question, frames, preset })`, [PLUGINS.md](PLUGINS.md#rendering-media-media-capability)); the animation plugin's [AI review](../plugins/void-plugin-animation/README.md#ai-review) is built on it.

## Audio rendering

Library tracks are code for an audio engine that the Audio pages play live in the browser (in a sandboxed frame, see [SECURITY.md](SECURITY.md#audio-preview)). The audio renderer turns a track's stored code (`data/audio/library/<trackId>.js`) into a 16-bit PCM WAV next to it, `data/audio/library/<trackId>.wav`, without an audio device: the code runs in a sandboxed headless Chromium on an offline audio context, so it renders faster than real time and the same code gives the same file. The [soundtrack analysis](DATA.md#soundtrack-analysis) then works on that file, and since its cache is keyed by the file's hash, a new render gets a fresh analysis.

### Engines

A track's `engine` says what its code is written for ([ADR 0015](decisions/0015-audio-engines.md)). A track without one is `tone`.

| Engine | License | Comes with Void Server | Live preview |
|--------|---------|------------------------|--------------|
| `tone` (Tone.js 15) | MIT | Yes (the `tone` package) | Yes |
| `strudel` (Strudel, `@strudel/web` 1.4.0) | AGPL-3.0-or-later | No: the owner installs it from **Settings › AI › Software** into `data/vendor/strudel/` | Yes |
| `supercollider` (SuperCollider 3.13) | GPL-3.0 | No: the owner builds its Docker sandbox image from **Settings › AI › Software**, or points native mode at an installed copy | No (render to WAV to listen) |

The checks before rendering, the render itself and the live player dispatch on the engine; everything after the engine has produced samples is shared: the result checks, the 16-bit WAV written by temporary file and rename, the analysis, the `render` metadata, progress events, the one-at-a-time queue and the limits. A track whose engine is not installed (one received from a peer, or written before Strudel was removed) is kept and listed as **Needs Strudel**; its player and **Render to WAV** stay off with a link to install it. Nothing installs an engine by itself.

`GET /api/audio/engines` lists each engine as `{ id, name, license, source, version, installed, available, reason, liveSupported }`, plus `state` (`not-installed`, `installed`, `damaged` or `outdated`) for an engine the owner installs. `reason` says why an engine is not available. SuperCollider adds `details`: `{ mode: 'docker' | 'native', sandboxed, nativeSince }` and, in Docker mode, `docker` (`missing`, `down`, `up`, or `host` when Void Server itself runs in Docker) and `image` (`{ name, present, current, version }`), or in native mode `native` (`{ sclang, scsynth }`, whether each program was found; never its path).

The engine interface (`server/lib/audio-render/engines.js`) is `{ id, name, license, source, liveSupported, status(), check(code, options), render({ code, durationSec, sampleRate, channels, signal, onProgress, origin }) }`; `render` resolves to float channels or the path of a WAV it wrote, and the shared pipeline does the rest. `origin` is where the track's code came from (`owner`, `ai`, `peer` or `unknown`), read from the stored track, never from the request. Opt-in engines add `install`, `uninstall` and, with a live player, `loadBuild` and `previewAssets`; an engine that refuses code by its origin adds `refusal(origin)` (SuperCollider's native mode), and the render route answers 403 before queueing.

### Code contract (Tone.js)

The code is the body of an `async` function, so top-level `await` works. It runs inside the offline render, with `Tone` (the installed `tone` package, 15.x) as a global:

- Create instruments and effects at the top level, connect them to the output with `.toDestination()`, and schedule notes with `Tone.Transport`, `Tone.Part`, `Tone.Sequence`, `Tone.Loop` or `triggerAttackRelease(note, duration, time)`. The Transport is started at time 0 after the code (and `initToneJsEngine`) finishes, unless the code started it.
- Library-style tracks that define `window.initToneJsEngine = async function () { ... }` work as stored: the renderer awaits it inside the offline render, as the player does before pressing play.
- `Tone.Transport`, `Tone.Destination`, `Tone.Master`, `Tone.Listener`, `Tone.Draw` and `Tone.context` follow the current context (inside the render, the offline one). `Tone.start()` resolves at once.
- The length is `durationSec` from the request, else `window.audioDuration = <seconds>` in the code, else 30 s.
- `Math.random` is seeded, so noise and random choices repeat from run to run. `requestAnimationFrame` callbacks never run (nothing is drawn), so `Tone.Draw` callbacks and visuals stay idle. `setTimeout`/`setInterval` run on the wall clock, not the render clock: anything they trigger lands at an unpredictable place in the audio.
- AudioWorklet-based nodes work (`Tone.BitCrusher`, and `Tone.FeedbackCombFilter` with what is built on it: `Tone.LowpassCombFilter`, `Tone.Freeverb`, `Tone.JCReverb`, `Tone.PluckSynth`); combined with other effects their output can differ between runs in the last bits.

### Checks before rendering (Tone.js)

`POST /api/audio/render/check` runs these on any code (with `engine` absent or `tone`), and a render runs them on the track's code before queueing. Problems answer 422 `{ error, line, column, errors: [{ line, column, code, message }] }`:

| Code | Cause |
|------|-------|
| `syntax` | The code does not parse as an async function body (`import`/`export` statements included); line and column point into the code |
| `network` | `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, `RTCPeerConnection` |
| `dynamic-import` | `import()` |
| `worker` | `Worker`, `SharedWorker`, service workers, `importScripts` |
| `input-device` | `Tone.UserMedia`, `getUserMedia`, `getDisplayMedia` |
| `remote-url` | A string that is a URL (`https://...`, `//host/...`), such as a `Tone.Player` or `Tone.Sampler` source |
| `sample-file` | A string naming an audio file (`.mp3`, `.wav`, `.ogg`, ...): samples cannot be loaded offline |
| `no-tone` / `no-output` | The code never uses `Tone`, or nothing reaches the output (`.toDestination()`, `Tone.Destination`) |

Comments and string contents are ignored by the API checks. These checks explain early what cannot work offline; the sandbox is what keeps the page off the network (see [SECURITY.md](SECURITY.md#audio-renderer)). Wall-clock timers come back as `warnings` (code `wall-clock-timer`) without failing.

### Strudel

[Strudel](https://codeberg.org/uzu/strudel) is a live-coding pattern language (a JavaScript port of TidalCycles). It is AGPL-3.0-or-later, so it is never part of Void Server, its lockfiles, the client bundle or the Docker image: the owner installs it ([Installing Strudel](#installing-strudel)), and a guard test (`tests/unit/guards/no-strudel-bundled.test.js`) fails if any Strudel package or its build shows up in the repository or `client/dist`.

#### Code contract

The code is a Strudel program as the [Strudel REPL](https://strudel.cc) runs it: JavaScript with mini-notation strings, evaluated by Strudel's transpiler with the Strudel functions in scope.

```js
setcps(0.5)
$: note("c3 [e3 g3] a2 <f3 d3>").s("sawtooth").lpf(800).gain(0.5)
$: s("bd ~ sd bd").bank('kit').gain(0.8)
```

- The pattern heard is the last expression, the `$:` blocks, or the patterns marked with `.play()`. Code that produces none fails with "does not produce a pattern".
- The tempo starts at `setcps(n)` (cycles per second, default 0.5; `setcpm(n)` is cycles per minute) and follows the `cps` control over time, as the live player does: an event that carries `cps` (`.cps("<0.5 1>")`, `.cps(sine.range(.5, 1).segment(4))`) sets the tempo from its onset on, for every pattern. The render asks the pattern for one cycle at a time at the tempo in effect, and counts an event's seconds from the last change. A tempo that is not a positive number fails the render.
- The render plays every event that starts in the first `durationSec` seconds through Strudel's synth engine (superdough) on an offline audio context, so effects and releases can ring into the end. The length is `durationSec` from the request, else 30 s (up to 330). At most 100,000 events and 100,000 cycles fit in one render.
- Sounds: the built-in synths (`sine`, `sawtooth`, `square`, `triangle`, `supersaw`, `pulse`, the noises) and their effects. **Samples** come from `samples({ name: ... })` with an inline map whose values are `data:audio/...;base64,...` URLs or files in `data/audio/samples/` written as `'samples/<file>'` (letters, digits, `.`, `_`, `-`; upload them in [Audio › Samples](#samples)). Sample paths go in **single quotes**: Strudel reads double-quoted and backtick strings as mini-notation. The sample files a pattern uses travel with the page, at most 32 MiB in all. Sample banks by URL (`samples('github:...')`, `https://...`), General MIDI soundfonts (`gm_*`), Csound and custom AudioWorklets are not available.
- `Math.random` is seeded with the Tone.js render's seed and Strudel's own randomness is deterministic, so the same code gives the same audio. When several voices overlap, the browser's mixer can sum them in a different order from run to run: samples can differ in the last bits of a float (around 1e-7), occasionally one step of the 16-bit WAV.
- Mouse and keyboard input (`mousex`, `keyDown`) stay at rest; MIDI, OSC, MQTT and serial outputs do not reach the audio.

#### Samples

**Audio › Samples** (`/audio/samples`) keeps the sample files Strudel tracks can use, in `data/audio/samples/` ([DATA.md](DATA.md#audio-samples-dataaudiosamples)). It lists each file with its type, size and the tracks whose code names it (with links), plays it, copies the line that loads it (`samples({ kick: 'samples/kick.wav' })`) and deletes it. The Strudel track editor links to it. Tracks shared with peers take their sample files along ([FEDERATION.md](FEDERATION.md#sample-files)).

- **Upload**: one or more files at a time. The name is the file's own, made to fit the rule (`My Kick (1).WAV` becomes `My-Kick-1.wav`): letters, digits, `.`, `_`, `-`, starting with a letter or digit, at most 127 characters, ending in `.wav`, `.mp3`, `.ogg`, `.oga`, `.opus`, `.flac`, `.m4a`, `.aac` or `.webm`. That is the rule the checks use for `'samples/<file>'`, so every uploaded file can be used. Each file is at most 16 MiB (all the files one track uses travel with its page, at most 32 MiB together).
- **Type sniffing**: the server reads the file's first bytes, never its name or the declared type, skipping an ID3 tag: WAV (`RIFF`/`WAVE`), MP3 (an MPEG frame), Ogg (Vorbis and Opus), FLAC, MP4 audio (`ftyp` with an audio brand such as `M4A `, `mp42` or `isom`; not HEIC or AVIF images), AAC (ADTS) or WebM. Anything else is refused (415), and so is a file whose extension is not its type's (`.wav` holding Ogg audio: name it `.ogg`, `.oga` or `.opus`).
- **No replacing**: an upload under a name that exists, in any case (`KICK.wav` when `Kick.wav` is there), is refused (409). A changed file under the same name would change every track that uses it without a trace; delete the file first when that is what you want.
- **Delete**: asks first. When tracks use the file, the question names them and says they will fail their checks with `sample-missing` until a file of that name is back; the server refuses the delete (409, with the tracks) unless it is confirmed (`?force=true`). Usage is matched without case, since on a case-insensitive disk (macOS) `'samples/kick.wav'` plays `Kick.wav`; listening and deleting take the exact name.
- **API** (owner only): `GET /api/audio/samples` -> `{ samples: [{ name, ref, size, modifiedAt, type, contentType, usable, problem, usedBy: [{ id, mood }] }], limits: { maxFileBytes, extensions } }`; `PUT /api/audio/samples/:name` with the file as the body -> 201 `{ sample }`; `GET /api/audio/samples/:name` the file; `DELETE /api/audio/samples/:name[?force=true]` -> `{ name, usedBy }`. `usable` is false, with `problem` saying why, for a file copied in by hand whose name or content does not fit.

#### Checks before rendering

`POST /api/audio/render/check` with `engine: 'strudel'` runs these, as does a Strudel render and the live player. Problems answer 422 like the Tone.js checks:

| Code | Cause |
|------|-------|
| `syntax` | The code does not parse as JavaScript |
| `network`, `dynamic-import`, `worker` | As for Tone.js |
| `sample-bank` | `samples(...)` with anything but an inline map; `fetchSampleMap`, `registerSamplesPrefix`, `registerSampleSource`, `loadBuffer`, `tables` |
| `remote-url` | A string that is a URL, or a `github:`/`shabda:` bank |
| `sample-quotes` | A sample file or inline audio in double quotes or backticks |
| `sample-missing` | `'samples/<file>'` names a file that is not in `data/audio/samples/` (upload it in **Audio › Samples**) |
| `sample-file` | Any other string naming an audio file |
| `soundfont` | A General MIDI soundfont (`gm_...`) |
| `worklet`, `csound` | Custom AudioWorklets, Csound |
| `output` | `.midi()`, `.osc()`, `.mqtt()`, `.serial()` |
| `speech` | `speak` |
| `input-device` | `getAudioDevices`, `getUserMedia`, `getDisplayMedia` |

Warnings: `wall-clock-timer` (`setTimeout`/`setInterval`) and `interactive` (mouse and keyboard input).

#### Installing Strudel

**Settings › AI › Software › Audio engines › Strudel** installs it, in Docker too (the files go into the data directory, not the image). The install fetches one file from the npm registry, `https://registry.npmjs.org/@strudel/web/-/web-1.4.0.tgz`, checks its SHA-512 integrity against the value pinned in `server/lib/audio-render/strudel/release.js` and each extracted file against a pinned SHA-256, and writes `data/vendor/strudel/1.4.0/` ([DATA.md](DATA.md#audio-engines-datavendor)): the self-contained browser build (`strudel.js`, from the package's `dist/index.js`, which bundles `@strudel/core`, `mini`, `tonal`, `transpiler`, `webaudio` and `superdough`), its `LICENSE`, `package.json`, `SOURCE.txt` with the upstream source URL and `install.json`. Nothing is run while installing. **Remove** deletes `data/vendor/strudel/`; tracks stay in the library.

Each render and each live preview reads the build and checks its SHA-256 again. A missing or changed file shows as **Damaged** and a build of another version (after an update of Void Server) as **Other version**: Strudel is then unavailable until it is installed again. The page shows the license and a link to the source wherever Strudel is offered.

The live player gets the build from `GET /api/audio/engines/strudel/build` and the checked code's sample files from `POST /api/audio/engines/strudel/preview`, and plays the pattern in the sandboxed player frame (no network, the render's seed); it plays the first `durationSec` seconds, as a render would.

### SuperCollider

[SuperCollider](https://github.com/supercollider/supercollider) is a synthesis language (`sclang`) and server (`scsynth`). It is GPL-3.0 and a separate program, and `sclang` can run shell commands and touch files, so by default every render runs in a throwaway Docker container built from `docker/supercollider/` ([ADR 0015](decisions/0015-audio-engines.md); the boundary is in [SECURITY.md](SECURITY.md#supercollider-engine)). There is no live preview: save the track and **Render to WAV** to hear it.

#### Code contract

The code is SuperCollider language code that **ends with** the piece: a `Score`, an `Array` of timed OSC messages (`[time, [command, ...]]`, as `Score` takes them), or a `Pattern` (turned into a score with `.asScore(duration)`). It is compiled with `String.compile` and evaluated once, before synthesis starts; then `scsynth` renders the score in non-real-time mode.

```supercollider
SynthDef(\pluck, { |out = 0, freq = 220, amp = 0.2|
  var env = EnvGen.kr(Env.perc(0.005, 1.5), doneAction: 2);
  var sig = Pluck.ar(WhiteNoise.ar(0.5), Impulse.kr(0), 0.05, freq.reciprocal, 3, 0.4);
  Out.ar(out, Pan2.ar(sig * env * amp, Rand(-0.5, 0.5)));
}).add;
Pbind(\instrument, \pluck, \degree, Pseq([0, 2, 4, 7, 4, 2], inf), \octave, 4, \dur, 0.25, \amp, 0.5)
```

```supercollider
SynthDef(\tone, { |freq = 440, dur = 1| Out.ar(0, SinOsc.ar(freq) * EnvGen.kr(Env.sine(dur), doneAction: 2) * 0.2 ! 2) }).add;
Score([
  [0.0, [\s_new, \tone, 1000, 0, 0, \freq, 330, \dur, 2]],
  [1.0, [\s_new, \tone, 1001, 0, 0, \freq, 495, \dur, 2]]
])
```

- `~duration`, `~sampleRate` and `~channels` are set before the code runs. The length is `durationSec` from the request, else 30 s (up to 330).
- SynthDefs the code defines with `.add` are sent to the server at time 0, together with `\default` (the instrument a Pattern uses when it names none). Buffers are filled from the score (`[\b_alloc, ...]` with `[\b_setn, ...]` or `[\b_gen, ...]`): there are no sound files.
- Score times start at 0; an entry before 0 fails the render. Entries that start after the end are dropped with an `events-after-end` warning, and the render stops at `durationSec` whatever the score says.
- The language and the synthesis server are seeded (`thisThread.randSeed` and a `RandSeed` synth before the piece), so the same code gives the same samples **from the same image build**. A rebuilt image, a newer Void Server that pins another SuperCollider or Debian package, or native mode with another SuperCollider version can give different samples for the same code.
- Syntax errors and runtime errors in the code come back with their line (and column, when `sclang` gives one) in the code. Failures inside `scsynth` that do not stop the render (for example a missing SynthDef) become a `script-error` issue of the result.

#### Checks before rendering

`POST /api/audio/render/check` with `engine: 'supercollider'` runs these, as does a SuperCollider render, before anything runs. Comments, strings and symbols are blanked first. Problems answer 422 like the other engines:

| Code | Cause |
|------|-------|
| `syntax` | Unbalanced brackets, an unclosed string, symbol or comment (with line and column) |
| `empty` | Nothing but comments |
| `shell` | `unixCmd` and its variants, `systemCmd`, `runInTerminal`, `Pipe`, `setenv` |
| `file` | `File`, `PathName`, `SoundFile`, `.load`, `loadRelative`, `executeFile`, archives |
| `sample-file` | `Buffer.read` and its variants, `b_allocRead`/`b_read`/`b_write`, `DiskIn`/`DiskOut`; also a string naming a sound file |
| `network` | `NetAddr`, `OSCFunc`/`OSCdef`, `sendMsg`/`sendBundle`, `HTTP*` |
| `input-device` | MIDI, HID, `SerialPort`, `SoundIn` |
| `realtime` | `.boot`, `.play`, `.sync`, `Synth(...)`: there is no running server, the piece is a score |
| `remote-url` | A string that is a URL |

Warnings: `wall-clock` (routines, `.wait`, clocks: they run while the score is built, not on its timeline) and `gui` (windows, plots, scopes). A render can add `events-after-end` and `short-render` (`scsynth` stopped early; the rest is silence) to the track's `render.warnings`. The checks explain early what cannot work; the sandbox is the boundary.

#### Installing SuperCollider

**Settings › AI › Software › Audio engines › SuperCollider** has **Build image**: `docker build --pull` of `docker/supercollider/` as `void-supercollider:local`, with its output streamed to the page. The image is `debian:trixie-slim` pinned by digest, with the Debian `supercollider-language`, `supercollider-server` and `supercollider-common` packages pinned to one version (3.13.0) and nothing else of note; nothing is fetched at render time. The image carries a label with a hash of the files in `docker/supercollider/`: after an update that changes them, the engine shows **Other version** until you build again (**Build again** rebuilds it from scratch, without the build cache). **Remove** deletes the image; tracks stay in the library. It needs Docker on the host, so it is not offered while Void Server itself runs in Docker (use native mode on a host that has SuperCollider, or run the server natively).

#### Native mode

On a host without Docker, the same card can switch SuperCollider to **Native**, which runs the owner's installed `sclang` and `scsynth` (found on `PATH`, in `/Applications/SuperCollider.app` on macOS, or at paths you give) as the Void Server user. Code then runs **with the server's own permissions**: it can read and write your files and reach the network, and the checks above are only an early warning. Switching asks for confirmation, and the page keeps the warning in view. Native mode only runs code you wrote or changed: tracks you created, and tracks whose code you changed and saved in the editor. Code from a peer (even approved) or written by an AI is refused with 403 while it is still the code that arrived: saving it unchanged is not enough, because the checks cannot see SuperCollider code that builds its calls at run time. Paths you give must be absolute, name an executable called `sclang` or `scsynth`, and answer `-v` with that name and a version, as SuperCollider's programs do; the programs get only `PATH`, `HOME`, `LANG` and `QT_QPA_PLATFORM` from the server's environment. A render that runs out of time has its whole process group killed. The setting is `data/audio/supercollider.json` ([DATA.md](DATA.md#supercollider-settings)); switching back to **Docker sandbox** turns native mode off. Native mode is not offered on Windows.

### Checks of the result

After a render, `server/lib/audio-render/checks.js` checks the float samples (before they are quantised to 16-bit) and returns `{ ok, issues: [{ code, message }], stats }`. `ok` is true when there are no issues.

| Issue | When |
|-------|------|
| `silent` | Nothing rises above -60 dBFS |
| `mostly-silent` | More than half of the 50 ms windows are under -60 dBFS (RMS) |
| `leading-silence` / `trailing-silence` | More than 2 s before the first or after the last sample above -60 dBFS |
| `clipping` | More than 0.1% of samples are at or past full scale (|x| ≥ 0.999); the WAV clips them |
| `dc-offset` | A channel's mean is further than 0.01 from zero |
| `invalid-samples` | NaN or infinite samples (written as 0) |
| `script-error` | The code raised an error during the render that did not stop it (an unhandled rejection, a failing callback) |

`stats`: `durationSec`, `sampleRate`, `channels`, `peakDbfs`, `rmsDbfs`, `loudnessDb` (BS.1770-style gating over 400 ms blocks, without the K-weighting filter: a LUFS-like estimate), `clippedFraction`, `dcOffset`, `silentFraction`, `leadingSilenceSec`, `trailingSilenceSec`, `nonFiniteSamples`. Levels are `null` for silence.

### Routes

Owner only, part of the **Audio** feature. Not mounted on a bootstrap node.

| Route | Response |
|-------|----------|
| `POST /api/audio/render/check` | Body `{ code, engine?, durationSec?, sampleRate?, channels? }`. `{ success, ok: true, engine, warnings, options }` with the options a render would use; 422 for code problems, 400 for bad input or an unknown engine |
| `POST /api/audio/library/:trackId/render` | Body `{ durationSec?, sampleRate?, channels? }`. `202 { success, trackId, engine, status: 'queued', options }` with the track's engine; 503 when that engine is not installed here; 403 when native SuperCollider will not run this track's code |
| `GET /api/audio/library/:trackId/render` | `{ success, job }`: the queued, running or failed render (`status`, `progress`, and `error`/`line` when failed), or `null` |
| `GET /api/audio/library/:trackId/audio` | The track's audio file (`<trackId>.wav`, or another format placed there by hand) |
| `POST /api/audio/library` | Body `{ code, engine?, mood? }`: a new track written by hand (`source: 'manual'`), `201 { success, track }` |
| `PUT /api/audio/library/:trackId/code` | Body `{ code, engine? }`: replace a track's code (and engine); 409 for a peer track waiting for review |
| `GET /api/audio/engines` | `{ success, engines }`, see [Engines](#engines) |
| `POST /api/audio/engines/:engineId/install` | Install an opt-in engine (Strudel; SuperCollider's sandbox image); progress lines as server-sent events. From this computer or with the admin token |
| `DELETE /api/audio/engines/:engineId` | Remove an installed opt-in engine. From this computer or with the admin token |
| `GET /api/audio/engines/:engineId/settings` | SuperCollider: `{ success, settings: { mode, sclang, scsynth, nativeSince }, engine }` |
| `PUT /api/audio/engines/:engineId/settings` | SuperCollider: body `{ mode?, sclang?, scsynth? }` (`mode` `docker` or `native`; paths absolute, to an existing file, or `null`/`''` to look on `PATH`), answers like `GET`. From this computer or with the admin token; audited |
| `GET /api/audio/engines/:engineId/build` | The installed, verified browser build (`text/javascript`, `X-Engine-Version`); 503 when it is not installed or damaged |
| `POST /api/audio/engines/:engineId/preview` | Body `{ code }`: `{ success, version, warnings, samples }` for the live player; 422 for code problems |

Options: `durationSec` above 0 and up to 330, `sampleRate` an integer from 22050 to 48000 (default 44100), `channels` 1 or 2 (default 2). Code is at most 200 KB; the check route takes a 1 MB JSON body. Before queueing, a render answers 400 for a bad id or options, 404 when the track or its code is missing, 422 for code problems, 409 when the track is already queued or rendering or came from a peer and still waits for your approval ([FEDERATION.md](FEDERATION.md#sharing-audio)), and 429 when three renders are queued or running. One render runs at a time. Loading the code is bounded at 30 s and the render at 10 minutes; a runtime error fails the job with the line in the code.

The WAV is written to a temporary file in the library directory and renamed over `<trackId>.wav`, so a failed render leaves the previous audio in place. The track metadata gets a `render` record ([DATA.md](DATA.md#rendered-audio)). Progress goes to owner sockets as `audio-render:progress`: the job on every status change and at most every 250 ms while rendering, then `{ trackId, status: 'done', progress: 1, render }` or the failed job.

```bash
curl -s -X POST http://localhost:4420/api/audio/render/check \
  -H "Authorization: Bearer $(cat data/.owner-key)" -H 'Content-Type: application/json' \
  -d '{"code":"const s = new Tone.Synth().toDestination()\ns.triggerAttackRelease(\"C4\", \"8n\", 0)","durationSec":2}'
```

**Audio › Library** has **New track** and, on a track's page, **Edit** next to its code: pick the engine, write the code, **Check** it, play it (Tone.js and Strudel), and save. The track page shows the engine and has **Render to WAV** with progress, the check result and its issues, a player for the WAV (fetched with the owner credential into an object URL), and the Analysis panel, which reads the rendered file.
