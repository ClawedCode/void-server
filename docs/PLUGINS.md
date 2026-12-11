# Plugin Development

Guide for developing void-server plugins.

## Plugin Structure

```
void-plugin-example/
├── client/
│   ├── index.jsx              # Client entry + exports
│   └── pages/
│       └── ExamplePage.jsx    # Page components
├── server/
│   └── index.js               # Express routes
├── manifest.json              # Plugin metadata
├── package.json
└── README.md
```

## manifest.json

```json
{
  "name": "void-plugin-example",
  "version": "1.0.0",
  "description": "Example plugin description",
  "server": {
    "entry": "server/index.js"
  },
  "client": {
    "entry": "client/index.jsx",
    "routes": [
      {
        "path": "",
        "component": "ExamplePage",
        "title": "Example"
      }
    ]
  },
  "nav": {
    "section": null,
    "title": "Example",
    "icon": "box"
  },
  "defaultMountPath": "/example",
  "dependencies": {
    "runtime": ["react-hot-toast", "lucide-react"]
  }
}
```

- `name` must start with `void-plugin-` and match `^[A-Za-z0-9_-]{1,80}$`; it names the plugin's data directory (`data/<name>/`). Plugins with any other name, or with a `manifest.json` that does not parse, are skipped with a log line (other plugins still load).
- `bodyLimit` (optional, for example `"4mb"` or `"512kb"`, at most `16mb`) raises the JSON body size cap for requests under the plugin's `ctx.apiPath`. Without it plugin routes share the core 100 kB cap. Core parses request bodies before any plugin router runs, so a plugin's own `express.json({ limit })` cannot raise the cap on its own.

## Client Entry (index.jsx)

```jsx
export { default as ExamplePage } from './pages/ExamplePage';

export const routes = [
  { path: '', component: 'ExamplePage', title: 'Example' }
];

export const defaultNav = {
  section: null,
  title: 'Example',
  icon: 'box'
};

export const componentMap = {
  ExamplePage: () => import('./pages/ExamplePage')
};
```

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

## Server Entry and the Plugin Context

The server entry exports a function (sync or async) that receives the Express `app` and a `ctx` object. An async entry is awaited before the server starts listening; if it throws or rejects, the plugin is logged and skipped. Mount routes under `ctx.apiPath` (`/api` plus the mount path).

```javascript
// server/index.js
module.exports = async function plugin(app, ctx) {
  const { express } = ctx.services;
  const { asyncRoute, assertSafeId, resolveInside } = ctx.lib;

  const router = express.Router();
  router.use(ctx.guards.requireOwner);   // owner key required for every route
  router.use(express.json());

  router.get('/status', (req, res) => res.json({ success: true, status: 'ok' }));

  router.post('/things/:id', asyncRoute(async (req, res) => {
    const id = assertSafeId(req.params.id);            // throws HttpError(400) when unsafe
    const file = resolveInside(ctx.dataDir, 'things', `${id}.json`);
    // ... read or write `file` ...
    res.json({ success: true });
  }));

  app.use(ctx.apiPath, router);
};
```

Express 4 does not catch rejected promises: wrap async handlers in `ctx.lib.asyncRoute()` and throw `new ctx.lib.HttpError(status, message)`; the core error handler answers `{ success: false, error }` with that status.

### ctx reference

| Field | Description |
|-------|-------------|
| `ctx.mountPath` | URL mount path, for example `/mud` |
| `ctx.apiPath` | API prefix, `/api` plus the mount path, for example `/api/mud` |
| `ctx.dataDir` | `data/<plugin-name>/`, created for you |
| `ctx.services.express` | The `express` module (`express.Router()`, `express.json()`), so a plugin needs no copy of its own |
| `ctx.services.browserService`, `ctx.services.ffmpegService` | Existing core services (always present) |
| `ctx.services.ai` | `{ generate(prompt, { tier, system, json }) }`, only with the `ai` capability |
| `ctx.services.render` | `{ htmlToPng(html, options) }`, only with the `render` capability |
| `ctx.services.broadcast` | `broadcast(event, payload)`, only with the `broadcast` capability |
| `ctx.guards.requireOwner` | Express middleware that demands the owner key (see [SECURITY.md](SECURITY.md)) |
| `ctx.lib` | `assertSafeId`, `isSafeId`, `resolveInside`, `asyncRoute`, `HttpError`, `rateLimit` (express-rate-limit), `readJson`, `writeJsonAtomic`, `updateJson` |
| `ctx.log` | `info`, `warn`, `error` loggers prefixed with the plugin's short name |

