# void-plugin-animation

A workspace for generative animation. Pick a **content skill**, tweak its params, seed and variation
profile, preview one frame, render a video with the core renderer ([docs/MEDIA.md](../../docs/MEDIA.md#renderer)),
then review it: approve, reject, delete, or export an approved video to IPFS.

Capabilities: `media` (the renderer, its quality gates and media analysis), `ipfs` (pinning), `ai`
(the coder model of the [AI review](#ai-review)) and `broadcast` (review progress). Everything is
owner-only under `/api/animation`; the page is **Animation** in the sidebar.

## Using it

1. **Skill**: choose a kit. Its technique guide is under *Technique guide*.
2. **Params**: drag the sliders, or set a **seed** and a **profile** and press **Vary** to derive all
   params from them. The same skill, seed and profile always give the same params.
3. **Example code** (optional) opens the skill's example in an editor: change it before previewing or
   rendering. The edit is composed like the original (params, seed and `// @use` assets filled in) and
   kept until you pick another skill; **Restore the skill's example** undoes it. A creation made from an
   edited example records `exampleEdited: true`. **Composed code** shows the code the renderer will run
   for the current skill, params, seed and example (`POST /api/animation/compose`), with a Copy button.
4. **Preview frame** renders one PNG at 1 s and runs the frame check (black, blank, low contrast).
5. **Render video** starts a job (MP4, WebM or GIF; default 480×270, 30 fps, 4 s). The creation
   appears in the list with its progress, then its quality score and flash-safety badge.
6. **Approve** is only possible when the video passed the flash check. **Export to IPFS** pins an
   approved video and shows its CID; when IPFS is off or unreachable the button says why.
7. **Delete** removes the creation and its render (an IPFS pin stays pinned).
8. **AI review** (optional) has a vision model check the render and a coder model revise it; see below.

## AI review

**AI review** on a rendered (or rejected) creation opens a small form: a **brief** (what it should
look like, at most 600 characters), how many **revisions** at most (1-4, default 2), the **reviewer**
(a preset with vision; *Automatic* takes the chat preset when it can see, else the first one that can)
and the **coder** (default: the chat preset). Then it runs as a background job:

1. **Review.** Six frames of the current render, with a summary of its soundtrack, go to the reviewer
   through the core [media analysis](../../docs/MEDIA.md#analysis) with a question built from the
   brief, the skill's description, its **checklist** (below) and the render's quality checks. The
   reviewer must answer with JSON: `{ "pass", "summary", "issues": [], "fixes": [] }`. The answer is
   parsed with the fenced-JSON helper and checked (anything else fails the review). A render that is
   not flash safe never passes, whatever the model says.
2. **Revise.** On a fail, the coder gets the code the renderer ran, the brief, the skill's guide
   (SKILL.md) and the renderer contract, with the reviewer's notes (and the last render error, if
   any) as untrusted input, and must reply with the whole revised code in one fenced block.
3. **Render** the revision with the same size, frame rate, duration, format and seed, and review it
   again. A revision that does not render (no code in the reply, a code error, a failed job) is kept as
   a failed version and the next revision sees its error.

It stops at the first pass (**AI review passed**) or when the revisions are used up (**Still failing
after N round(s)**). Every version is listed under the creation with its verdict, issues and fixes, and
can be played. The version **offered for approval** is the latest one that rendered flash safe; the
review never approves, rejects or exports anything: that stays your click. While a review runs,
Approve, Reject and Export wait (409); **Cancel review** stops it and cancels a revision that is still
rendering. Progress arrives over the owner socket as `animation:review:progress`
(`{ creationId, status, stage, round }`). A review left running by a server restart shows as
*interrupted*.

| Route | Body | Response |
|-------|------|----------|
| `GET /api/animation/review/presets` | | `{ vision: [{ id, name, chat }], coder: [{ id, name, vision, chat }] }` |
| `POST /api/animation/creations/:id/review` | `{ rounds?, brief?, reviewPreset?, coderPreset? }` | `202 { creation }`; 400 bad options, 404, 409 (not rendered, already running, no vision preset, made before reviews kept code), 422 unknown preset |
| `POST /api/animation/creations/:id/review/cancel` | | `{ creation }`; 409 when none runs, including one that finished before the cancel took effect |
| `GET /api/animation/creations/:id/file?version=n` | | The render of version `n` |

Starting and cancelling are audited (`plugin.animation.creation.review.start` with the rounds and
preset ids, `.review.cancel`).

**Checklist.** A skill's SKILL.md may end with a `## Checklist` bullet list (at most 12 items of at
most 200 characters): what the reviewer checks besides the brief. Skills without one, and imported
sketches, get a general list (visible motion, no blank or broken frames, readable colour without harsh
flashing, matches the brief).

**Trying it without a model.** `VOID_ANIMATION_FAKE_REVIEW=1` (unset by default) swaps the reviewer
and the coder for `support/fake-review.js`: the reviewer fails every other review and the coder returns
the code with a comment added. The server logs a warning and the page shows a **Test AI** banner. It is
for browser checks on a throwaway server; never set it on a real install.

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
├── SKILL.md        # technique guidance shown in the UI (optional "## Checklist" for the AI review)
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

Creations are `data/void-plugin-animation/creations/<id>.json`, with the code of each version beside
it as `<id>.v<n>.code` (see [docs/DATA.md](../../docs/DATA.md#animation-workspace-datavoid-plugin-animation));
videos stay in `data/media/renders/`.

## Tests

`npm run test:unit` runs `plugins/void-plugin-animation/tests/`: skill validation, the asset resolver
and lockfile, variation determinism and bounds, composition, the creations status machine and versions, HTML
import, the review prompts and verdict checks, the review job (with fake media and a fake coder),
the routes (with the owner guard and the test seam) and an end-to-end render of every skill (skipped without
Chrome; the video part is skipped without ffmpeg).
