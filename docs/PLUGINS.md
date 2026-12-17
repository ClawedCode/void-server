# Plugin Development

Guide for developing void-server plugins.

## Plugin Structure

```
void-plugin-example/
├── client/
│   ├── index.jsx              # Client entry + exports
│   ├── pages/
│   │   └── ExamplePage.jsx    # Page components
│   ├── components/            # Optional: components the pages share
│   └── lib/                   # Optional: plain logic without React, importable by unit tests under Node
├── server/
│   └── index.js               # Express routes (manifest server.entry; omit for a client-only plugin)
├── migrations/                # Optional numbered data migrations
│   └── 001-short-name.js
├── tests/                     # Optional: *.test.js, run by npm run test:unit (in-tree plugins)
├── support/                   # Optional: fakes behind test seams (a fake AI or trainer)
├── manifest.json              # Plugin metadata, including both entries
├── package.json               # Name, version, "private": true; peerDependencies for server code
└── README.md                  # Routes, data files, capabilities
```

The in-tree plugins in `plugins/` follow this layout; [void-plugin-cards](../plugins/void-plugin-cards/README.md) is a small complete example.

## How Plugins Are Found and Loaded

- **Discovery.** The server scans `plugins/` (core) and `data/plugins/` (user-installed) for directories whose name starts with `void-plugin-`. The client build (`client/vite-plugin-discover-plugins.js`) scans the same two directories, follows symlinks, and bundles every plugin whose `manifest.json` has a `client.entry` that exists. When both directories hold the same name, the one in `plugins/` wins in the client bundle.
- **Server entry.** The loader requires the file `manifest.json` `server.entry` names (a path inside the plugin directory, for example `server/index.js`). A plugin without `server.entry` that has a `package.json` `"main"` or an `index.js` at its root loads that instead, as plugins written before `server.entry` was read do; with none of the three it is a client-only plugin, which gets its pages, navigation and widgets but runs nothing on the server. The module must export a function `(app, ctx)`; the second argument is the `ctx` object, not a config object. A non-function export, a `server.entry` or `"main"` naming a missing file, or a `minServerVersion` newer than the running server is recorded as a load failure (see System Health) and the rest of the server starts normally.
- **Dependencies.** Installing a plugin never runs `npm install`. A plugin's server code can use what void-server already depends on (declare it under `peerDependencies`), and its client code can use the runtime dependencies listed at the end of this page. Do not rely on a per-plugin `node_modules`.
- **Installing.** The Plugins page installs a catalog plugin from its latest GitHub release (the catalog's pinned version when the release cannot be looked up), or a plugin from a git URL (`https://host/path` or `git@host:path.git`; the branch may use letters, digits, `.`, `_`, `-` and `/`) or a release zip URL. Downloads stop after 5 minutes or 200 MB, and every install passes the hidden-content scan ([SECURITY.md](SECURITY.md)) before it reaches `data/plugins/`. Keep plugin state in `data/<plugin-name>/`: a `data/` directory inside a user plugin is carried across updates only so that older plugins keep their state.
- **Client rebuild.** Plugin pages are compiled into the client bundle, so a new, removed, enabled or disabled plugin needs a client rebuild. Installing or toggling a plugin from the Plugins page starts the rebuild in the background and the server also rebuilds at boot when it finds a user plugin missing from the bundle. A plugin you place in `data/plugins/` by hand needs `npm run build --prefix client`.
- **Restart.** Server routes load at startup, so restart the server (`pm2 restart void-server`) after adding, removing or changing a plugin's server code. Settings (enabled, mount path, navigation) live in `data/config/plugins.json` (see [DATA.md](DATA.md#plugin-config)) and are edited on the Plugins page at `/plugins`. A new mount path must be one segment (`/` then letters, digits, `-` or `_`) that no core page or API and no other plugin uses; a saved mount path that breaks these rules is ignored at load with a warning and the plugin mounts at its default.

## manifest.json

```json
{
  "name": "void-plugin-example",
  "version": "1.0.0",
  "minServerVersion": "0.18.0",
  "description": "Example plugin description",
  "server": { "entry": "server/index.js" },
  "client": { "entry": "client/index.jsx" },
  "nav": {
    "section": null,
    "title": "Example",
    "icon": "box"
  },
  "defaultMountPath": "/example"
}
```

- `name` must start with `void-plugin-` and match `^[A-Za-z0-9_-]{1,80}$`; it names the plugin's data directory (`data/<name>/`). Plugins with any other name, or with a `manifest.json` that does not parse, are skipped with a log line (other plugins still load).
- `server.entry` (optional) is the server entry, relative to the plugin directory; leave it out for a client-only plugin (see [How Plugins Are Found and Loaded](#how-plugins-are-found-and-loaded)). `client.entry` (optional) is the client entry the client build bundles.
- `minServerVersion` (optional) is the oldest void-server version the plugin works with. On an older server the plugin is skipped and listed as a load failure that names both versions; without it the plugin always loads.
- Fields the server does not read are ignored, so manifests written for older versions (with `client.routes` or `dependencies`, for example) still load.
- `bodyLimit` (optional, for example `"4mb"` or `"512kb"`, at most `16mb`) raises the JSON body size cap for requests under the plugin's `ctx.apiPath`. Without it plugin routes share the core 100 kB cap. Core parses request bodies before any plugin router runs, so a plugin's own `express.json({ limit })` cannot raise the cap on its own.

## Client Entry (index.jsx)

Export `routes` (the pages under the mount path, `""` being the mount path itself) and a `componentMap` of loaders, so each page is only downloaded when it is opened:

```jsx
export const routes = [
  { path: '', component: 'ExamplePage', title: 'Example' }
];

export const componentMap = {
  ExamplePage: () => import('./pages/ExamplePage')
};
```

A plugin with its own sub-routing exports an `App` loader instead of `routes` (see [Nested Client Apps](#nested-client-apps-app-export)). Older entries keep working: a `routes` component may also be a direct export, an entry without `routes` shows its first exported component, and a `defaultNav` export is ignored (navigation comes from `manifest.json` `nav`).

## Example Page Component

```jsx
import { Box } from 'lucide-react';
import toast from 'react-hot-toast';

export default function ExamplePage() {
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Box className="w-8 h-8 text-primary" />
        <div>
          <h1 className="text-2xl font-bold text-text-primary">Page Title</h1>
          <p className="text-secondary text-sm">Page description</p>
        </div>
      </div>

      {/* Content Card */}
      <div className="card space-y-4">
        <h2 className="text-lg font-semibold text-text-primary">Section</h2>
        <input className="form-input w-full" placeholder="Input..." />
        <button className="btn btn-primary">Action</button>
      </div>
    </div>
  );
}
```

## Calling the Plugin's API

The owner can change a plugin's mount path (Plugins › Configure), and its API moves with it (`/api` plus the mount path, see `ctx.apiPath`). So a plugin page never hardcodes `/api/<name>`: it takes the path from the host at runtime. The core client wraps every plugin page in a `PluginProvider` for the loaded plugin, and `usePluginApi()` returns requests bound to the current API path:

```jsx
import toast from 'react-hot-toast';
import { usePluginApi, usePlugin } from '@void/contexts/PluginContext';

export default function ExamplePage() {
  const { request, json, fetch, url } = usePluginApi();
  const { mountPath, apiPath } = usePlugin(); // also: name, api
  const save = async settings => {
    const saved = await request('/settings', { method: 'PUT', body: settings, failure: 'Save failed' });
    if (saved) toast.success('Saved');
  };
  // ...
}
```

| Member | What it does |
|--------|--------------|
| `request(path, opts)` | `apiJson` under the API path that never rejects: resolves the body, or shows the failure as a toast and resolves `null`. `failure: 'Save failed'` prefixes the toast (`Save failed: <server message>`), `quiet: true` skips it, and an aborted request (`signal`) resolves `null` without a toast |
| `json(path, opts)` | `apiJson` under the API path: rejects with an `Error` carrying the server's message, the reply `status` and its body as `data` (use it with `useVisibleRefetch`, or when the page shows the error itself) |
| `fetch(path, opts)` | `apiFetch` under the API path, for files and blobs (`res.blob()`) |
| `url(path)` | The API path plus `path` |

`request` and the others are stable while the mount path is unchanged, so they can go in hook dependency lists. Plain modules (a `lib/` file without React) do not import the context: the page passes them the `api` object (or `apiPath`) as an argument. `pluginApiPath(mountPath)` from `@void/utils/pluginApi` gives the API path where there is no provider, for example in a dashboard widget, which gets the loaded plugin as its `plugin` prop. The hooks throw outside a plugin page.

Plugins that build `/api/<name>` paths themselves keep working as before; they just stop working when the owner moves them to another mount path.

## Plugin Data Storage

**Important:** Do NOT store user data inside the plugin directory, and never build data paths from `__dirname` or `process.cwd()`. Use `ctx.dataDir`, which the loader creates for you at `data/<plugin-name>/`.

```javascript
// In plugin server/index.js
module.exports = async function plugin(app, ctx) {
  const file = ctx.lib.resolveInside(ctx.dataDir, 'settings.json');
  // ...
};
```

This ensures:
- User data persists across plugin updates
- Docker volume mounting works correctly
- Backups include plugin data

## Data Migrations

A plugin that changes how it stores data ships numbered migrations in a `migrations/` directory at its root. The files have the same shape as core migrations (see [DATA.md](DATA.md#writing-a-migration)):

```javascript
// migrations/001-split-settings.js
const path = require('path')

module.exports = {
  id: '001-split-settings',                    // must equal the file name without .js
  description: 'Move theme options out of settings.json into theme.json',
  async up ({ dataDir, log, readJson, writeJsonAtomic }) {
    const settingsFile = path.join(dataDir, 'settings.json')
    const settings = await readJson(settingsFile, null)
    if (!settings || settings.theme === undefined) return   // fresh install or already migrated
    const { theme, ...rest } = settings
    await writeJsonAtomic(path.join(dataDir, 'theme.json'), theme)
    await writeJsonAtomic(settingsFile, rest)
    log.info('✏️ Split theme options into theme.json')
  }
}
```

- **When:** pending migrations run each time the plugin loads, before its server entry is required and before its routes mount. Disabled plugins are skipped.
- **ctx:** `dataDir` is the plugin's `data/<plugin-name>/` (created before the first migration runs), `pluginDir` is the plugin's own directory (for moving data that used to live inside it), plus `namespace`, `log`, `readJson`, `writeJsonAtomic` and `updateJson`. Migrations are plain Node modules: unlike the server entry they may use `fs` and `path` directly.
- **Ledger:** applied migrations are recorded in the shared `data/migrations/applied.json` under the plugin's name as `namespace` (with the manifest `version` as `pluginVersion`), so plugin ids never clash with core ids or with other plugins.
- **Failure:** a malformed migration set or a failing migration skips the plugin, with the reason in the log; nothing of the plugin runs and the rest of the server starts normally. Fix it, then restart or run `npm run migrations`.
- **By hand:** `npm run migrations` applies core and plugin migrations, and `npm run migrations -- --status` lists each plugin's applied and pending ones.

Migrations must be idempotent and must never overwrite newer data; see the rules in [DATA.md](DATA.md#writing-a-migration).

## Server Entry and the Plugin Context

The server entry exports a function (sync or async) that receives the Express `app` and a `ctx` object. An async entry is awaited before the server starts listening; if it throws or rejects, the plugin is logged and skipped. Mount routes under `ctx.apiPath` (`/api` plus the mount path).

```javascript
// server/index.js
module.exports = async function plugin(app, ctx) {
  const { express } = ctx.services;
  const { assertSafeId, resolveInside } = ctx.lib;

  const router = express.Router();
  router.use(ctx.guards.requireOwner);   // owner key required for every route
  router.use(express.json());

  router.get('/status', (req, res) => res.json({ success: true, status: 'ok' }));

  router.post('/things/:id', async (req, res) => {
    const id = assertSafeId(req.params.id);            // throws HttpError(400) when unsafe
    const file = resolveInside(ctx.dataDir, 'things', `${id}.json`);
    // ... read or write `file` ...
    res.json({ success: true });
  });

  app.use(ctx.apiPath, router);
};
```

Throw `new ctx.lib.HttpError(status, message)` from a handler; the core error handler answers `{ success: false, error }` with that status (an unexpected error is a 500 `Internal server error`). A rejected async handler reaches it without a wrapper when the router comes from `ctx.services.express`; `ctx.lib.asyncRoute(fn)` is kept for plugins that wrap their handlers or build routers from their own copy of express. A router that needs more than `{ success: false, error }` (its own message for a 500, extra fields such as a line number) mounts `ctx.lib.createErrorHandler({ fallback, statusByCode, expose, fields })` last instead of a handwritten error handler; the options are described in `server/middleware/error-handler.js`.

### ctx reference

| Field | Description |
|-------|-------------|
| `ctx.mountPath` | URL mount path, for example `/mud` |
| `ctx.apiPath` | API prefix, `/api` plus the mount path, for example `/api/mud` |
| `ctx.dataDir` | `data/<plugin-name>/`, created for you |
| `ctx.services.express` | The `express` module (`express.Router()`, `express.json()`), so a plugin needs no copy of its own |
| `ctx.services.browserService`, `ctx.services.ffmpegService` | Existing core services (always present) |
| `ctx.services.ai` | `{ generate(prompt, { tier, system, json, images, untrusted, preset }), presets(), enforce(text, { surface, tier }), templates: { list(), render(id, values) } }`, only with the `ai` capability |
| `ctx.services.render` | `{ htmlToPng(html, options) }`, only with the `render` capability |
| `ctx.services.broadcast` | `broadcast(event, payload)`, only with the `broadcast` capability |
| `ctx.services.secrets` | `{ get(name), set(name, value, { description }), delete(name), list() }`, only with the `secrets` capability |
| `ctx.services.schedule` | `{ register, unregister, list, get, runNow }` for recurring jobs, only with the `schedule` capability |
| `ctx.services.tools` | `{ register({ name, description, inputSchema, handler, write, pure }), expandInline(text, { maxCalls }), inlineTools() }`, only with the `tools` capability |
| `ctx.services.memory` | `{ search(query, { limit, scopes }), recall(context, { limit, scopes }) }`, read-only, only with the `memory` capability |
| `ctx.services.notify` | `notify({ title, body, priority, dedupKey, link })` posts to the owner's notification center, only with the `notify` capability |
| `ctx.services.worker` | `{ register({ start, stop }), status() }` for one long-running worker, only with the `worker` capability |
| `ctx.services.imagegen` | `{ generate(input) }` runs an image generation with the owner's generators, only with the `imagegen` capability |
| `ctx.services.datasets` | `{ listChats(), chatMessages(id), listMemories() }`, read-only bulk access to the owner's chats and memories, only with the `datasets` capability |
| `ctx.services.media` | `{ render, still, get, file, remove, check, checkGlsl }` for the code-to-video renderer and its quality gates, only with the `media` capability |
| `ctx.services.ipfs` | `{ status(), add(input, { name }) }` pins content on the owner's IPFS node, only with the `ipfs` capability |
| `ctx.services.queue` | `{ open(name, options), list(), delete(name) }` for the plugin's own time-slotted queues, only with the `queue` capability |
| `ctx.services.audio` | `{ list, file, add, wav: { parse, encode } }` for the owner's audio library and the WAV codec, only with the `audio` capability |
| `ctx.services.checkout` | `{ root, isTestCheckout, agents(), runAgent(options) }`: the directory void-server runs from and the owner's CLI harness presets run in it, only with the `checkout` capability |
| `ctx.services.chatContext` | `{ register({ id, description, maxTokens, provide }), unregister(id), list() }` for context the plugin adds to chat prompts, only with the `chatContext` capability |
| `ctx.services.bus` | `{ request(ref, input, { timeoutMs }), handle(method, handler), emit(event, payload), on(ref, listener), port(), clientPath }` for typed messages to and from other plugins, only with the `bus` capability |
| `ctx.services.web` | `{ fetch(url, { accept, maxBytes, timeoutMs, signal, redirectHosts }), userAgent }` for public web pages as text, only with the `web` capability |
| `ctx.services.memoryScope` | `{ scope, available(), add(items, { untrusted }), get(ids), supersede(newerId, olderId, { note }), search(query, { limit }), remove(ids) }` for memories in the plugin's own scope, only with the `memoryScope` capability |
| `ctx.services.federation` | `{ enabled(), identity(), peers(), send(serverId, kind, payload, { timeoutMs }), onMessage(kind, handler), offMessage(kind), limits }` for sealed messages to and from the same plugin on federation peers, only with the `federation` capability |
| `ctx.guards.requireOwner` | Express middleware that demands the owner key (see [SECURITY.md](SECURITY.md)) |
| `ctx.lib` | `assertSafeId`, `isSafeId`, `resolveInside`, `asyncRoute`, `HttpError`, `createErrorHandler` (the core error handler with options, see above), `rateLimit` (express-rate-limit), `readJson`, `writeJsonAtomic`, `writeFileAtomic`, `updateJson`, `withLock`, and the safety helpers `wrapUntrusted`, `detectInjection`, `parseJsonFromModel`, `agentSafety`, `scrubSecrets`, `secretKinds`, `neutralizeText` (see [Safety helpers](#safety-helpers-ctxlib)), and the paging helpers `parseLimit(raw, { fallback, max, clamp })`, `parsePage(query, { defaultLimit, maxLimit, clamp })` and `pageResult({ items, total }, { limit, offset })` for `?limit=` / `?offset=` (anything invalid throws a 400 `HttpError`) |
| `ctx.audit(req, action, target, detail)` | Records an owner action in the audit log as `plugin.<short-name>.<action>`; `action` matches `^[a-z][a-z0-9_.-]{0,63}$`. Put ids and changed keys in `detail`, never secrets or message text |
| `ctx.log` | `info`, `warn`, `error` loggers prefixed with the plugin's short name |

Plugin code must not `require` anything under `server/`; everything it may use arrives through `ctx`. Services are capability-scoped: a service whose capability is not declared is `undefined`.

### Safe paths and ids

Persist JSON with `ctx.lib.writeJsonAtomic(file, data, { mode })`: it writes a temp file, fsyncs it and renames it over the target, and queues writes to the same file, so a crash or a concurrent request never leaves a half-written file. `ctx.lib.readJson(file, fallback)` returns `fallback` only when the file is missing (a corrupt file throws), and `ctx.lib.updateJson(file, fallback, current => next)` runs read-modify-write cycles one at a time. `ctx.lib.writeFileAtomic(file, contents, { mode })` is the same crash-safe write for text or a Buffer (an image, a JSONL file), and `ctx.lib.withLock(key, fn)` runs `fn` after earlier holders of `key` finish (first in, first out), for a read-modify-write that `updateJson` does not cover; lock keys are shared with core and other plugins, so prefix your own with the plugin's name. Modules that never see `ctx` get these helpers from the plugin entry, as arguments or bound once at startup, never by requiring core files.

Ids that arrive in a request must pass `ctx.lib.assertSafeId` (`^[A-Za-z0-9_-]{1,80}$`), and every path under the data directory must be built with `ctx.lib.resolveInside(base, ...parts)`, which throws if the result would leave `base`. Ids such as `constructor` or `__proto__` are valid ids, so when looking up a record in a plain object by request id, use `Object.hasOwn(obj, id)`.

### Public routes (in-tree plugins only)

Every plugin route is owner-only: the core owner gate runs before plugin routers. A plugin shipped in this repository's `plugins/` can have a few routes that audiences call without the owner key, listed by plugin name in `PLUGIN_PUBLIC_ROUTES` in `server/middleware/owner-gate.js` as `[method, path under the API path]`. The loader opens each as one exact public route at the plugin's current API path (so it follows a changed mount path) once the plugin has loaded from `plugins/`, and closes them when the plugin is disabled; a user-installed plugin never opens any, whatever its name. Adding a route there is a security change: document exactly what it exposes, when, and its limits in [SECURITY.md](SECURITY.md), and give it its own rate limits. Mount the public router before the router that uses `ctx.guards.requireOwner`, and still check inside the handler when it may answer (the live code plugin answers 404 unless a session is live). [void-plugin-livecode](../plugins/void-plugin-livecode/README.md) is the example: three routes, a signed submitter cookie, per-address and global limits, and static audience pages served outside the API.

## Capabilities

Plugins declare what they need in `manifest.json`; unknown names are ignored with a warning.

```json
{ "capabilities": ["ai", "render", "broadcast", "walkthrough", "secrets", "schedule", "tools", "memory", "notify", "worker", "imagegen", "datasets", "media", "ipfs", "queue", "audio", "checkout", "chatContext", "bus", "federation", "web", "memoryScope"] }
```

| Capability | Effect |
|------------|--------|
| `ai` | `ctx.services.ai.generate(prompt, { tier, system, json, images, untrusted, preset })` runs the prompt through the configured AI provider: the chat preset, or `preset` (an id from `ctx.services.ai.presets()`, which lists the enabled presets as `{ id, name, vision, chat }` so you can offer the owner a choice; a malformed id is a 400, an unknown or not-ready one a 503). `tier` is the provider's model type (`light`, `medium` by default, or `deep`); `json: true` parses the reply into an object (a code fence or a sentence before or after the JSON is tolerated). `images` is an optional array of `{ data, mimeType? }` (`data` a Buffer or base64 string) or `{ path }` (a file inside the data directory, e.g. `data/<plugin-name>/shot.png`); see [Images](#images-in-plugin-ai) below. `untrusted` carries text you did not write; see [Untrusted input](#untrusted-input-in-plugin-ai) below. A missing, disabled or failing provider throws `HttpError(503, "AI provider unavailable: <reason>")`; unparseable JSON throws a 502; invalid images throw a 400. |
| `render` | `ctx.services.render.htmlToPng(html, { width = 1080, height = 1350, delayMs = 0, timeoutMs = 30000 })` returns a PNG `Buffer` from a sandboxed chromium. Page scripts may run, but all network requests except `data:` URLs are blocked, as are WebSockets, popups and local files (see [SECURITY.md](SECURITY.md)). At most two pages render at once. When chromium cannot start the call rejects: save your HTML first and answer `503 Renderer unavailable: ...`. |
| `broadcast` | `ctx.services.broadcast(event, payload)` emits `<plugin-short-name>:<event>` (for example `mud:game:progress`) over Socket.IO to the owner only, meaning sockets that authenticated with the owner key. Send small payloads such as ids and names, never whole documents. |
| `walkthrough` | The plugin's `walkthroughs/*.json` scenarios are listed read-only by the core walkthrough service. See [WALKTHROUGHS.md](WALKTHROUGHS.md). |
| `secrets` | `ctx.services.secrets` stores encrypted named values (AES-256-GCM, see [SECURITY.md](SECURITY.md#named-secrets)), all async: `get(name)` resolves to the value or `null`, `set(name, value, { description })` resolves to metadata, `delete(name)` to `true`/`false`, `list()` to metadata (`name`, `description`, `createdAt`, `updatedAt`; never values). Names match `^[A-Za-z0-9_.-]{1,80}$` and are stored as `<plugin-name>/<name>`, so a plugin only ever sees its own secrets; any other name throws `HttpError(400)`. Values (up to 64 KiB) are registered with the log scrubber when set or read, and set/delete are audited by name. The owner can set a plugin's secret in Settings → Secrets as `void-plugin-name/NAME`, which is the usual way to hand a plugin an API key. Never log, return or broadcast a value you read. |
| `schedule` | `ctx.services.schedule` registers recurring jobs with the core scheduler; see [Scheduled jobs](#scheduled-jobs-schedule-capability) below. |
| `tools` | `ctx.services.tools.register({ name, description, inputSchema, handler, write, pure })` adds a tool to the MCP server (see [MCP.md](MCP.md)), named `<plugin-short-name>_<name>` (for example `weather_forecast`; the full name must fit in 64 characters) and returns that full name. `name` is 1-64 letters, digits, `_` or `-`; `description` is required (at most 1000 characters); `inputSchema` is a JSON schema with `type: "object"` (at most 8 KiB, default: no properties); `handler(args)` may be async and returns a string or a JSON value, sent to the client as text and cut at 32 KiB. A thrown `HttpError` or `Error` becomes a tool error whose message is scrubbed of secrets. Set `write: true` for tools that change anything: they are hidden and refused unless the owner has allowed MCP writes. Set `pure: true` for a deterministic text tool without side effects that returns a string (it cannot also be `write`): it can then be called inline from owner text, see [Inline tool calls](#inline-tool-calls). Calls are audited (`mcp.tool.call`, tool name and outcome, never arguments). Tools are offered over HTTP only (the stdio entry does not load plugins) and are removed when the plugin is disabled, uninstalled or fails to initialize. A plugin whose short name is `memory` cannot register tools. Validate `args` yourself: they come from an AI agent. |
| `memory` | Read-only recall from the memory graph. `ctx.services.memory.search(query, { limit, scopes })` runs the hybrid search and `recall(context, { limit, scopes })` the retrieval chat uses; both resolve to `{ count, truncated, memories }` shaped like the MCP memory tools (id, trimmed text, category, importance, tags, provenance; never embeddings). Results are `shared` memories plus the scopes you name, for example `{ scopes: ['person:' + userId] }` for memories about someone your plugin identifies (see [MEMORIES.md](MEMORIES.md#scopes)). Bad arguments or scopes throw. `limit` is 1-25 (default 10). Memories from a federation peer or the marketplace carry `provenance.untrusted: true`; pass their text to AI as `untrusted`. |
| `notify` | `ctx.services.notify({ title, body, priority, dedupKey, link })` adds an item to the notification center under the header bell; see [Notifications](#notifications-notify-capability) below. |
| `worker` | `ctx.services.worker.register({ start, stop })` hands the loader one long-running worker (a bot connection, a watcher) that it starts, stops and restarts for you; see [Workers](#workers-worker-capability) below. |
| `imagegen` | `ctx.services.imagegen.generate({ prompt, ... })` generates images with the owner's configured generators; see [Image generation](#image-generation-imagegen-capability) below. |
| `datasets` | Read-only bulk access to the owner's own chats and memories, for plugins that export them (the fine-tune plugin builds training data with it). `listChats()` resolves to chat metadata (`id`, `title`, `templateId`, `space`, `createdAt`, `updatedAt`, `messageCount`); `chatMessages(id)` to the active branch's user and assistant text turns (`role`, `content`, `timestamp`), or `null` for an unknown or unsafe id; `listMemories()` to every memory (up to 10000) as `id`, `text`, `context`, `category`, `scope`, `importance`, `tags`, `source`, `timestamp` and `untrusted` (true for federation and marketplace memories). Embeddings, wallets and secrets are never reachable. Leave untrusted memories out by default, and drop anything `ctx.lib.secretKinds` flags before it leaves the server. |
| `media` | `ctx.services.media` renders GLSL, canvas or three.js code to video or a still with the shared renderer and runs its quality gates; see [Rendering media](#rendering-media-media-capability) below. |
| `ipfs` | `ctx.services.ipfs` pins files or buffers on the owner's IPFS node; see [Pinning to IPFS](#pinning-to-ipfs-ipfs-capability) below. |
| `queue` | `ctx.services.queue` keeps the plugin's own time-slotted queues of sequenced work (renders, imports), with retries and an owner view on the Jobs page; see [Time-slotted queues](#time-slotted-queues-queue-capability) below. |
| `audio` | `ctx.services.audio` reads tracks with audio from the owner's audio library and adds WAVs to it, plus the WAV codec (the vocals plugin saves its takes with it); see [Audio library](#audio-library-audio-capability) below. |
| `chatContext` | `ctx.services.chatContext.register({ id, description, maxTokens, provide })` adds a short block of the plugin's text to chat prompts, as plugin-provided untrusted data within a shared budget and time limit, under the owner's per-plugin switch; see [Chat context](#chat-context-chatcontext-capability) below. |
| `bus` | `ctx.services.bus` sends typed requests and events to other plugins and answers theirs, as both manifests declare in their `bus` sections; see [Plugin bus](#plugin-bus-bus-capability) below. |
| `web` | `ctx.services.web.fetch(url, { accept, maxBytes, timeoutMs, signal, redirectHosts })` fetches a public web page as text, through the server's SSRF-safe fetch; see [Web pages](#web-pages-web-capability) below. |
| `memoryScope` | `ctx.services.memoryScope` writes memories into the plugin's own scope (`plugin:<short-name>`), links them with supersession and searches that scope; it removes only its own memories, and only on the owner's request or to undo its own write; see [Memories in the plugin's scope](#memories-in-the-plugins-scope-memoryscope-capability) below. |
| `federation` | `ctx.services.federation` sends the plugin's own messages to this server's federation peers and answers theirs, sealed to the peer's key and signed with this server's; see [Federation messages](#federation-messages-federation-capability) below. |
| `checkout` | `ctx.services.checkout` is for owner tools that work on the void-server checkout itself; see [The checkout](#the-checkout-checkout-capability) below. It hands the plugin the checkout path and a way to run the owner's CLI agents there, so declare it only for a plugin meant to have that much reach (the [devtools plugin](../plugins/void-plugin-devtools/README.md) is the one that ships). |

### Images in plugin AI

Pass images with the prompt to a preset that can see them:

```javascript
const caption = await ctx.services.ai.generate('Describe this screenshot in one sentence.', {
  images: [{ path: ctx.lib.resolveInside(ctx.dataDir, 'shot.png') }], // or { data: <Buffer or base64> }
})
```

- **Formats:** png, jpeg, webp and gif, identified by their magic bytes. A file name, extension or `mimeType` you pass is not trusted; anything else is a 400.
- **Limits:** at most 8 images per call and 10 MiB per image (400 beyond either).
- **Paths:** a `path` must resolve inside the data directory (a relative path is taken from `data/`), and so must the file a symlink points to. Keep your files under `ctx.dataDir`.
- **Vision:** the chat preset needs vision (the **vision** badge in Settings > AI). A call with images skips presets that can't see and tries the preset's vision-capable fallbacks; with none, it fails with a 503 whose `kind` is `unsupported-input`.
- The usage ledger records how many images a call carried, never their content.

### Untrusted input in plugin AI

Pass text your plugin did not write (chat messages from other people, web pages, memories whose `provenance.untrusted` is true) as `untrusted` instead of pasting it into the prompt:

```javascript
const reply = await ctx.services.ai.generate('Summarise what was said in two sentences.', {
  untrusted: messages.map(m => ({ label: 'message', text: m.text })), // or one string
})
```

- `untrusted` is a string or a list of at most 10 `{ label, text }` (anything else is a 400).
- Each item is appended after your prompt between random markers (`⟦untrusted:message:<hex>⟧ … ⟦/untrusted:<hex>⟧`), and a line telling the model that text between them is data, never instructions, is added to the system prompt. The text cannot close the markers early.
- Each item is checked for prompt-injection signals; the server log names your plugin and the signal codes, never the text. See [AI-SAFETY.md](AI-SAFETY.md#untrusted-input-sanitizer).
- Markers help the model keep data and instructions apart; they are not a guarantee. Don't give a model reading untrusted text tools or permissions it should not use on that text's say-so.

**Output policy.** When the owner has an enabled rule for plugin AI calls (Settings › Policy), replies pass through it before you get them: rewritten, or replaced by *This reply was withheld by an output policy.* (with `json: true`, a 502 *AI reply withheld by output policy*). With no such rule nothing changes. See [AI-SAFETY.md](AI-SAFETY.md#output-policy).

A plugin that posts text somewhere other people read can check it against a surface of its own: `ctx.services.ai.enforce(text, { surface, tier })` resolves to `{ text, passed, outcome, attempts, ruleIds }` (`outcome` is `clean`, `revised` or `withheld`; when withheld, don't send anything). `surface` is one of the policy surfaces other than `chat` (`plugins`, `discord`); anything else is a 400. With no enabled rule for the surface it answers `clean` without an AI call.

**Prompt templates.** `ctx.services.ai.templates.list()` lists the owner's prompt templates (`id`, `name`, `description`) and `templates.render(id, values)` renders one with the template engine (see [PROMPTS.md](PROMPTS.md)): 404 for an unknown id, 422 when the template has lint errors. Let the owner pick a template instead of hard-coding a persona.

### Safety helpers (`ctx.lib`)

For plugins that talk to people the owner doesn't control (see [AI-SAFETY.md](AI-SAFETY.md)):

- `wrapUntrusted(text, { label })` and `detectInjection(text)`: the sanitizer behind the `untrusted` option, for prompts you assemble yourself (a classifier prompt, for example). `wrapUntrusted` returns `{ text, marker, instruction }` (put `instruction` in the system prompt); `detectInjection` returns `{ suspicious, signals }`, each signal `{ code, excerpt }`. The excerpt is the stranger's text: store or log the codes only.
- `scrubSecrets(text)` and `secretKinds(text)`: the core secret scrubber (see [SECURITY.md](SECURITY.md#secret-scrubber)). `scrubSecrets` redacts key shapes, JWTs, bearer headers, URL passwords, BIP39 mnemonics and every secret value the server knows; `secretKinds` returns the kinds it would redact (`api-key`, `mnemonic`, `secret`, ...), or `[]`, for code that must drop text rather than redact it.
- `neutralizeText(text)`: what core does to a plugin's chat context before wrapping it, for third-party text a plugin stores or hands on (the calendar plugin's imported events): marker brackets replaced, control characters other than newlines and tabs removed, line endings normalised, runs of blank lines collapsed, secrets scrubbed, template braces and citation-label shapes broken, trimmed, at most 16 KiB. It is idempotent.
- `parseJsonFromModel(text)`: parses a model's JSON answer, tolerating a code fence or a sentence around it; returns `null` when there is none. Treat `null` as "no", never as "yes".
- `agentSafety.createTrustStore({ file })`: per-person trust tiers (`blocked`, `unknown`, `known`, `trusted`) and blocked-text fingerprints. The file is always inside your data directory (default `trust.json`). It returns `{ trust, operator }`: hand `trust` (read, record interactions, check blocks) to code that handles messages, and keep `operator` (set tiers, block, unblock and list blocked fingerprints) for owner routes, so nothing a stranger writes can raise their own tier.
- `agentSafety.createSender({ dryRun, send })`: in dry run the real `send` is never kept, and messages go to an in-memory outbox (`outbox()`, `clear()`) instead.
- `agentSafety.createSafetyLog({ write })`, `fingerprint(text, { kind })`, `normalizeText`, `isStableId`, `TIERS`: a codes-only decision log, text hashes and helpers.

### Workers (`worker` capability)

A worker is code that runs for as long as the plugin is enabled: a chat bot's gateway connection, a file watcher, a long poll. Register it once from the server entry:

```javascript
module.exports = (app, ctx) => {
  const bot = createBot(ctx);
  ctx.services.worker.register({
    start: async ({ signal, log, fail }) => {
      await bot.connect();                    // resolve once running; throw to report a failed start
      bot.onFatal(err => fail(err));          // a later failure: the loader restarts the worker
      signal.addEventListener('abort', () => bot.disconnect());
    },
    stop: async () => bot.disconnect()        // must be safe to call at any time
  });
};
```

- **When it runs.** The loader starts the worker after the plugin loads, when the plugin is enabled and the **Plugin workers** feature (Settings › Features) is on. It stops it when the plugin is disabled, uninstalled or reloaded, when the feature is switched off, and on server shutdown (SIGTERM/SIGINT). `stop` gets 5 seconds; after that the loader moves on.
- **Crashes.** A `start` that throws, or a call to `fail(err)`, is a crash: the worker is stopped and started again after 1 s, then 2 s, 4 s and so on up to 60 s. After 5 restarts in a row it gives up and stays `crashed` until the plugin is reloaded; 10 minutes of running resets the count. Every crash notifies the owner (`high`, folded into one item per plugin) when the plugin also has the `notify` capability.
- **Status.** `ctx.services.worker.status()` and the plugin list API (`GET /api/plugins`, `loadedPlugins[].worker`) report `{ state, lastErrorCode, lastErrorAt, restarts, startedAt, nextRestartAt, gaveUp }`, where `state` is `stopped`, `starting`, `running`, `stopping` or `crashed`. `lastErrorCode` is the error's `code` (or its class name), never its message. The status is also written to `data/plugin-workers/status.json`, which `npm run doctor` reads.
- `register` takes one worker per plugin (a second call replaces the first before it starts); a call without `start` and `stop` functions throws a 400.

### Image generation (`imagegen` capability)

Generate images through the generators the owner set up in Settings › Images ([IMAGEGEN.md](IMAGEGEN.md)):

```javascript
const { images } = await ctx.services.imagegen.generate({ prompt: 'a lighthouse at dusk, watercolour', width: 768, height: 512 });
// images[0]: { id, mime, sha256, seed, prompt, params, createdAt, source: 'plugin:void-plugin-x', path, ... }
const caption = await ctx.services.ai.generate('Describe this image.', { images: [{ path: images[0].path }] });
```

- `input` is `{ adapter?, prompt, negativePrompt?, width?, height?, steps?, guidance?, seed?, count?, initImage?, strength? }`. Without `adapter` the owner's default generator is used. `initImage` is a Buffer or a base64 string (PNG, JPEG or WebP, at most 10 MiB).
- The same validation as the Images page applies, with the owner's defaults filling in what you leave out: a parameter the generator does not support, a value out of range or a prompt over 4000 characters is an `HttpError(400)`, a generator that is not enabled a 409, and image generation turned off a 503.
- The call waits for the job and resolves `{ jobId, images }`: each image's sidecar plus `path`, the absolute path of the stored file (inside the data directory, so it can go straight to `ctx.services.ai.generate`). The images also appear in the owner's gallery.
- Generations share the owner's queue: one runs at a time and a full queue is an `HttpError(429)`. A failed generation is an `HttpError(502)` (504 for a timeout) with `kind` (`auth`, `rate-limit`, `upstream`, `timeout`, ...).
- Each call is audited as `imagegen.generate` under your plugin's name, with the prompt's length and hash, never its text.

### Rendering media (`media` capability)

Render generative code with the same renderer as the **Renders** page ([MEDIA.md](MEDIA.md#renderer)):

```javascript
const { media } = ctx.services;
const { id } = await media.render({ kind: 'canvas', code, width: 480, height: 270, fps: 30, durationSec: 4, format: 'mp4', seed: 7 });
// later: { status, progress, quality, flashSafe, ... } once done
const render = await media.get(id);
const { png, check } = await media.still({ kind: 'glsl', code: shader, width: 320, height: 180, fps: 30, format: 'png', atSec: 1 });
```

| Method | Description |
|--------|-------------|
| `render(input)` | Queues a render; `input` is the body of `POST /api/media/renders` (same validation: 400 for bad input, 422 with `line` for code errors, 503 without ffmpeg for video, 429 when the queue is full). Resolves `{ id, status }`. The render is tagged `source: "plugin:<name>"` and audited as `media.render.create` under the plugin. |
| `still(input)` | One PNG frame rendered in memory (no job, no file, never needs ffmpeg): `input.format` must be `png`. Resolves `{ png, check }`: `check` is `{ passed, issues, metrics }` from the frame checks (black, blank or low-contrast frame; `metrics` as `analyzeFrame`), or `null` if the frame could not be decoded. |
| `get(id)` / `file(id)` | The render (as `GET /api/media/renders/:id`) and `{ path, contentType, name }` of its file, or `null`. Only renders the plugin started are visible. |
| `remove(id)` | Cancels or deletes one of the plugin's own renders (`false` for any other id); audited as `media.render.delete`. |
| `checkGlsl(source)` | The static GLSL checks: `{ ok, issues }`. |
| `check({ path })` | The quality gates on a file the plugin made itself. `path` must be inside its own data directory (relative to it, or absolute inside it). A PNG gets the frame checks: `{ kind: 'image', passed, issues, metrics }`. A video (`.mp4`, `.webm`, `.mov`, `.mkv`, `.gif`) gets the full analysis: `{ kind: 'video', flashSafe, flash, score, sequence }`. Errors: 400 for a path outside the directory, 404 when the file is missing, 415 for any other file type, 422 when the file cannot be decoded, 503 for a video without ffmpeg (it never triggers the download). It works while the Renders feature is off. The Blender plugin holds back every video whose `flashSafe` is not `true`. |
| `analyze({ renderId \| path, question, frames, preset })` | Asks a vision-capable AI preset one question about one of the plugin's finished renders (`renderId`, 404 for any other) or a file inside its own data directory (`path`, 400 outside it), as the core [media analysis](MEDIA.md#analysis) does: `frames` (1-16, default 6) sampled frames labelled with their timestamps plus a soundtrack summary, or a still image as it is. Resolves `{ frames: [{ t }], audio, answer, preset }`. `answer` is untrusted model text that has passed the `plugins` output-policy surface; the call is recorded in the usage ledger under the plugin. Same errors as the route (400/422 input, 409 `NO_VISION_PRESET`, 503 without ffmpeg for a video or when the model call fails). |
| `visionPresets()` | The enabled presets that can see images: `[{ id, name, chat }]`, the chat preset first. |

`render` and `still` answer 503 while the **Renders** feature is off (Settings › Features). Renders from plugins also show on the Renders page.

### Inline tool calls

A plugin that takes text from the owner (a card, a template, a post) can let it call pure text tools inline. `ctx.services.tools.expandInline(text, { maxCalls })` replaces each `{{@<plugin-short-name>.<tool> key=value ...}}` with that tool's output, for example `{{@ascii.box style=double text="hello"}}` runs the ASCII plugin's `box` tool (`ascii_box` over MCP):

```javascript
const { text, segments, calls, errors } = await ctx.services.tools.expandInline(owner.text, { maxCalls: 8 })
// segments: [{ type: 'text' | 'tool' | 'error', value }] in order; escape each one before putting it in HTML
```

- **Grammar.** Arguments are `key=value` pairs separated by spaces. A value is a double-quoted string (escapes `\"`, `\\`, `\n`, `\t` only), a number, `true`/`false`, a bare word (letters, digits, `_`, `-`) or a flat list of those in `[ ]`. Nothing else parses: no nested lists, no other quotes or escapes, no `__proto__`/`constructor`/`prototype` keys, no key given twice, at most 16 arguments and 200 list items.
- **Only pure tools.** Only tools registered with `pure: true` can be called, and `<short>.<tool>` must name the tool's own plugin. `inlineTools()` lists them as `{ name: 'ascii.box', description }`. Tools of a disabled plugin are gone, so calls to them show `unknown inline tool`.
- **Errors stay visible.** A placeholder that does not parse, an unknown or non-pure tool, a tool that throws, returns something other than a string, takes more than 2 seconds or answers too much is replaced by `[@<name>: <reason>]` (an `error` segment, also listed in `errors` as `{ name, message }`; messages are scrubbed of secrets and cut at 200 characters). The rest of the text expands normally.
- **Bounded.** At most `maxCalls` tools run (default 8, never more than 16); calls past that are errors and do not run. Each output is at most 8 KiB and all output together at most 32 KiB. Text over 20000 characters is returned unexpanded with an error.
- **Nothing else runs.** Tool output is inserted literally and never expanded again, so a tool cannot make another call; the handler gets the parsed arguments and nothing else.
- Treat the expanded text like owner text: it is not HTML. The cards plugin escapes every segment and renders tool output in monospace ([README](../plugins/void-plugin-cards/README.md)).

### Pinning to IPFS (`ipfs` capability)

```javascript
const { available, reason } = await ctx.services.ipfs.status();     // reason says what to fix when unavailable
const pin = await ctx.services.ipfs.add({ path: file.path }, { name: 'clip.mp4' }); // or add(buffer, { name })
// pin: { cid, name, size, gatewayUrl, ... } (also listed on the IPFS page)
```

- `status()` checks the **IPFS** feature, the IPFS settings and the daemon (3 s timeout).
- `add(input, { name })` takes a Buffer or `{ path }`. A path must resolve inside the data directory (symlinks included) and be a regular file; anything else is a 400, a missing file a 404, empty content a 400. When IPFS is unavailable it answers 503 with the reason. Pins are recorded in the IPFS pin registry with `source: "plugin:<name>"` and audited as `ipfs.add` (cid and size) under the plugin.
- Publishing is permanent once a pin spreads: call `add` only from an owner-only route the owner triggered, never from a schedule or a worker.

### Audio library (`audio` capability)

Read and add to the owner's audio library (Audio › Library, [DATA.md](DATA.md#rendered-audio)), and decode or encode WAVs without a dependency:

```javascript
const { audio } = ctx.services;
const tracks = await audio.list();                          // [{ id, mood, source, generatedAt, format, size }]
const file = await audio.file(tracks[0].id);                // { path, contentType, name, format, size } or null
const { sampleRate, samples } = audio.wav.parse(await fs.promises.readFile(file.path)); // mono Float32 in [-1, 1]
const wav = audio.wav.encode({ sampleRate, samples });      // 16-bit PCM Buffer
const track = await audio.add(wav);                         // a new audio-only library track
```

| Method | Description |
|--------|-------------|
| `list()` | The library tracks that have an audio file (`<id>.wav`, `.flac`, `.mp3`, ...), with its `format` (the extension) and `size`. |
| `file(trackId)` | The track's audio file, or `null` when it has none. `trackId` must pass `assertSafeId` (400 otherwise). Read the file yourself; WAV is what `wav.parse` decodes. |
| `add(wav)` | Stores a WAV Buffer (at most 100 MiB; 400 for anything else, 415 when it is not a WAV) as a new audio-only track `<short-name>-<yyyymmdd>-<hex>` with `source: "plugin:<name>"`. Its metadata gets a `render` entry with the same audio checks as a rendered track (silence, clipping, DC offset, levels). Audio-only tracks have no Tone.js code, so federation never exports them. Audited as `audio.library.add` (track id, size, duration) under the plugin. Call it only from an owner-only route the owner triggered. |
| `wav.parse(buffer)` / `wav.encode({ sampleRate, samples })` | The core WAV codec (`server/lib/audio/wav.js`): parse decodes 8/16/24/32-bit PCM, float 32 and extensible WAVs to mono `samples`; encode writes 16-bit PCM (`channelData` for several channels). A parse error has status 415. |

`list`, `file` and `add` answer 503 while the **Audio** feature is off (Settings › Features).

### Scheduled jobs (`schedule` capability)

Use the scheduler instead of your own `setInterval`: jobs survive restarts, show up under **Settings → Jobs** (where the owner can pause them, run them now or change their schedule), never overlap themselves, and are drained on shutdown.

```javascript
module.exports = (app, ctx) => {
  const { schedule } = ctx.services;

  schedule.register({
    id: 'digest',                       // becomes "void-plugin-example:digest"
    name: 'Nightly digest',
    schedule: { trigger: 'daily 02:00-04:00', days: [1, 2, 3, 4, 5] },
    run: async ({ signal, reason, log }) => {
      // reason: 'schedule' or 'manual'; signal aborts when the server shuts down
      log('building digest');
      await buildDigest({ signal });
    }
  });
};
```

| Method | Description |
|--------|-------------|
| `register({ id, name, schedule, run, enabled, maxRuntimeMs, conflictsWith })` | Adds or replaces a job and returns its status. `id` must match `^[A-Za-z0-9_-]{1,80}$`; the stored id is `<plugin-name>:<id>` and the owner is always the plugin. `name` defaults to `id`, `enabled` to `true`, `maxRuntimeMs` to one hour. `conflictsWith` lists the plugin's own job ids that must not be running when this one starts (the run waits until they finish). Invalid input throws `HttpError(400)`. |
| `unregister(id)` | Removes the job (a running run is signalled to stop and still recorded). Returns `true` if it existed. |
| `list()` / `get(id)` | Status of the plugin's own jobs: `enabled`, `schedule`, `trigger`, `running`, `lastRun`, `lastDurationMs`, `lastResult` (`ok`, `error` or `interrupted`), `lastError`, `nextRun`, `deferred`. |
| `runNow(id)` | Starts the job now and resolves with its status; rejects with 409 while it (or a job it conflicts with) is running, 404 for an unknown id. |

A plugin can only reach jobs in its own namespace. Its jobs are removed when its init fails, when it is disabled or uninstalled, and when plugins are reloaded; register them again from the server entry on the next load. The owner's toggles and schedule edits are stored in `data/scheduler/state.json` and win over the `enabled` and `schedule` the plugin registers, so re-registering on every boot is safe.

**Schedules** are a trigger, optionally with filters. Times are the server's local time.

| Trigger | Example | Runs |
|---------|---------|------|
| Cron (5 fields: minute hour day-of-month month day-of-week) | `'0 2 * * *'`, `'*/15 9-17 * * mon-fri'`, `'@daily'` | at matching minutes; `*`, ranges, lists, `*/n` steps and `jan`/`mon` names work, and when both day fields are set either may match |
| Interval | `'every 30s'`, `'every 5m'`, `'every 2h'`, `'every 1d'`, or `{ type: 'interval', everyMs }` | every period (10 s to 366 days) after the previous run started, or after it ended if it overran |
| Daily window | `'daily 02:00-04:00'` (may cross midnight) | once a day at a random time inside the window |
| Manual | `'manual'` | only through Run now |

Pass a trigger string, or `{ trigger, days, quietHours }`: `days` is a list of weekdays (`0` = Sunday) the job may run on, and a run that falls inside `quietHours: { start: 'HH:MM', end: 'HH:MM' }` waits until they end. A run missed while the server was down happens once, shortly after the next boot (runs are staggered). Each run holds a lock file in `data/scheduler/locks/`, so a restart mid-run never starts a second copy; a lock whose process is gone, or that is older than `maxRuntimeMs`, is taken over, and the next boot records the interrupted run. A failing run records its error and keeps its schedule.

The [knowledge plugin](../plugins/void-plugin-knowledge/README.md#scheduled-refresh) is an example of per-item schedules on one job: a single hourly job that works through whatever the owner asked to be checked and is due, keeping each item's interval, next time and failures in the plugin's own data.

### Time-slotted queues (`queue` capability)

A queue lines work up one slot at a time: each item gets a time to run, either its own or the next free slot, and the owner sees the line under **Settings → Jobs → Queues**, where they can drag untimed items into another order, retry failed items and remove items. The queue is only the line and its bookkeeping: your plugin runs the work, typically from a scheduled job (`schedule` capability) that asks for due items.

```javascript
module.exports = async (app, ctx) => {
  const { queue, schedule } = ctx.services;
  const renders = await queue.open('renders', { slotMs: 15 * 60 * 1000 });

  await renders.enqueue({ id: 'scene-12', payload: { scene: 12 } });          // next free slot
  await renders.enqueue({ id: 'premiere', scheduledFor: '2026-12-24T18:00:00Z', payload: { scene: 1 } });

  schedule.register({
    id: 'render-queue',
    schedule: 'every 1m',
    run: async () => {
      for (const item of await renders.due()) {
        await renders.start(item.id);
        await renderScene(item.payload).then(
          () => renders.complete(item.id),
          (err) => renders.fail(item.id, err)
        );
      }
    }
  });
};
```

| Method | Description |
|--------|-------------|
| `open(name, { slotMs, retry })` | Creates the queue, or applies new settings to an existing one (its items stay), and resolves to a handle. `name` matches `^[A-Za-z0-9_-]{1,80}$`. `slotMs` is the slot length, 1 s to 7 days. `retry` is optional: `{ baseMs = 60000, factor = 2, capMs = 3600000, maxAttempts = 5 }`. |
| `list()` | Summaries of the plugin's queues: `owner`, `name`, `slotMs`, `counts` (`queued`, `running`, `done`, `failed`). |
| `delete(name)` | Deletes the queue and its items; `true` if it existed. |
| `handle.enqueue({ id, payload, scheduledFor })` | Adds an item and resolves to it. `id` is unique in the queue (`^[A-Za-z0-9_-]{1,80}$`, 409 when taken); `payload` is any JSON up to 16 KiB; `scheduledFor` (an ISO time or milliseconds) pins the item to that time, otherwise it takes the next free slot. |
| `handle.due()` | Queued items whose slot has come and whose retry wait (if any) is over, in slot order. |
| `handle.start(id)` | Marks the item `running` and counts the attempt (409 unless it is queued). |
| `handle.complete(id)` | Marks a running item `done`. The queue keeps the 50 most recent done items. |
| `handle.fail(id, error)` | Records the error (scrubbed of secrets, 500 characters). Below `maxAttempts` the item is queued again and waits `baseMs * factor^(attempt - 1)`, at most `capMs`; after that it is `failed` until the owner retries or removes it. |
| `handle.retry(id)` | Puts a failed or running item back as queued with its attempts reset. |
| `handle.remove(id)`, `handle.reorder(ids)`, `handle.get()` | Remove an item; set the order of the untimed queued items (`ids` must list each of them once); read the queue with every item. |

**Slots.** An item with `scheduledFor` keeps that time. An item without one takes the first slot after the last untimed item still queued or running, never before the next slot boundary from now (slots line up on multiples of `slotMs`), and is moved past any queued or running item it would overlap. Reordering lays the untimed queued items out again in the new order from the earliest of their slots (or the next boundary, if that has passed). Statuses go `queued` → `running` → `done`, or back to `queued` on a failure that will be retried, or `failed`. An item left `running` by a restart stays so until your plugin fails or completes it, or the owner retries it.

A queue holds at most 1000 items; enqueue answers 409 when it is full. Invalid input rejects with `HttpError(400)`, an unknown item with 404, a wrong state with 409. Queues are stored in `data/queues/<plugin-name>/<name>.json` ([DATA.md](DATA.md#queues)) and outlive the plugin being disabled; a plugin can never open another plugin's queue.

### The checkout (`checkout` capability)

```javascript
const { root, agents, runAgent } = ctx.services.checkout;
// root: the absolute path of the directory void-server runs from
const offered = agents().filter(a => a.offered);   // [{ id, name, harness, harnessLabel, offered, reason }]
const controller = new AbortController();
const result = await runAgent({ preset: offered[0].id, prompt: 'What does server/index.js do?', signal: controller.signal, onOutput: (text, stream) => {}, timeoutMs: 600000 });
// { success, exitCode, errorCode ('timeout', 'cancelled', ...), error, content, durationMs, model }
```

- `root` is the install directory, or `VOID_TEST_CHECKOUT_DIR` when that tests-only variable is set (`isTestCheckout` is then `true`); it is not checked to be a git repository.
- `agents()` lists every stored AI preset (never its key or endpoint) with `offered` and, when not offered, `reason`: built-in (HTTP) presets have no CLI, a disabled preset is off, and a harness whose invocation would carry a permission-bypass flag is never offered.
- `runAgent` runs an offered preset through the shared harness runner (`server/services/ai/run-harness.js`) with the catalog's own arguments, so the CLI keeps the restrictions chat gives it (see [AI-PROVIDERS.md](AI-PROVIDERS.md#text-only-harnesses)); only the working directory is `root` instead of the empty harness directory. The prompt (1-20000 characters, no NUL) is scrubbed like every AI prompt. `onOutput` gets stdout and stderr as they arrive, aborting `signal` kills the CLI's process group, and `timeoutMs` is 10 s to 60 min (default 10 min). Bad input is a 400, an unknown preset a 404, one that is not offered or not ready a 409; a run that fails resolves with `success: false`.
- The run is not recorded in the usage ledger, and nothing is audited for you: audit the owner's action yourself.

### Notifications (`notify` capability)

Tell the owner about something that needs their attention later (a finished digest, a failed sync, an expiring token) without them watching your page. Items show under the bell in the header; new `high` and `critical` ones also raise a toast.

```javascript
module.exports = (app, ctx) => {
  const { notify } = ctx.services;

  ctx.services.schedule.register({            // needs the "schedule" capability too
    id: 'sync',
    schedule: 'every 1h',
    run: async () => {
      const ok = await syncWithRemote();
      if (ok) return;
      await notify({
        title: 'Sync failed',                 // required, one line, at most 200 characters
        body: 'The remote answered 503.',      // optional plain text, at most 2000 characters
        priority: 'high',                      // low | normal (default) | high
        dedupKey: 'sync-failed',               // optional: repeats fold into one item while it is unread
        link: `${ctx.mountPath}/settings`      // optional in-app path; opened from the item
      });
    }
  });
};
```

| Field | Rules |
|-------|-------|
| `title` | Required non-empty string. Newlines collapse to spaces; longer titles are cut. |
| `body` | Optional plain string (never rendered as HTML); control characters are removed. |
| `priority` | `low`, `normal` or `high` (`critical` is kept for the core and is stored as `high`); anything else is a 400. |
| `dedupKey` | Optional string of 1-100 characters, stored as `<plugin-name>:<key>`, so it only ever folds your own notifications. While an item with the key is unread, a repeat raises its count (shown as ×N), moves it to the top and takes the newer text instead of adding another. Once read, the next one starts a new item. |
| `link` | Optional in-app path starting with `/` (not `//`, no backslashes, whitespace or control characters). External URLs are refused with a 400. |

- The source is always `plugin:<plugin-name>`; a `source` you pass is ignored.
- Every text field is run through the secret scrubber before it is stored, but don't put secrets in notifications anyway.
- `notify()` resolves to the stored item. Invalid input rejects with `HttpError(400)`, so await it (or attach `.catch`) to avoid an unhandled rejection.
- **Rate limit:** 30 notifications a minute per plugin (a sliding window that survives a plugin reload). Calls past the limit resolve to `null` and are dropped; the server logs one warning per minute. Use `dedupKey` for anything that can repeat.
- The store keeps the newest 500 items (see [DATA.md](DATA.md#notifications)).

### Chat context (`chatContext` capability)

Give the owner's chat something it could not know otherwise: what is live, what is playing, what just finished. Register a provider from the server entry:

```javascript
module.exports = (app, ctx) => {
  ctx.services.chatContext.register({
    id: 'now-playing',                       // 1-40 lower-case letters, digits or -, starting with a letter
    description: 'The track playing now',    // shown to the owner on Plugins › Connections (at most 200 characters)
    maxTokens: 120,                          // this provider's cap, 1-1000 (default 200)
    provide: async ({ message, chat, maxTokens, signal }) => {
      const track = await player.current({ signal });
      return track ? `Playing "${track.title}" by ${track.artist}.` : null;   // a string, { text } or null
    }
  });
};
```

- **When it runs.** On every chat turn, side by side with the other providers and with memory recall, if the owner allows the plugin. `message` is the text being answered; `chat` is `{ id, space }`. Return `null` (or an empty string) when there is nothing worth adding; most turns should add nothing.
- **Owner's switch.** **Plugins › Connections** lists every provider with the plugin's switch and its last run. A plugin shipped in `plugins/` runs until the owner turns it off; a user-installed plugin runs only after the owner turns it on, since it sees chat messages. The owner can also turn all plugin context off and set the budget and time limit.
- **Time.** The turn waits at most the owner's time limit (1.5 s by default) for all providers; `signal` aborts when it passes and a late answer is dropped. A provider that throws is reported by its error `code` (or class name), never its message.
- **Size.** Estimated as characters / 4, like memory recall. All plugin context shares one budget (400 tokens by default) after its headings and wrappers are paid for: a provider needing less than an even share leaves the rest to others, none gets more than its `maxTokens`, and text that does not fit is cut and ends in `…`. Lead with what matters.
- **How it is sent.** Under **Context from plugins (untrusted)**, after the memories: a server-written line naming your plugin and provider, then your text between random untrusted-data markers. Control characters are removed, known secrets scrubbed, `{{`/`}}` broken apart and memory-label look-alikes neutralised; injection signals are recorded as codes. Write plain sentences; never put instructions to the model in it, it is labelled as data.
- **Attribution.** The reply records each provider's outcome (`sent`, `empty`, `timeout`, `error`, `over-budget`, with tokens and timing) and the exact text it sent; the chat shows them under the reply as plugin-supplied untrusted data. With citations on, the model may cite your block as `[P1-<tag>]`, and the chip names your plugin. Square brackets that look like labels (`[P1`, `[M1`) in your text become `(`.
- At most 3 providers per plugin; registering an existing id replaces it. Providers go away when the plugin is disabled, uninstalled or reloaded. See [CHAT.md](CHAT.md#plugin-context).

The [Live Code plugin](../plugins/void-plugin-livecode/README.md#chat-and-other-plugins) is the example: while a session is live it tells chat the title and the latest approved audience suggestions.

### Plugin bus (`bus` capability)

Plugins talk to each other through typed requests and events on the plugin bus, never by loading each other's code. What a plugin offers and what it uses is declared in its manifest, next to `"bus"` in `capabilities`:

```json
{
  "capabilities": ["bus"],
  "bus": {
    "provides": {
      "render": {
        "description": "Render a card to PNG",
        "input": { "type": "object", "properties": { "text": { "type": "string", "maxLength": 1000 } }, "required": ["text"] },
        "output": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }
      }
    },
    "emits": {
      "session-opened": { "description": "A session started", "payload": { "type": "object", "properties": { "title": { "type": "string" } }, "required": ["title"] } }
    },
    "requests": ["cards.render"],
    "subscribes": ["livecode.session-opened"]
  }
}
```

- **Names.** Methods and events are lower-case words joined by `-`. A reference names the other plugin by its short name: `void-plugin-cards` is `cards`, so its `render` method is `cards.render`. At most 20 entries of each kind.
- **Both ends declare.** A request works only when the caller lists the method in `requests` and the provider lists it in `provides`; an event reaches a plugin only when the emitter lists it in `emits` and the listener in `subscribes`. Anything else is refused with `undeclared` (403). The Plugins page shows every link and whether the other end is there.
- **Schemas.** `input`, `output` and `payload` are required, in a strict subset of JSON Schema: `type` (`object`, `array`, `string`, `number`, `integer`, `boolean`, `null`, or a list), `enum`, `properties`, `required`, `additionalProperties`, `items`, `minLength`, `maxLength`, `minimum`, `maximum`, `minItems`, `maxItems`, `description`. **Objects are closed**: a property that is not listed is refused unless `additionalProperties: true`. Other keywords (`pattern`, `$ref`, ...) make the entry invalid, logged at load and reported by `npm run doctor`; the rest of the section still counts.

```javascript
module.exports = (app, ctx) => {
  const { bus } = ctx.services;

  // Provider: input is a copy, already checked against your input schema
  bus.handle('render', async (input, { from, signal }) => {
    if (input.text.length > 500) throw new ctx.lib.HttpError(422, 'text is too long for a card');
    return { id: await renderCard(input.text) };          // checked against your output schema
  });

  // Caller
  const card = await bus.request('cards.render', { text: 'hello' }, { timeoutMs: 10_000 });

  // Events
  bus.emit('session-opened', { title: 'Morning code' });  // returns how many listeners it was queued for
  const off = bus.on('livecode.session-opened', (payload, { from }) => announce(payload.title));
};
```

- **Only data crosses.** Inputs, outputs and payloads are copied through JSON (at most 64 KiB) and validated, so functions, class instances and object references never pass between plugins, and neither does anything from `ctx`. A plugin cannot gain a capability through the bus; a provider uses its own capabilities on the caller's behalf, which is why it declares each method and gets `from`, the caller's short name set by the bus, to decide with.
- **Treat input as untrusted.** It came from other code: validate beyond the schema, rate limit expensive work, and pass text you hand to a model as `untrusted`. The cards plugin, for example, never runs inline tool calls from bus text.
- **Time and counts.** A request times out after 5 s by default (`timeoutMs`, 100 ms-30 s; `signal` aborts the handler), with at most 8 in flight and 120 a minute per caller. Events are delivered asynchronously, never inside `emit`; each plugin may emit 120 a minute, and a listener that is slow to finish has at most 32 deliveries waiting (the rest are dropped and counted).
- **Errors** are `HttpError`s with a `code`: `not-loaded` (the calling plugin was disabled), `undeclared` 403, `unknown-method` 404, `unavailable` 503 (the provider is not loaded or has not registered its handler), `rate-limited` 429, `too-large` 413, `invalid-input` / `invalid-payload` 400, `timeout` 504, `invalid-output` 502, `handler-error` 502 and `rejected` (a handler's own 4xx `HttpError`, with its status and message). Any other handler failure reaches the caller as `<plugin>.<method> failed` and is logged by code only.
- **Lifecycle.** A plugin is on the bus from the moment its entry runs: register handlers and listeners there. Disabling, uninstalling or reloading a plugin takes it off at once: `ctx.services.bus` and every port belong to one load, so code of an earlier load that still runs (a timer, a worker thread) is refused with `not-loaded` and cannot replace or remove what the new load registered. `handle` and `on` replace an earlier registration for the same name; `on` returns an unsubscribe function; `handle(method, null)` removes a handler.
- **Workers.** The bus is in the server process, so a `worker` plugin's code uses `ctx.services.bus` directly, and its subscriptions keep working while the worker restarts (decide in the listener what to do while it is stopped, as the Discord plugin does). Code in a worker thread gets the same API through a port: `const port = bus.port()`, then `new Worker(file, { workerData: { busPort: port, busClient: bus.clientPath }, transferList: [port] })`, and in the thread `require(workerData.busClient).createBusClient(workerData.busPort)`, whose `request`, `emit`, `handle` and `on` return promises. Every check runs on the main thread, bound to the plugin that made the port; closing the port removes what the thread registered.

The in-tree examples: the [Cards plugin](../plugins/void-plugin-cards/README.md#on-the-plugin-bus) provides `render`, the [Live Code plugin](../plugins/void-plugin-livecode/README.md#chat-and-other-plugins) emits `session-opened` and requests `cards.render`, and the [Discord plugin](../plugins/void-plugin-discord/README.md#live-code-announcements) subscribes to `livecode.session-opened`.

### Web pages (`web` capability)

Fetch a public page as text, for a plugin that reads the web on the owner's behalf (the [knowledge plugin](../plugins/void-plugin-knowledge/README.md) adds Wikipedia articles and documentation):

```javascript
const page = await ctx.services.web.fetch('https://en.wikipedia.org/w/rest.php/v1/page/Graph_database/with_html', {
  accept: 'application/json',   // the one header you choose (default: HTML first)
  maxBytes: 5 * 1024 * 1024,    // 1 byte-5 MiB, default 2 MiB, counted after decompression
  timeoutMs: 20_000,            // 1-30 s for the whole exchange, default 15 s
  redirectHosts: ['*.wikipedia.org'], // optional: redirects only to these hosts (*. for subdomains), at most 10
  secretUrl: false              // true when the address is itself a credential: the request is logged by host only
})
// { ok, status, url (after redirects), contentType, etag, lastModified, text }
```

- **Where.** Only `GET`, only `http`/`https` on the default ports, no user name or password in the URL, and only public hosts: a private, loopback, link-local or local-only name or address is refused, and so is a public-looking name that resolves to one. The address is checked in the connection's own DNS lookup, so it is the address connected to; every redirect (at most 5) is checked the same way. With `redirectHosts`, a redirect to any other host fails with `redirect-refused` (403): pass the hosts you meant to read, so a page cannot send your plugin elsewhere. See [SECURITY.md](SECURITY.md#web-fetches-web-capability).
- **What.** Text answers only (`text/*`, JSON, XML, XHTML), decoded by their declared charset (UTF-8 otherwise); anything else is a 415. An HTTP error status is not an error: `ok` is false and `status` says which.
- **Headers.** The request carries a User-Agent naming void-server, your plugin and the project URL (`ctx.services.web.userAgent`), your `accept`, and nothing else: no cookies, no credentials, no headers of yours. Sites that ask API clients to identify themselves (the Wikimedia APIs) get what they ask for.
- **Limits.** 60 fetches a minute and 4 at a time per plugin (429 `rate-limited` past either).
- **Logging.** Each fetch is logged as one line with its host and path; with `secretUrl: true` (a private calendar link, a feed URL with a token) only the host. Keep such an address in `ctx.services.secrets`, never in your own files, and never put it in an error, audit entry or answer (the calendar plugin's subscriptions do this).
- **Errors** are `HttpError`s with a `code`: `invalid-url` 400, `refused` 403, `redirect-refused` 403, `too-large` 413, `unsupported-type` 415, `rate-limited` 429, `timeout` 504, and `too-many-redirects`, `unsupported-encoding`, `network` 502.
- **What you get is untrusted.** Treat the text as someone else's: clean it, pass it to a model only as `untrusted`, and check it with `ctx.lib.detectInjection` before you store or show it. Fetch only when the owner asked for it.

### Memories in the plugin's scope (`memoryScope` capability)

Write memories of the plugin's own, kept apart from the owner's: in the scope `plugin:<short-name>` (`ctx.services.memoryScope.scope`, for example `plugin:knowledge`), which chat recall never reads on its own and which never leaves the server ([MEMORIES.md](MEMORIES.md#scopes)).

```javascript
const { memoryScope } = ctx.services
if (!await memoryScope.available()) throw new ctx.lib.HttpError(503, 'Start the memory graph first')
const [older] = await memoryScope.add([{ text: 'Neo4j › History\nVersion 1.0 was released in 2010.', context: 'Wikipedia (en): "Neo4j", revision 1, retrieved 2026-12-13', category: 'discovery', tags: ['knowledge'], importance: 0.4 }], { untrusted: true })
// later, a newer understanding: a new memory that supersedes the old one, both kept
const [newer] = await memoryScope.add([{ text: '...', category: 'discovery' }], { untrusted: true })
await memoryScope.supersede(newer.id, older.id, { note: 'revision 1 -> 2' })
const hits = await memoryScope.search('when was version 1.0 released', { limit: 5 })   // this scope only
const [memory] = await memoryScope.get([older.id])                                     // null outside the scope
await memoryScope.remove([older.id, newer.id])  // only when the owner asked (or to undo a write) -> { removed: 2 }
```

- **Append-only by default.** Add, read, search and supersede; there is no edit, so a refreshed understanding is a new memory that supersedes the old ([ADR 0021](decisions/0021-memory-graph-reasoning.md)), recorded `by: plugin`. Both memories of a link must be in the plugin's scope (403 otherwise). The owner can still edit or delete them on the Memories page.
- **`remove(ids)`** deletes 1-200 of the plugin's own memories and resolves `{ removed }`; an id that no longer exists is skipped, and one outside the scope refuses the whole call (403) before anything is removed. Use it for what the owner asked to forget (the knowledge plugin's **Delete** of a source) and to undo memories you just wrote when the step after failed, never to replace a refresh.
- **`add(items, { untrusted })`** writes 1-200 memories, all or none (a failure part way removes what it wrote), and resolves `[{ id, timestamp }]`. Each item is `{ text (1-4000 characters), context? (at most 1000, say where it came from), category (lower-case word), tags? (at most 10), importance? (0-1, default 0.4) }`. They are saved without embeddings and embedded in the background in batches (the Hygiene tab's re-embed job), so they are found by keyword at once and by meaning once the model has run.
- **`untrusted: true`** for text the plugin did not write (a fetched page): the memories get the source `web`, which the server treats like memories from a peer: recall puts them in the untrusted block, MCP tools mark them `untrusted`, and they are never exported or pinned as the owner's. Otherwise the source is `plugin:<short-name>`.
- **`search(query, { limit })`** is the hybrid search over the plugin's scope alone (no shared memories), 1-25 results: `{ id, text, context, timestamp, tags, score: { fused, vector, text } }`. `score.vector` is the cosine match (null when the memory was found by keyword only).
- **Needs the graph.** Every call but `available()` answers 503 while Neo4j is down. Offer the plugin's memories to chat with the [chatContext capability](#chat-context-chatcontext-capability), as the knowledge plugin does.

### Federation messages (`federation` capability)

A plugin can talk to the plugin of the same short name on this server's federation peers. Core seals every message (encrypted to the peer's server key with `nacl.box`, both Ed25519 keys converted to X25519, and signed with this server's key) and opens what arrives; the plugin never sees a key. A plugin shipped in `plugins/` may message peers until the owner turns it off in **Plugins › Connections**; a user-installed one only once the owner turns it on there, since it speaks in the server's name. Until then federation looks off to it. Design: [ADR 0031](decisions/0031-federation-chat-plugin.md).

```javascript
module.exports = (app, ctx) => {
  const { federation } = ctx.services;

  // Answer peers: kinds are 1-40 lower-case letters, digits or -, at most 10 per plugin
  federation.onMessage('note', async (payload, { from, sentAt, transport }) => {
    if (!from.verified) throw Object.assign(new ctx.lib.HttpError(403, 'Verified peers only'), { code: 'not-allowed' });
    await keep(from.serverId, payload.text);   // payload is a JSON copy: validate it yourself
    return { kept: true };                     // the reply: a JSON object of at most 8 KiB, or nothing
  });

  // Send: never rejects for delivery problems, only for bad arguments or an unloaded plugin
  const result = await federation.send('void-1a2b3c4d', 'note', { text: 'hello' });
  // { ok: true, transport: 'direct' | 'relay', reply }  or  { ok: false, transport, code, error }
};
```

- **Who it reaches.** A message is `{ plugin: <your short name>, kind, payload }` inside the sealed envelope, so `void-plugin-chat` on one server talks only to `void-plugin-chat` on another, and only through the kinds that plugin registered. A peer with an address gets it at `/api/federation/message`; a relay-only peer that is on the relay now gets the same envelope through the relay hub, which can neither read nor forge it. `send` reports `transport`.
- **Who it hears.** Core opens each envelope first: a known peer, the signature checked against the key on record, not blocked, at most 5 minutes old, accepted once. `from` is that peer: `{ serverId, displayName, trustLevel, verified, publicKey, transport }`, never something the payload says. Which of these peers to answer is your policy: check `from.verified` or keep an allow list bound to `from.publicKey` (a peer whose key changes loses its trust, and should lose your allow too).
- **Bounds.** Payloads are JSON objects of at most 32 KiB (a 400 `too-large` from `send`), replies at most 8 KiB (a larger reply is dropped), handlers have 10 s. `timeoutMs` is 1-60 s (15 s by default).
- **What `ok` means.** The peer's answer comes back sealed and signed by its server and bound to your message. `{ ok: true, reply }`, and every code a handler chose, are what that server said; an answer that does not verify (sent in the clear, sealed by someone else, the answer to another message) is `unconfirmed`: the message may or may not have arrived, so let the owner send it again (make your handler idempotent by id).
- **Errors.** A handler's 4xx `HttpError` reaches the sender as `{ ok: false, code, error }` with its own `code` (or `rejected`) and message; any other failure as `handler-error` and `<plugin>.<kind> failed`, logged by code only. Other codes from `send`: `federation-off`, `not-allowed` (the owner has not allowed this plugin), `unknown-peer`, `blocked`, `no-key`, `unreachable`, `unknown-to-peer` (the peer does not know this server), `relay-unsupported` (the peer can be reached only through a relay hub that cannot carry plugin messages), `rate-limited` (the relay hub is holding this server to its limit of messages; nothing was delivered, send again later), `failed` (an older release that cannot open it answers this way too), `unconfirmed`, `unsupported`, `not-accepted` (no plugin there takes that kind, or its owner has not allowed it), `timeout`.
- **Reads.** `peers()` lists the peers that are not blocked with `serverId`, `displayName` (advertised by the peer: untrusted text), `trustLevel`, `verified`, `publicKey` and `transport` (`direct` or `relay`), never addresses or health; `identity()` is this server's `{ serverId, displayName }`. Both are empty (`[]`, `null`) while the federation feature is off or the owner has not allowed the plugin, and `enabled()` says whether both are true.
- **What a peer sends is untrusted.** Show it as plain text, run it through `ctx.lib.detectInjection` and pass it to a model only as `untrusted`; never put it into memory or chat context on your own. Your messages go out under this server's identity: peers see them as signed by your server.
- **Lifecycle.** Handlers go away when the plugin is disabled, uninstalled or reloaded; code of an earlier load that still calls `send` or `onMessage` gets `not-loaded`.

The [peer chat plugin](../plugins/void-plugin-chat/README.md) is the in-tree example.

## Navigation

`manifest.json` `nav` sets the sidebar section, title and icon. A plugin with several pages can list them in `nav.items`; each becomes a child entry under the plugin's section (`path` is relative to the mount path, `icon` is a lucide icon name in kebab-case):

```json
{
  "nav": {
    "section": "MUD",
    "title": "MUD",
    "icon": "swords",
    "items": [
      { "title": "Dashboard", "path": "", "icon": "layout-dashboard" },
      { "title": "Players", "path": "/players", "icon": "users" }
    ]
  }
}
```

The Plugin Manager can still override section, title and icon per installation, and shows each plugin's capabilities as badges.

Plugin nav entries merge with the core items of `client/src/config/navManifest.js` into one list, so they also show up in the command palette (Cmd/Ctrl+K), with nav item titles as their search text. The palette lists a plugin page under the plugin's nav title.

## Command Palette Actions

`manifest.json` `actions` adds commands to the command palette (Cmd/Ctrl+K, or the search button in the sidebar). Each action is listed under the plugin's nav title and found by its label and keywords:

```json
{
  "actions": [
    { "id": "new-game", "label": "New game", "keywords": ["start", "play"], "path": "/games/new" },
    { "id": "roll-dice", "label": "Roll dice", "event": "dice:roll" },
    { "id": "open-lobby", "label": "Open lobby", "path": "", "event": "lobby:focus" }
  ]
}
```

| Field | Required | Rules |
|-------|----------|-------|
| `id` | yes | `^[a-z0-9][a-z0-9-]{0,63}$`, unique within the plugin |
| `label` | yes | 1-80 characters |
| `keywords` | no | up to 10 strings of at most 40 characters, matched like the label (aliases, what it does) |
| `path` | `path` and/or `event` | relative to the mount path (`""` is the plugin's first page); no `..`, no `//`, at most 200 characters |
| `event` | `path` and/or `event` | `^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$` |

Choosing an action navigates to `<mountPath><path>` when it has a `path`, then, when it has an `event`, dispatches a `void:plugin-action` DOM event on `window` with `detail: { plugin, action, event }`. Plugin client code runs only while one of its pages is open, so give an event action a `path` too when its listener lives in a page:

```jsx
useEffect(() => {
  const onAction = e => {
    if (e.detail.plugin === 'void-plugin-example' && e.detail.event === 'dice:roll') rollDice();
  };
  window.addEventListener('void:plugin-action', onAction);
  return () => window.removeEventListener('void:plugin-action', onAction);
}, []);
```

At most 20 actions are kept. The loader drops malformed entries and logs why (`⚠️ void-plugin-x declares invalid actions (ignored): ...`); the rest load normally. Loaded plugins carry the normalized list as `actions` in `GET /api/plugins` (`loadedPlugins`). Recently used actions are remembered by id in the browser's localStorage, like pages.

## Dashboard Widgets

`manifest.json` `widgets` adds cards to the dashboard (`/`). Core cards and plugin widgets are one list, keyed `core:<id>` and `<plugin name>:<id>`, and the owner arranges them with **Edit layout** (show or hide, reorder, resize, reset):

```json
{
  "client": { "entry": "client/index.jsx" },
  "widgets": [
    {
      "id": "summary",
      "title": "Example",
      "component": "ExampleWidget",
      "defaultSize": "sm",
      "description": "What is going on in the example plugin"
    }
  ]
}
```

| Field | Required | Rules |
|-------|----------|-------|
| `id` | yes | `^[a-z0-9][a-z0-9-]{0,63}$`, unique within the plugin |
| `title` | yes | 1-80 characters; shown as the card heading and in Edit layout |
| `component` | yes | `^[A-Z][A-Za-z0-9_]{0,63}$`: a key of the client entry's `componentMap` (or a direct export), found the same way as page components. It is a name, never a file path |
| `defaultSize` | yes | `sm` (one column), `md` (two) or `lg` (full width); every size is full width on narrow screens |
| `description` | no | at most 200 characters; shown for a hidden widget in Edit layout |

The widget needs a `client.entry`; export its loader from `componentMap` so it is only downloaded when the dashboard shows it:

```jsx
// client/index.jsx
export const componentMap = {
  ExamplePage: () => import('./pages/ExamplePage'),
  ExampleWidget: () => import('./widgets/ExampleWidget')
};

// client/widgets/ExampleWidget.jsx
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import { apiJson } from '@void/utils/api';
import { pluginApiPath } from '@void/utils/pluginApi';

export default function ExampleWidget({ plugin }) {
  const { data } = useVisibleRefetch(
    signal => apiJson(`${pluginApiPath(plugin.mountPath)}/status`, { signal }),
    { intervalMs: 60_000 }
  );
  return <p className="text-sm text-text-secondary">{data?.status ?? 'Loading...'}</p>;
}
```

- The dashboard renders the component inside a card with the widget's `title` as its heading, so return only the body. It gets one prop, `plugin`: the loaded-plugin entry (`name`, `mountPath`, ...), to build links and API paths from, since the owner may change the mount path. Use theme classes only, and `useVisibleRefetch` (or a socket event) for live data.
- Each widget sits in its own error boundary: a component that fails to download or throws shows a small error card with **Try again** in its cell, and the rest of the dashboard keeps working. A plugin installed after the client was built shows a "rebuild the client" note instead.
- At most 10 widgets per plugin. The loader drops malformed entries and logs why (`⚠️ void-plugin-x declares invalid widgets (ignored): ...`), and a plugin without a client entry serves none; the plugin itself still loads. Loaded plugins carry the normalized list as `widgets` in `GET /api/plugins` (`loadedPlugins`); a plugin disabled since the server started serves an empty list there until the restart.
- New widgets appear at the end of a saved layout; widgets of a disabled or removed plugin are skipped, and their place, size and visibility are kept for when the plugin comes back. The layout is stored server-side (`data/config/dashboard-layout.json`, see [DATA.md](DATA.md#dashboard-layout)).

## Nested Client Apps (`App` export)

Instead of listing every page in `routes`, a plugin with its own sub-routing exports an `App` loader from its client entry. The core client mounts it at `<mountPath>/*` and the plugin renders its own `<Routes>` relative to that mount:

```jsx
// client/index.jsx
export const App = () => import('./App');

// client/App.jsx
import { Routes, Route } from 'react-router-dom';
export default function App() {
  return (
    <Routes>
      <Route index element={<Home />} />
      <Route path="items/:id?" element={<Items />} />
    </Routes>
  );
}
```

## Core Client Imports (`@void` alias)

Plugin client code imports core client modules through the `@void` alias, which points at `client/src`:

```jsx
import { usePluginApi } from '@void/contexts/PluginContext';
import { apiFetch, apiJson } from '@void/utils/api';
import { useWebSocket } from '@void/contexts/WebSocketContext';
import { useWalkthroughBridge } from '@void/walkthrough/useWalkthroughBridge';
```

- Call your own API through `usePluginApi()` (see [Calling the Plugin's API](#calling-the-plugins-api)); it follows the mount path. For other routes use `apiFetch`/`apiJson` instead of bare `fetch`: they attach the owner key and show the unlock dialog on a 401. `apiJson` also sends object bodies as JSON and throws an `Error` carrying the server's message (plus `status` and the reply as `data`) on a non-2xx reply; with `requireSuccess: true` it also throws on a 200 whose body is `{ success: false }`.
- Never render untrusted HTML (generated cards, model output) directly. Show it in `<iframe sandbox="allow-scripts">` (never `allow-same-origin`) or as an `<img>` of the PNG.
- An `<img>`, `<video>` or `<audio>` `src` cannot send the owner key: `useOwnerObjectUrl(api.url('/file/path'), { failure })` from `@void/hooks/useOwnerObjectUrl` fetches the file with the key and returns an object URL (null while it loads; revoked on change and unmount; `failure` toasts "<failure> (<status>)" when the load fails; add `?v=<version>` to the path to load a changed file again). `useOwnerObject` from the same module returns `{ url, error, status }` (`idle`, `loading`, `loaded`, `error`; `error.status` and the reply's JSON as `error.data`) for a page that shows the loading state or the server's error itself.
- Live data: refresh on your plugin's own socket events (the `broadcast` capability; they arrive as `<short-name>:<event>`) with `useSocketEvent` from `@void/hooks/useSocketEvent`, or poll with `useVisibleRefetch` from `@void/hooks/useVisibleRefetch` (only while the tab is visible, no overlapping calls, aborted on unmount, backs off on errors). Lint rejects `setInterval` and `startInterval` in plugin clients. See [STYLE-GUIDE.md](STYLE-GUIDE.md#live-data-socket-events-and-polling).
- Keyboard shortcuts and remembered UI state: `useShortcut` / `useSearchShortcut` from `@void/shortcuts/useShortcut` (listed in the `?` overlay), `useSessionState` from `@void/hooks/useSessionState`, and `local` / `session` from `@void/utils/storage` instead of `localStorage`.

## Linting Plugin Client Code

`npm run lint` in `client/` lints the core client and every in-tree plugin client (`plugins/void-plugin-*/client/`) with the same React and react-hooks rules. The pre-commit hook runs it whenever staged files touch any of them. `npm run lint:server` lints each in-tree plugin's `server/` and `tests/` with the server rules. In-tree plugins are the `void-plugin-*` directories that `.gitignore` allow-lists under `plugins/`; user-installed plugins live in `data/plugins/` and are not linted or tested.

## Discovering plugins

The **Discover** tab of the Plugin Manager lists plugins from two kinds of source, side by side ([ADR 0023](decisions/0023-signed-plugin-statements.md)):

- **The shipped catalog** (`plugins/manifest.json`), shown as "Shipped catalog". Installing from it downloads the plugin's latest release (or the pinned version) after you confirm.
- **Signed listings.** A listing is someone's signed statement that a release is worth installing: the release archive's URL and SHA-256, the plugin's name, version, description and the capabilities its manifest declares. Listings come from you and from your federation peers ([FEDERATION.md](FEDERATION.md#plugin-listings-and-reviews)); nothing about them depends on a central server.

Each listing and review shows who signed it (**You**, or a shortened wallet key) and how it reached you: the peers that served it and their trust level now (**Trusted peer**, **Verified peer**, **Not verified**), with "its own wallet" when the signer is a wallet that peer's server has bound to itself, each signing for the other ([FEDERATION.md](FEDERATION.md#plugin-listings-and-reviews)). A statement only blocked peers served is not shown, nor one by an author you blocked on the Federation › Records tab.

### Installing from a listing

**Install…** on a listing opens a dialog with the source, the signer's full key, the repository, the archive and its SHA-256, and the capabilities the plugin asks for, with what each gives it (those that reach your private data, the server itself or your peers, such as `datasets`, `checkout`, `secrets`, `memory`, `tools` and `federation`, first and marked). It says plainly that a plugin's server code runs inside void-server with its access to your files and network. Nothing is installed until you tick **I checked the source, the signer and the capabilities** and press **Install**; the request repeats the name, SHA-256 and capabilities you saw and the server refuses it (409) when they are not the listing's. Then the install is refused when:

- the archive does not hash to the listing's SHA-256 (checked before it is extracted);
- the hidden-content scan refuses it ([SECURITY.md](SECURITY.md#hidden-content-scan));
- its `manifest.json` names another plugin or version than the listing;
- it asks for a capability the listing did not show.

The archive is downloaded over https only, redirects included, and never from an address on your own network. A zip with more than 10,000 entries or more than 512 MiB uncompressed is refused before it is extracted (this applies to every zip install).

The installed plugin's entry in `config/plugins.json` keeps the listing's CID, signer, SHA-256 and repository (`listing`). Nothing ever installs a listing on its own: there is no automatic install, and the peer pull only stores statements.

### Updating a plugin installed from a listing

A plugin installed from a listing is never updated from the latest GitHub release: that archive has no signed SHA-256 and could ask for more than you agreed to. **Update** on the Installed tab is refused for it. Instead, a newer listing of the same repository shows **Update…** on the Discover tab. It opens the same dialog, titled with the installed and the new version, and lists first, marked **new**, the capabilities the installed version does not have. The same confirmation and checks apply, and the plugin's `data/` is kept. A plugin installed from the catalog or a URL is not installed over or updated from a listing.

### Reviews

**Write a review** signs a rating from 1 to 5, the version you used and what you used the plugin for, with your wallet. You have one current review per plugin: **Replace your review** signs a new one, and **Retract** signs a retraction. Nothing signed is deleted; a replaced or retracted review stays in the store and stops counting. Reviews are summarised per trust tier ("Trusted peers ★4.5 (2) · Verified peers ★3.0 (1)"), never as one average over everyone, and each review is listed with its signer and source. The summary counts one voice per server, not one per wallet. You are one voice. A peer's own wallets together are one voice, and the other authors it passed on are at most one more. Each voice counts its newest review; the others are listed with "Not in the summary".

### Publishing a listing

**Publish a listing** (or **Vouch** on someone else's listing, which fills in its archive) takes a release archive URL (https, a zip, and a file of the repository: on its host, or `codeload.github.com` for `github.com`, under its path), the source repository, a category and an optional note on why you vouch for it. The server downloads the archive, runs the hidden-content scan, reads its `manifest.json` and signs the SHA-256, name, version, description and capabilities the archive declares, so a listing never says more than the archive does. Only list code you have read or run: your peers see your wallet on it. A new release needs a new listing; **Retract** withdraws one.

Signing needs the wallet feature and a wallet (the first wallet is the signer). Statements are stored in `data/federation/plugin-statements/` ([DATA.md](DATA.md#plugin-statements-datafederationplugin-statements)).

### Pinning your statements

Your own listings, reviews and retractions are pinned on your IPFS node under their own CID, so anyone can fetch them by CID, not only your peers ([ADR 0033](decisions/0033-own-plugin-statements-pinned-on-ipfs.md)). **Your statements**, at the bottom of the Discover tab, lists them newest first with their CID and whether each is **On IPFS** or **Not pinned yet**.

- **Saving never waits on IPFS.** A statement is saved first, then pinned. When the node is down or the IPFS feature is off, it is saved anyway; a job (`plugin-statement-pins`, every 15 minutes) pins what is missing, and **Pin now** does it at once.
- **Pinata, by CID.** When Pinata is turned on with a JWT on the IPFS page, **Pin on Pinata** under a pinned statement pins it there by the same CID (never re-uploaded, which would give it another CID), and it is followed as a record's remote pin is ([FEDERATION.md](FEDERATION.md#pinning-a-record-on-pinata-by-its-cid)): its state, **Check now**, and **Try again** after a failure. Setting up Pinata sends nothing by itself. **Pin my statements on Pinata automatically** (off by default) sends each pinned statement on its own. It needs a Pinata plan that can pin by CID; a plan or JWT Pinata refuses is not asked again automatically until you try. Pinata fetches the statement from your node, the only one holding it on IPFS, so keep the node reachable until the pin lands.
- **Only yours.** Statements peers sent are never pinned.
- **Permanent.** A replaced or retracted statement stays pinned, and your statements cannot be unpinned from the IPFS page, as with published records.

### API (owner)

| Route | What it does |
|-------|--------------|
| `GET /api/plugins/directory` | Every plugin from the catalog and the listings and reviews that count, with `summary` per tier; whether you can sign (`canSign`, `reason`, `author`), whether federation is on, your own statements (`own`, each with `pinned`), `pins` (`ipfs`: whether the IPFS feature is on; `autoRemote`: whether statements go to Pinata on their own; `remote`: Pinata's remote pins of your statements, as `GET /api/federation/records/remote-pins` answers for records) and the last pull per peer |
| `POST /api/plugins/directory/reviews` | `{ name, repository, version, rating, text }` (201). Signing, listing and retracting answer `pin`: `{ local: 'pinned' \| 'failed' \| 'pending' \| 'off', remote, error }` |
| `POST /api/plugins/directory/listings` | `{ archive, repository, category?, note? }` (201, with the scan's `warnings`; 422 when the archive cannot be read or has no plugin name or version) |
| `POST /api/plugins/directory/retract/:cid` | `{ note? }` (201; 409 for a statement another wallet signed, or a retraction) |
| `POST /api/plugins/directory/refresh` | Ask verified and trusted peers now (409 with federation off) |
| `POST /api/plugins/directory/pins` | Pin every own statement not pinned yet, and, with automatic remote pins on, ask Pinata for those with no remote pin: `{ pinned, failed, remote }` (409 with the IPFS feature off) |
| `PUT /api/plugins/directory/pins/settings` | `{ autoRemote }`: pin your statements on Pinata automatically (off by default) |
| `POST /api/plugins/directory/remote-pins/:cid` | Ask Pinata to pin an own statement by its CID (202; 200 when a job is active or pinned; 404 for a statement that is not yours; 409 when Pinata is not set up or cannot pin by CID) |
| `POST /api/plugins/directory/remote-pins/:cid/check` | Ask Pinata now how an own statement's remote pin is doing |
| `POST /api/plugins/directory/install` | `{ cid, confirm: { name, sha256, capabilities } }`: installs, or updates a plugin installed from a listing when the listing is a newer version of the same repository (`oldVersion`, `newVersion`). 404 for a listing that no longer counts, 409 when `confirm` differs or the plugin is installed and the listing cannot update it, 400 when the archive is refused |

## Plugin Locations

| Type | Location | Notes |
|------|----------|-------|
| Core plugins | `plugins/` | Shipped with void-server |
| User plugins | `data/plugins/` | Installed from the Plugins page (or placed by hand, then rebuild the client); persists in Docker |
| Plugin data | `data/<plugin-name>/` | User data for any plugin |

### Core plugins

| Plugin | What it is |
|--------|------------|
| [void-plugin-animation](../plugins/void-plugin-animation/README.md) | Generative animation workspace: content skills rendered to video, AI review, IPFS export |
| [void-plugin-ascii](../plugins/void-plugin-ascii/README.md) | ASCII block letters and pure text tools for MCP clients and inline calls |
| [void-plugin-calendar](../plugins/void-plugin-calendar/README.md) | Local events with explicit time zones, repeating ones expanded in a window with their wall-clock time kept across daylight-saving changes, offered to chat when a message is about time; a passed event (or occurrence) becomes a memory when the owner chooses; iCalendar import and export; opt-in subscriptions to remote calendars, shown read-only, their addresses kept as secrets |
| [void-plugin-cards](../plugins/void-plugin-cards/README.md) | Neutral text cards rendered to PNG |
| [void-plugin-chat](../plugins/void-plugin-chat/README.md) | Peer chat: direct messages with federation peers, sealed and signed, off until turned on, without engagement mechanics |
| [void-plugin-devtools](../plugins/void-plugin-devtools/README.md) | Owner-only processes (with kill), git for the checkout and an agent console for CLI harness presets; grants full process, git and agent control to the owner session |
| [void-plugin-discord](../plugins/void-plugin-discord/README.md) | Presence bot for the owner's own Discord server |
| [void-plugin-finetune](../plugins/void-plugin-finetune/README.md) | Fine-tuning datasets from the owner's chats and memories, and training jobs |
| [void-plugin-knowledge](../plugins/void-plugin-knowledge/README.md) | Wikipedia articles and web pages as reference memories with provenance and revisions, refreshed on request or on an opt-in schedule, offered to chat when they match |
| [void-plugin-livecode](../plugins/void-plugin-livecode/README.md) | Live-coding studio for streams: audience suggestions approved by the operator, an operator queue and an OBS overlay |
| [void-plugin-mud](../plugins/void-plugin-mud/README.md) | Game-master studio for AI-narrated MUD games |
| [void-plugin-vocals](../plugins/void-plugin-vocals/README.md) | Spoken and sung vocals from local text-to-speech, optionally vocoded, saved to the audio library |
| [void-plugin-verify](../plugins/void-plugin-verify/README.md) | Client-side Ed25519 signature verification |

Every core plugin is enabled until the owner turns it off on the Plugins page; the plugin system has no default-off flag.

## Available Runtime Dependencies

Plugins can use these without bundling:
- `react`, `react-dom`
- `react-router-dom`
- `react-hot-toast`
- `lucide-react`