Plugin code must not `require` anything under `server/`; everything it may use arrives through `ctx`. Services are capability-scoped: a service whose capability is not declared is `undefined`.

### Safe paths and ids

Persist JSON with `ctx.lib.writeJsonAtomic(file, data, { mode })`: it writes a temp file, fsyncs it and renames it over the target, and queues writes to the same file, so a crash or a concurrent request never leaves a half-written file. `ctx.lib.readJson(file, fallback)` returns `fallback` only when the file is missing (a corrupt file throws), and `ctx.lib.updateJson(file, fallback, current => next)` runs read-modify-write cycles one at a time.

Ids that arrive in a request must pass `ctx.lib.assertSafeId` (`^[A-Za-z0-9_-]{1,80}$`), and every path under the data directory must be built with `ctx.lib.resolveInside(base, ...parts)`, which throws if the result would leave `base`. Ids such as `constructor` or `__proto__` are valid ids, so when looking up a record in a plain object by request id, use `Object.hasOwn(obj, id)`.

## Capabilities

Plugins declare what they need in `manifest.json`; unknown names are ignored with a warning.

```json
{ "capabilities": ["ai", "render", "broadcast", "walkthrough"] }
```

| Capability | Effect |
|------------|--------|
| `ai` | `ctx.services.ai.generate(prompt, { tier, system, json })` runs the prompt through the configured AI provider. `tier` is the provider's model type (`light`, `medium` by default, or `deep`); `json: true` parses the reply (a fenced block is accepted) into an object. A missing, disabled or failing provider throws `HttpError(503, "AI provider unavailable: <reason>")`; unparseable JSON throws a 502. |
| `render` | `ctx.services.render.htmlToPng(html, { width = 1080, height = 1350, delayMs = 0, timeoutMs = 30000 })` returns a PNG `Buffer` from a sandboxed chromium. Page scripts may run, but all network requests except `data:` URLs are blocked, as are WebSockets, popups and local files (see [SECURITY.md](SECURITY.md)). At most two pages render at once. When chromium cannot start the call rejects: save your HTML first and answer `503 Renderer unavailable: ...`. |
| `broadcast` | `ctx.services.broadcast(event, payload)` emits `<plugin-short-name>:<event>` (for example `mud:game:progress`) over Socket.IO to the owner only, meaning sockets that authenticated with the owner key. Send small payloads such as ids and names, never whole documents. |
| `walkthrough` | The plugin's `walkthroughs/*.json` scenarios are listed read-only by the core walkthrough service. See [WALKTHROUGHS.md](WALKTHROUGHS.md). |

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

## Nested Client Apps (`App` export)

Instead of listing every page in `client.routes`, a plugin with its own sub-routing exports an `App` loader from its client entry. The core client mounts it at `<mountPath>/*` and the plugin renders its own `<Routes>` relative to that mount:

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
import { apiFetch, apiJson } from '@void/utils/api';
import { useWebSocket } from '@void/contexts/WebSocketContext';
import { useWalkthroughBridge } from '@void/walkthrough/useWalkthroughBridge';
```

- Use `apiFetch`/`apiJson` instead of bare `fetch` for owner-only routes: they attach the owner key and show the unlock dialog on a 401. `apiJson` also sends object bodies as JSON and throws an `Error` carrying the server's message on a non-2xx reply.
- Never render untrusted HTML (generated cards, model output) directly. Show it in `<iframe sandbox="allow-scripts">` (never `allow-same-origin`) or as an `<img>` of the PNG.
- An `<img src>` cannot send the owner key: fetch the image with `apiFetch` and use an object URL.

## Linting Plugin Client Code

`npm run lint` in `client/` lints the core client and the MUD plugin client (`plugins/void-plugin-mud/client`) with the same React and react-hooks rules. The pre-commit hook runs it whenever staged files touch either.

## Plugin Locations

| Type | Location | Notes |
|------|----------|-------|
| Core plugins | `plugins/` | Shipped with void-server |
| User plugins | `data/plugins/` | Installed via UI, persists in Docker |
| Plugin data | `data/<plugin-name>/` | User data for any plugin |

## Available Runtime Dependencies

Plugins can use these without bundling:
- `react`, `react-dom`
- `react-router-dom`
- `react-hot-toast`
- `lucide-react`

Declare in manifest.json:
```json
{
  "dependencies": {
    "runtime": ["react-hot-toast", "lucide-react"]
  }
}
```
