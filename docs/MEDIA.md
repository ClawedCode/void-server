# Media Quality Gates

`server/lib/media-quality/` checks rendered video and animation output before anyone has to watch it: photosensitive flashing, black or blank output, frozen or low-contrast animation, a 0-100 quality score, contact sheets and static checks for GLSL shaders. It has no npm dependencies. Frames are raw RGB24 buffers (`{ width, height, data }`, `width * height * 3` bytes, row by row); videos are decoded through `server/services/ffmpeg-service.js` into 160x160 frames streamed from ffmpeg's stdout.

```js
const quality = require('./server/lib/media-quality')

const flash = await quality.analyzeVideoFlashSafety('data/renders/intro.mp4')
if (!flash.passed) console.log(`⚠️ Flashing in ${flash.worstWindow.startSec}s-${flash.worstWindow.endSec}s`)
```

## Checks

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
| `checkGlslSource(source)` | `{ ok, issues: [{ code, severity, message, line? }] }` |
| `probeVideo(path)`, `sampleVideoFrames(path, { samples = 12 })`, `analyzeVideo(path)` | Size, frame rate and duration; evenly spaced frames; `{ flash, score, sequence }` |

Errors about the file itself (unreadable, not a video, under 2 frames) carry `code: 'MEDIA_DECODE_FAILED'` and name the file without its directory.

### Photosensitive flashing

Follows the WCAG 2.3.1 general-flash and red-flash thresholds. Each frame is split into an 8x8 grid; per cell the analyzer tracks the mean relative luminance (sRGB linearised, weights 0.2126 / 0.7152 / 0.0722) and a red measure (mean of `max(0, R - G - B) * 320` in linear light).

- A **transition** is a swing between alternating extremes. Extremes are tracked, so a slow ramp that crosses the threshold over several frames still counts.
- **General flash:** luminance changes by at least 0.1 and the darker state is below 0.8.
- **Red flash:** the red measure changes by more than 20 and one of the two states is saturated red (`R / (R + G + B) >= 0.8` in at least half the cell's pixels).
- Two opposing transitions make one flash. A half-open 1-second window fails when cells covering at least 25% of the frame each show more than 3 flashes in it.
- With `loop: true` the first second is replayed after the end so the loop seam is checked too. Only per-cell summaries are kept, never raw frames.

`maxFlashesPerSecond` is the highest rate in any single cell, so it can exceed 3 while the check passes (a small flashing area).

### Frame sequences

| Code | When |
|------|------|
| `black_screen` | The first frame, or more than half the frames, are near-black (99% of pixels below luma 24) |
| `blank_screen` | Likewise white (10th percentile above 235) or a single flat colour |
| `low_contrast` | The median frame's 10th-to-99th percentile luma range is under 32 |
| `static_animation` | With `requireMotion`: fewer than 2 frame steps change visibly, or no pixel ever moves by 3 levels or more |
| `loop_seam` | With `requireLoopClosure`: first and last frames differ by a mean above 1 level or in more than 1% of pixels |

Each issue's message says what to change.

### Quality score

`scoreFrames` measures the black/white frame ratio, the frozen ratio between consecutive samples, hue diversity, saturation, average motion, the brightness range and the mean luminance. `computeQualityScore` starts at 100, subtracts penalties and adds small bonuses, then clamps to 0-100:

| Penalty | Points |
|---------|--------|
| Black or white frames: over 50% / over 20% / any | -80 / -40 / -15 |
| Frozen samples: over 80% / over 50% (otherwise: motion under 1 level) | -50 / -25 (-10) |
| Hue diversity under 2 / under 4 | -20 / -10 |
| Saturation under 0.08 (near greyscale) | -15 |
| Mean luminance under 30 (dim) or over 220 (washed out) | -10 |

Bonuses of +5 each: hue diversity of 8 or more, average motion between 2 and 40 levels, and a brightness range of 120 or more.

### GLSL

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

## HTTP API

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
