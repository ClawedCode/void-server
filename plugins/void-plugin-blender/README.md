# void-plugin-blender

A headless Blender studio. It renders a few bundled procedural scenes with the Blender already installed on this machine, as a PNG still or a short MP4, and runs every result through the media quality gates. It never installs Blender: when Blender is missing, the page says so and how to fix it.

## Scenes

The scenes are built in Python from primitives by the bundled [`blender/studio.py`](blender/studio.py). The parameters each scene takes are listed in [`blender/schema.json`](blender/schema.json).

| Scene | What it is | Its own parameters |
|-------|------------|--------------------|
| `character` | A small character made of primitives on a five-bone armature (root, body, head, two arms). It does an idle bob or a wave, using keyframed bones, and can turn on a turntable. | `action` (`idle`, `wave`), `turntable` |
| `bounce` | A primitive bouncing on the floor with squash and stretch, as a seamless loop. | `shape` (`sphere`, `cube`, `cone`, `torus`, `monkey`), `bounces` (1-4 per loop), `squash` (0-0.6) |
| `title` | Extruded, bevelled title text that sways, spins or rises into view. | `text` (1-40 printable ASCII characters), `extrude` (0-0.5), `motion` (`sway`, `spin`, `rise`) |

Every scene also takes these:

| Parameter | Range |
|-----------|-------|
| `output` | `png` (one frame, at `atSec`) or `mp4` |
| `width`, `height` | 64-1920 px each, and at most 1920 × 1080 pixels in total |
| `fps` | 6-30 |
| `durationSec` | 1-10 |
| `atSec` | 0 to `durationSec` |
| `look` | `toon` or `flat` |
| `shades` | 2-5 |
| `outlineWidth` | 0-5 (0 means no outline) |
| `baseColor`, `accentColor`, `backgroundColor`, `outlineColor` | `#rrggbb` |

**Toon look.** The `toon` look renders with EEVEE. A Diffuse BSDF feeds Shader to RGB, then a constant colour ramp with `shades` bands, then an emission shader, so each surface shows flat bands of its own colour. Only the sun's light and shadow decide the bands: the camera sees the exact background colour, and the world adds just a dim ambient light. The `flat` look renders with Workbench (flat lighting, material colours). The studio also falls back to `flat` when this Blender has no EEVEE.

**Outlines.** Outlines use an inverted hull: each object gets a copy of its mesh, pushed out along the normals with its faces reversed. The copy has a back-face-culled material in the outline colour and casts no shadow. The camera is placed far enough back that the scene fits any aspect ratio.

**Video.** For an MP4, Blender writes a PNG frame sequence, and the server's ffmpeg encodes it to H.264 (`yuv420p`, `+faststart`). Without ffmpeg, only PNG stills are offered.

## Running Blender

The plugin looks for Blender in this order. It uses the first one it finds and asks it for its version (3.6 or newer is needed):

1. The path the owner set on the page (it must be an existing executable file).
2. `/Applications/Blender.app/Contents/MacOS/Blender` and `~/Applications/...` on macOS.
3. `blender` on each absolute `PATH` entry.
4. `/usr/bin`, `/usr/local/bin`, `/snap/bin` and `/opt/blender` on Linux.

Every render runs this command, with `execFile`, an argument array and no shell:

```
<blender> -b --factory-startup -noaudio --disable-autoexec --python-exit-code 1 --python <plugin>/blender/studio.py -- <data>/void-plugin-blender/work/<id>/job.json
```

- **Owner input stays in the job file.** Owner parameters are validated against `schema.json` by the server (types, ranges, allowed values; unknown fields are refused) and written to the job file. `studio.py` checks the file again against the same schema before it builds anything (`blender/validate.py`; NaN, duplicate keys and oversized files are refused too). Values are only ever used as numbers, colours and a text body. Nothing is evaluated as code, no `.blend` file is opened, and script auto-run stays off.
- **Limits.** Blender runs with an environment allowlist (no API keys, no `PYTHONPATH`) and temp files in the job's own work directory. A render has a 15-minute timeout and an 8 MiB output cap. A cancel, a timeout or an overflow kills Blender and every process it started.

## Jobs and quality gates

- **Queue.** One render runs at a time and at most 3 wait behind it (a 429 beyond that). At most 50 renders are kept (a 409 beyond that).
- **Statuses.** A render goes `queued` → `rendering` (with frame progress read from Blender's `Saved:` lines) → `encoding` (MP4 only) → `checking` → `done`. It can also end as `flagged`, `failed` or `cancelled`.
- **Checks.** Every file goes through `ctx.services.media.check`:
  - A PNG gets the frame checks. Their issues are shown with the still.
  - A video gets flash safety, the quality score and the sequence checks. A video that fails the flash check is `flagged` and is never served, and so is one whose check could not run. Delete it and render again with other settings.
- **Cancel.** Cancel takes a waiting render off the list, or kills a running Blender. A render left active by a restart is marked `failed` when the plugin loads.

## Routes

All routes are owner-only, under `/api/blender`.

| Route | What it does |
|-------|--------------|
| `GET /status` | `{ blender: { available, path, version, source, reason }, ffmpeg, settings }` |
| `PUT /settings` | `{ blenderPath }`: the absolute path of an executable file, or `null` to clear it |
| `GET /scenes` | The schema the form is built from |
| `GET /renders`, `GET /renders/:id` | Renders, newest first, with live `progress` while rendering |
| `POST /renders` | `{ scene, params }`. Answers 202 with the queued render; 400 for bad input, 503 without Blender (or without ffmpeg for MP4), 429 when the waiting list is full, 409 when 50 renders are kept |
| `GET /renders/:id/file` | The finished PNG or MP4 (`?download=1` to save it). A 409 for a render that is not done, a flagged video included |
| `POST /renders/:id/cancel` | Cancels a queued or running render |
| `DELETE /renders/:id` | Deletes a finished render and its file |

Socket events go to the owner as `blender:render` and carry `{ id, status, progress? }` only. Creating, cancelling and deleting renders and changing settings are audited as `plugin.blender.*`, with ids, scene, output and size (never the title text).

## Data

The plugin's data lives in `data/void-plugin-blender/`:

- `renders/<id>.json`: the request, status and results.
- `renders/<id>.png` or `renders/<id>.mp4`: the finished file.
- `settings.json`: the Blender path.
- `work/<id>/`: a render's work directory, removed after every run and on startup.

See [docs/DATA.md](../../docs/DATA.md#blender-plugin-datavoid-plugin-blender).

## Tests

The tests in `tests/` run without Blender: the runner, the argument list, detection, validation, jobs and routes all use a fake Blender behind the runner. `studio-real.test.js` uses the real Blender when one is found and skips otherwise. It checks that the Python validator decides every shared case in `tests/support/job-cases.json` the same way as the JS validator, that `studio.py` refuses bad job files, and that each scene renders a still (plus a short MP4 when ffmpeg is installed) through the plugin's routes.
