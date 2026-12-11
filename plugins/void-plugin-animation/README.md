# void-plugin-animation

A workspace for generative animation. Pick a **content skill**, tweak its params, seed and variation
profile, preview one frame, render a video with the core renderer ([docs/MEDIA.md](../../docs/MEDIA.md#renderer)),
then review it: approve, reject, delete, or export an approved video to IPFS.

Capabilities: `media` (the renderer and its quality gates) and `ipfs` (pinning). Everything is
owner-only under `/api/animation`; the page is **Animation** in the sidebar.

## Using it

1. **Skill**: choose a kit. Its technique guide is under *Technique guide*.
2. **Params**: drag the sliders, or set a **seed** and a **profile** and press **Vary** to derive all
   params from them. The same skill, seed and profile always give the same params.
3. **Preview frame** renders one PNG at 1 s and runs the frame check (black, blank, low contrast).
4. **Render video** starts a job (MP4, WebM or GIF; default 480×270, 30 fps, 4 s). The creation
   appears in the list with its progress, then its quality score and flash-safety badge.
5. **Approve** is only possible when the video passed the flash check. **Export to IPFS** pins an
   approved video and shows its CID; when IPFS is off or unreachable the button says why.
6. **Delete** removes the creation and its render (an IPFS pin stays pinned).

### Importing HTML

The *Import HTML* tab takes a self-contained page with exactly one `<canvas>` and inline classic
scripts. It is converted into the renderer's `canvas` kind when the scripts define either:

- `function render(ctx, info)` (the renderer's own contract: `info = { width, height, t, frame, fps, seed, random }`), or
- `function draw(t)` (or `const draw = (t) => ...`) with `t` in **seconds**; a `render` that calls `draw(info.t)` is added.

A short prelude switches off the page's own `requestAnimationFrame` loop (frames come from
`render`), keeps the canvas at the render size (assignments to `canvas.width`/`height` are ignored)
and makes `getElementById`/`querySelector('#id')` for the canvas's id return the render canvas. The
canvas's `width`/`height` attributes become the render size (480×270 without them).

Refused, with every reason listed: anything that loads from elsewhere (`src`/`href`, `<link>`,
`<img>`, `<iframe>`, CSS `url()`/`@import`, module scripts, `fetch`, XHR, sockets, `sendBeacon`,
dynamic `import()`, workers, `.src =`), `eval`/`new Function`, `document.write`, browser storage, a
second canvas, and setup that waits for `load`/`DOMContentLoaded` (put it at the top level).

## Writing a skill

A skill is a folder `skills/<id>/` with three files:

```
skills/my-skill/
├── skill.json      # metadata, params, assets
├── SKILL.md        # technique guidance shown in the UI
└── example.js      # or example.glsl: the code that is rendered
```

### skill.json

```json
{
  "id": "my-skill",
  "name": "My skill",
  "kind": "canvas",
  "version": "1.0.0",
  "description": "One or two sentences on what it draws.",
  "tags": ["texture", "loop"],
  "params": [
    { "name": "speed", "type": "float", "min": 0.05, "max": 0.6, "default": 0.2, "role": "speed", "label": "Drift speed", "step": 0.01 },
    { "name": "count", "type": "int", "min": 3, "max": 12, "default": 6, "role": "density" }
  ],
  "assets": ["prng@1"],
  "example": "example.js"
}
```

| Field | Rules |
|-------|-------|
| `id` | Lower-case letters, digits and `-`, 2-40 characters; must equal the folder name |
| `name` | 1-60 characters |
| `kind` | `glsl`, `canvas` or `three` (the renderer's kinds) |
| `version` | `x.y.z`; recorded on every creation |
| `description` | 1-300 characters |
| `tags` | At most 10 lower-case words |
| `params` | At most 16. `name` is an identifier (not `PARAMS`, `SEED`, `render`, `setup`, `main`, `mainImage` or a GLSL type/keyword); `type` is `float` or `int` (int bounds and default must be integers); `min` < `max`; `default` within them. Optional: `role` (`speed`, `density` or `size`, used by profiles), `label` (UI, at most 40 characters), `step` (slider step and variation grid) |
| `assets` | `id@N` refs from `assets/`, in the skill's language (GLSL for `glsl`, JavaScript for `canvas`/`three`). Every `@use` in the example must be listed |
| `example` | A file name in the folder ending in `.glsl` (glsl) or `.js` |

Unknown fields are errors. A skill with any problem is skipped and listed (with every problem) by
`GET /api/animation/status` and on the page; the others still load.

### How params reach the code

- **canvas / three**: the first line is `const PARAMS = Object.freeze({ speed: 0.2, count: 6 })`. Read
  `PARAMS.speed`. Use `info.seed` (or `createPrng(seed)` from `prng@1`) for the layout.
- **glsl**: after any `#version` line, each param is a const: `const float speed = 0.2;`,
  `const int count = 6;`, plus `const float SEED` (the seed modulo 65536). Use them as plain names.

Errors the renderer reports (syntax, runtime, shader compile) are mapped back: the message and `line`
point at your example, an asset (`origin: "noise@1"`), or the generated prelude.

### Quality

Every video runs through the quality gates. Aim for a score of at least 70 and a pass on the flash
check (approval requires it): move slowly, keep brightness changes broad, use a few hues, avoid
near-white or near-black frames, and make sure something visibly moves (an almost-still image is
penalised). `tests/e2e-render.test.js` renders every shipped skill and checks this.

### Variation profiles

`POST /api/animation/vary { skillId, seed, profile }` picks every param from a PRNG seeded by the
skill id, profile and seed. A profile narrows the range of params with a matching role (fractions of
`min..max`):

| Profile | speed | density | size |
|---------|-------|---------|------|
| `balanced` | whole range | whole range | whole range |
| `calm` | 0-0.3 | 0.15-0.55 | whole range |
| `lively` | 0.65-1 | 0.4-0.85 | whole range |
| `dense` | whole range | 0.7-1 | 0-0.4 |
| `sparse` | whole range | 0-0.3 | 0.6-1 |

Params without a role always use their whole range. Values are snapped to integers or to `step`.

## Code assets

Reusable code lives in `assets/<id>@<N>.glsl` or `assets/<id>@<N>.js`:

```glsl
// @asset noise@1
// 2D hash, value noise, gradient noise and five-octave fbm for GLSL ES 1.00 and 3.00.
float vnoise(vec2 p) { ... }
```

- Line 1 is the header `// @asset id@N` matching the file name; line 2 is a one-line description.
- Code pulls an asset in with a line `// @use id@N`. It is replaced by the asset's source; each
  asset is included once (later uses of the same ref are dropped), nested uses are expanded first,
  cycles and nesting deeper than 4 are errors (422), and an unknown id or version is a 422 that lists
  the versions that exist.
- **Published versions never change.** Each file's sha256 is in `assets/assets.lock.json`; a file
  that differs from its entry, or has none, is refused at load and fails the unit tests. To change an
  asset, add `id@N+1` next to it and lock it:

  ```bash
  node plugins/void-plugin-animation/server/assets.js --lock   # adds entries for new files only
  ```

Shipped assets:

| Asset | Language | Provides |
|-------|----------|----------|
| `noise@1` | GLSL | `noiseHash`, `vnoise` (value noise), `gnoise` (gradient noise), `fbm` (five octaves) |
| `palette@1` | GLSL | `palette(t, a, b, c, d)` cosine palettes, `paletteSea`, `paletteDusk` |
| `prng@1` | JS | `createPrng(seed)` → `{ next, range, int, pick, gaussian }` (mulberry32) |
| `easing@1` | JS | `easing.{ linear, inQuad, outQuad, inOutQuad, inOutCubic, inOutSine, pingPong }`, `loopPhase(t, period)` |

## Data

Creations are `data/void-plugin-animation/creations/<id>.json` (see [docs/DATA.md](../../docs/DATA.md#animation-workspace-datavoid-plugin-animation));
videos stay in `data/media/renders/`.

## Tests

`npm run test:unit` runs `plugins/void-plugin-animation/tests/`: skill validation, the asset resolver
and lockfile, variation determinism and bounds, composition, the creations status machine, HTML
import, the routes (with the owner guard) and an end-to-end render of every skill (skipped without
Chrome; the video part is skipped without ffmpeg).
