# Media

Two parts: the [quality gates](#quality-gates) check rendered video and animation, and the [renderer](#renderer) turns generative code into MP4, WebM, GIF or PNG (and runs the quality gates on every video it makes).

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

```bash
curl -s -X POST http://localhost:4401/api/media/quality/video \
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
curl -s -X POST http://localhost:4401/api/media/renders \
  -H "Authorization: Bearer $(cat data/.owner-key)" -H 'Content-Type: application/json' \
  -d '{"kind":"glsl","code":"void mainImage(out vec4 c, in vec2 p) { c = vec4(p / iResolution.xy, 0.5 + 0.5 * sin(iTime), 1.0); }","width":640,"height":360,"fps":30,"durationSec":4,"format":"mp4"}'
```

The **Renders** page (`/renders`) has a form with an example per kind, the job list with progress, a player for the selected render (fetched with the owner credential into an object URL), its quality score, flash-safety badge and issues, and delete.
