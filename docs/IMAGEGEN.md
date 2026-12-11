# Image Generation

void-server can generate images through a backend you choose: a Stable-Diffusion-WebUI-style HTTP API or a ComfyUI-style server on your own machine or LAN, or the OpenAI Images API. Set backends up in **Settings › Images**; generate and browse on the **Images** page. Plugins with the `imagegen` capability use the same backends, defaults and queue ([PLUGINS.md](PLUGINS.md#image-generation-imagegen-capability)).

The code lives in `server/services/imagegen/`: `params.js` (the shared validator), `adapters/` (one file per backend), `store.js` (the gallery), `service.js` (settings, health, the job queue) and `server/routes/imagegen.js`.

## Getting started

1. Open **Settings › Images**.
2. Switch on a generator and fill in how to reach it (below), optionally open **Default parameters**, then **Save**. The badge turns **Ready** when the backend answers.
3. Saving with a generator enabled turns the `imagegen` feature on (it is detected; see [Turning it on and off](#turning-it-on-and-off)), and **Images** appears in the sidebar.
4. On **Images**, pick a generator, write a prompt and **Generate**. The form only shows the parameters that generator supports; an empty field uses your default, then the generator's.

## Backends

| Id | Backend | Settings | Supports |
|----|---------|----------|----------|
| `http-sd` | Stable-Diffusion-WebUI-style HTTP API | `baseUrl` (e.g. `http://127.0.0.1:7860`), optional `model` (checkpoint override) | text-to-image, image-to-image (start image + strength), negative prompt, steps, guidance, seed, 1-4 images; sizes 64-2048 in steps of 8 |
| `comfy` | ComfyUI-style server | `baseUrl` (e.g. `http://127.0.0.1:8188`), `model` (checkpoint name for the built-in workflow), optional uploaded `workflow` | text-to-image, negative prompt, steps, guidance, seed, 1-4 images; sizes 64-2048 in steps of 64 |
| `openai-images` | OpenAI Images API | `model` (default `gpt-image-1`), `secretName` (default `OPENAI_API_KEY`) | text-to-image, 1-4 images, sizes 1024×1024, 1536×1024, 1024×1536 |

Every backend also has `enabled`, `timeoutMs` (per generation, 10 s to 30 min, default 5 min) and `defaults`.

- **http-sd** posts to `{baseUrl}/sdapi/v1/txt2img` (or `/img2img` with a start image) with base64 images in and out, and checks health with `GET /sdapi/v1/sd-models`. Seeds come back from the reply's `info`.
- **comfy** posts a workflow to `{baseUrl}/prompt`, polls `/history/{id}` every second, then fetches each output with `/view?filename=…&subfolder=…&type=…`. Health is `GET /system_stats`. Image-to-image is not offered.
- **openai-images** posts to `https://api.openai.com/v1/images/generations` and decodes `b64_json`. The key is read from the encrypted secrets store: save it in **Settings › General › Secrets** under the name in `secretName`. Health is `GET /v1/models/{model}`. Other models may accept other sizes; a size the model refuses comes back as a clear `rejected` error.

Base URLs must be `http://` or `https://` without a user name, password, query or fragment. Localhost and LAN addresses are allowed: these are your own machines.

### ComfyUI workflows

The built-in workflow is a plain text-to-image graph (checkpoint loader, positive and negative text encoders, empty latent, one KSampler with `euler`/`normal`, VAE decode, save). It needs `model`, the checkpoint file name as ComfyUI lists it.

To use your own graph, export it from ComfyUI in **API format** and upload it under **Upload workflow**. Mark the inputs void-server should fill with placeholders: a string value that is exactly one of these is replaced by the value, typed (numbers stay numbers):

| Placeholder | Value |
|-------------|-------|
| `"{{prompt}}"` | the prompt (required somewhere in the workflow) |
| `"{{negative}}"` | the negative prompt |
| `"{{seed}}"`, `"{{steps}}"`, `"{{cfg}}"` | seed, steps, guidance |
| `"{{width}}"`, `"{{height}}"`, `"{{count}}"` | size and batch size |
| `"{{model}}"` | the `model` setting |

```json
{ "6": { "class_type": "CLIPTextEncode", "inputs": { "text": "{{prompt}}", "clip": ["4", 1] } } }
```

Substitution walks the parsed JSON and replaces whole values, so prompt text is always data and never becomes JSON. A placeholder inside a longer string is left as it is. An upload is refused when it is not an object of nodes with `class_type` and `inputs`, is over 256 KiB, has no `{{prompt}}` or uses an unknown placeholder. Outputs of type `output` (SaveImage) are collected, or any image output when there are none, up to the requested count.

## Parameters and validation

Each adapter declares a `paramSpec`: the parameters it supports and their bounds (`{ type: 'int' | 'number', min, max, step, default, values? }`, `{ type: 'text', maxLength }`, `{ type: 'image' }`) plus, for OpenAI, a fixed `sizes` list. One validator (`params.js`) checks every request, from the page or a plugin:

- `prompt` is required, at most 4000 characters (also the negative prompt).
- Unknown parameters and parameters the chosen adapter does not support are refused by name.
- Numbers must be numbers, whole where the spec says so, within `min`-`max`, and sizes a multiple of the adapter's step (8 or 64) or one of its listed sizes. Fractional values (guidance, strength) snap to their step.
- `count` is 1-4.
- A missing or `-1` seed becomes a random one before the call, so every stored image records the seed that made it.
- `initImage` (http-sd only) is a base64 string, data URL or Buffer of a PNG, JPEG or WebP, checked by its magic bytes, at most 10 MiB. `strength` is only accepted with it.
- Missing values come from the owner's defaults, then the spec's. Defaults are validated against the spec when settings are saved.

## Jobs and progress

`POST /api/imagegen/generate` validates, queues and answers `202 { job }` at once. One job runs at a time; up to 3 wait; another request is a `429`. Each status change (`queued` with its position, `running`, `done`, `failed`) goes to owner sockets as `imagegen:job` with the job id, adapter, count, image ids and, on failure, `error` and `kind`. No prompt text is sent. The page also polls `GET /api/imagegen/jobs/:id` while a job is active. The last 50 finished jobs are kept in memory; a restart forgets them (the images stay).

Failures carry a `kind`: `auth` (HTTP 401/403), `rate-limit` (429), `upstream` (5xx, or the backend reported a failed run), `rejected` (other 4xx), `timeout`, `network` (unreachable), `bad-response` (not JSON, no images, not an image, too large) or `config` (no API key, no checkpoint). Messages name the backend and the HTTP status, never a credential, and are scrubbed of registered secrets. Auth failures never repeat the backend's reply.

## Storage

Images are stored exactly as the backend returned them, in `data/imagegen/images/<id>.<png|jpg|webp>`, with our own sidecar `<id>.json`. Nothing is re-encoded, and provenance data, EXIF and watermarks embedded by the backend are kept. Only PNG, JPEG and WebP (by magic bytes) up to 25 MiB are accepted; anything else fails the job. See [DATA.md](DATA.md#image-generation-dataimagegen) for the files.

## Turning it on and off

`imagegen` is an optional feature (Settings › Features). Unlike the others it is **off by default**: it is detected as on once the settings enable at least one generator, and an override in Settings › Features still wins. While it is off, generation, jobs and the gallery API answer 404 and the Images page shows a notice, but `GET`/`PUT /api/imagegen/config` and `GET /api/imagegen/adapters` stay reachable so a generator can be set up.

## API

All routes are owner-only.

| Route | Does |
|-------|------|
| `GET /api/imagegen/config` | `{ config: { version, defaultAdapter, adapters: { <id>: settings } } }` |
| `PUT /api/imagegen/config` | `{ defaultAdapter?, adapters?: { <id>: settings } }`; listed adapters are replaced, others kept. Audited |
| `GET /api/imagegen/adapters` | `{ adapters: [{ id, label, kind, paramSpec, sizes, enabled, defaults, health }], defaultAdapter }`; health (`{ ok, detail }` or `{ ok: false, error }`) only for enabled adapters, 4 s timeout, cached for 30 s (5 s when unhealthy) per adapter settings |
| `POST /api/imagegen/generate` | `{ adapter?, prompt, negativePrompt?, width?, height?, steps?, guidance?, seed?, count?, initImage?, strength? }` -> `202 { job }`; 400 invalid, 409 adapter not enabled, 429 queue full. Audited |
| `GET /api/imagegen/jobs/:id` | `{ job }` |
| `GET /api/imagegen/images?limit=` | `{ images }`: sidecars, newest first (default 60, at most 200) |
| `GET /api/imagegen/images/:id` | `{ image }` |
| `GET /api/imagegen/images/:id/file` | The bytes, with their sniffed type and `X-Content-Type-Options: nosniff` |
| `DELETE /api/imagegen/images/:id` | Removes the image and its sidecar. Audited |

`/api/imagegen/generate` takes JSON bodies up to 16 MB (for the start image) and `/api/imagegen/config` up to 1 MB (for a workflow); other core routes keep 100 kB.

## Adding a backend

An adapter is an object in `server/services/imagegen/adapters/`, listed in `adapters/index.js`:

```js
{
  id, label, kind,                // kind: 'self-hosted' or 'cloud'
  paramSpec, sizes?,              // what it supports (see above)
  validateConfig(raw),            // settings -> normalized settings; HttpError(400) on bad input
  checkHealth(config, { signal, secrets }),  // -> { ok, detail } | { ok: false, error }; never throws
  generate(params, { signal, config, secrets })  // -> { images: [{ buffer, mime, seed? }], meta: { model } }
}
```

`params` arrive validated and complete. Use `request()` from `imagegen/http.js` for HTTP: it honours the signal, caps the response size, logs the request line and maps failures to the kinds above. Return bytes as received.
