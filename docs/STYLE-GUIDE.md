# Style Guide

Code conventions and standards for void-server development.

## General Rules

- **No hardcoded colors** - use CSS variables (`var(--color-primary)`) or Tailwind theme classes (`text-primary`)
- **No `window.alert`** - use `toast` from react-hot-toast
- **No `window.confirm`** - use `confirm()` from the UI kit (`client/src/components/ui`), a promise-returning dialog
- **No try/catch** where avoidable - let errors propagate naturally
- **Functional components** - prefer functions over classes
- **Responsive design** - use Tailwind responsive prefixes (sm:, md:, lg:)
- **Test IDs** - add `data-testid` attributes to interactive elements (see below)
- **API calls through `apiJson`** - pages and components call the server with `apiJson` from `client/src/utils/api.js` (object bodies sent as JSON, the owner key attached, a non-2xx reply thrown as an `Error` with the server's message, `status` and parsed body as `data`; pass `requireSuccess: true` for a route that answers a failure with a 200 and `{ success: false }`). Show a failure with `toast.error(err.message)`, or `<LoadError>` from the UI kit where a load would otherwise spin forever. Streams, raw-body or FormData uploads, binary downloads and calls that need the response itself keep `fetch` with `// eslint-disable-next-line no-restricted-globals -- <reason>`
- **No polling loops in views** - refresh on a socket event with `useSocketEvent`, or poll with `useVisibleRefetch` (see [Live data](#live-data-socket-events-and-polling)); never a raw `setInterval`
- **No direct `localStorage` / `sessionStorage`** - use `local` / `session` from `client/src/utils/storage.js` (see [Browser storage](#browser-storage))
- **No shell commands** - run processes with `execFile`/`spawn` and an argument array, never `exec` with a built string or `shell: true`

Lint enforces the color, alert/confirm, bare `fetch`, polling and shell rules (`client/eslint.config.js`, `eslint.config.js`). The color rule is an error in every client file; canvas and three.js code reads theme colors through `useThemeColors()` (see [THEME.md](THEME.md#canvas-svg-and-threejs)).

## UI Kit

`client/src/components/ui/` holds the shared, accessible, theme-based components: Modal, ConfirmDialog (`confirm()`), Tabs, CustomSelect, MultiSelect, PageHeader, StatsCard, EmptyState, LoadError, Spinner, DiffViewer, ErrorBoundary, ConnectionStatus, CopyButton, MobileDrawer, ProgressBar, ToggleSwitch and SlotQueueList. The catalog with every component's props is [client/src/components/ui/README.md](../client/src/components/ui/README.md).

**Use the kit before writing a new one.** Import from the barrel (`import { Modal, confirm } from '../components/ui'`; plugins use `@void/components/ui`). If a page needs something the kit lacks and another page could use it too, add it to the kit with a README section; a unit test fails when a component in that folder is missing from `index.js` or the README.

**Narrow screens.** `npm run smoke:client` flags any page that is wider than the screen at 1280 px or 390 px (see [TESTING.md](TESTING.md)). Here is how to keep rows inside the screen:

- **Text next to buttons:** put `flex flex-wrap justify-between gap-*` on the row. Give the text block `flex-1 min-w-48` (or `min-w-64`), so it shrinks down to that width and the buttons then move to the next line. Give a button group `flex flex-wrap`, not `shrink-0`.
- **Grids:** use `grid grid-cols-1`, not a bare `grid`. A bare grid column grows to fit its widest content, so one long `truncate` line pushes the column past the screen.
- **Long ids, paths and badges:** use `break-all` (or `truncate` inside an element that has a set width).
- **Tab bars:** use the kit's `Tabs`. Its tab bar scrolls inside itself.
- **Touch targets:** buttons need a hit area of at least 44 px on phones. Add the `touch-target` utility (`client/src/index.css`) to a small icon-only button. Below the `sm` breakpoint it gives the button a 44 px minimum size and centers the icon.

Routed pages are lazy-loaded through `client/src/lib/lazyWithReload.js` and rendered inside an ErrorBoundary and a Suspense spinner (see `App.jsx` and `Layout.jsx`); add new pages the same way.

## Navigation and the command palette

`client/src/config/navManifest.js` is the single list of core nav items. The sidebar (`Navigation.jsx`) and the command palette (`CommandPalette.jsx`, Cmd/Ctrl+K) both render from it, merged with plugin `nav` entries and `actions` by `client/src/lib/nav.js`.

- **New page:** add its route in `App.jsx` and an item in `NAV_ITEMS` (`id`, `label`, `path`, `icon` as a kebab-case lucide name, `group`, `keywords`, and `feature` when it belongs to an optional feature). A page that only needs to be findable (a tab, say) goes in its parent's `children`: an item with a `path` is a link whose children are palette-only sub-pages, an item without one is a sidebar section whose children are its links. A unit test checks every manifest path has a route.
- **Moved page:** add `{ from, to }` to `REDIRECTS` in the same file; the router redirects the old path (query kept). Don't write per-page redirect effects.
- **Badges:** `setNavBadge(id, value)` from `client/src/lib/navBadges.js` puts a count or short word on a nav item (`0`, `null` or `''` clears it); `id` is a manifest id (`'memories'`), a child id (`'prompts-templates'`) or a plugin entry id (`'plugin:<name>'`, `'plugin:<name>:<item path>'`). A static `badge` in the manifest works too; a value set at run time wins.
- **Optional features:** read their state with `useFeatures()` (`client/src/hooks/useFeatures.js`) and `isFeatureOn(snapshot, id)`. Items with a `feature` drop out of the sidebar and palette when it is off, and Layout shows a "turned off" notice instead of their pages.
- **Mobile top bar:** `MobileHeader` takes `headerActions` (a node) for header controls such as a notification bell; Layout passes them in, so they share the bar with the menu, search and restart buttons instead of taking a row of their own.

## Live data: socket events and polling

A view that shows server state which changes on its own keeps it fresh in this order of preference:

1. **A socket event the server already emits.** `useSocketEvent(event, handler)` (`client/src/hooks/useSocketEvent.js`) subscribes while the component is mounted; `event` may be a list, and the handler may change between renders without resubscribing. Subscribe to `'connect'` as well to catch up on events missed while the socket was down (it fires on every reconnect).
2. **A new emit where the data changes.** Server code calls `broadcastToOwner(event, payload)` from `server/utils/broadcast.js` (owner-authenticated sockets only). Keep payloads small (ids and states, not records) and let the view refetch; emit at most once per meaningful change (`client-errors:recorded` is deduped like the log, `jobs:changed` fires when a run starts and ends).
3. **Polling, through `useVisibleRefetch`** (`client/src/hooks/useVisibleRefetch.js`), when nothing announces the change (cooldowns that expire, relative times, a server that is restarting):

```jsx
const { data, error, loading, refetch } = useVisibleRefetch(
  signal => apiJson('/api/jobs', { signal }),
  { intervalMs: 15_000, enabled: open, deps: [jobId] }
);
useSocketEvent(['jobs:changed', 'connect'], refetch);
```

It fetches at once and then every `intervalMs` (omit it to fetch once, plus on `refetch()`), only while `document.visibilityState` is `visible` (one fetch on returning to the tab), never overlaps calls (a tick during a call is skipped; `refetch()` during a call runs once more after it), passes an `AbortSignal` that is aborted on unmount, `enabled: false` or a `deps` change, and stretches the interval on consecutive errors (doubling, at most 8x) while keeping the last data. The logic lives in `client/src/lib/visibleRefetch.js` (unit-tested under Node).

**Lint:** `setInterval` is banned in all client code, and importing `startInterval` (`client/src/utils/interval.js`) is banned in `client/src/pages`, `client/src/components` and the in-tree plugin clients; both messages point here. A tick that makes no requests (a clock for "5 min ago", reading an iframe's playback state) may use `startInterval` with `// eslint-disable-next-line no-restricted-imports -- <reason>`.

Polling sites and what they use now:

| View | Before | Now |
|------|--------|-----|
| Federation | 30 s poll of five routes | socket: `federation:*` events and `connect` |
| Browsers (after a launch) | 2 s status poll per browser | socket: `browser:status` (emitted when the process exits) |
| Logs › Browser errors | 30 s poll | socket: `client-errors:recorded` |
| Logs › Incidents | 60 s poll + socket | socket (`incident:opened`/`resolved`) + `useVisibleRefetch` 60 s for repeat counts |
| Settings › Jobs | 3 s / 15 s poll | socket: `jobs:changed` + `useVisibleRefetch` 15 s for next-run times |
| Settings › Jobs › Queues | (new) | `useVisibleRefetch` 15 s for the queue list and the open queue, plus a refetch after each change |
| Audio render, Renders, Images (while running) | fallback poll + socket | socket, re-read on `connect` |
| Update check (sidebar), update progress, AI cooldowns | `startInterval` | `useVisibleRefetch` |
| Plugin pages (Discord status, fine-tune jobs, animation renders, MUD auto-play) | `startInterval` | `useVisibleRefetch` |

Kept as they are: the walkthrough session poll (it must run in hidden tabs; plain `setInterval` with a disable comment), the plugin-restart and self-update waits (the server is down, so there is no socket), and the Logs SSE reconnect timer.

## Browser storage

`client/src/utils/storage.js` exports `local` and `session` (localStorage and sessionStorage):

- `get(key, fallback, { version })` / `set(key, value, { version })` / `remove(key)`: JSON under `void:<key>`, wrapped as `{ "v": version, "value": ... }`. A missing, malformed or other-version value reads as `fallback`; bump `version` when a value's shape changes. `set` and `remove` return `false` instead of throwing.
- `raw.get/set/remove(key)`: plain strings under the exact key, for keys that predate the module (`void-theme`, `sidebarOpen`, the palette recents) so saved values survive.
- `createStorage(() => area)` wraps any Storage-like object (tests use an in-memory one).

Web Storage can throw (site data blocked, private modes, quota), and that cannot be detected without trying, so the module holds the one try/catch for it; nothing else needs one. The owner credential (`void-owner-key`, `client/src/utils/owner.js`) stays as it is.

UI state that should survive leaving a page and coming back in the same tab (the selected tab, a list's filters) uses `useSessionState(key, initial)` (`client/src/hooks/useSessionState.js`), a `useState` stored in sessionStorage under `void:ui:<key>`. In use: Plugins tab, IPFS tab and type filter, Memories category, scope and sort. Not for data or anything secret.

## Keyboard shortcuts

`client/src/shortcuts/` is the shortcut registry. `ShortcutsLayer` (mounted once by Layout) owns the single keydown listener, the `?` help overlay (the kit's Modal) and the global shortcuts; components add their own:

```jsx
import { useShortcut, useSearchShortcut } from '../shortcuts/useShortcut';

useShortcut('n', openNewForm, { description: 'New item', scope: 'This page' });
useSearchShortcut(searchInputRef, 'Search memories'); // `/` focuses it
```

- **Keys:** space-separated steps, each `[mod+][alt+][shift+]key` (`'?'`, `'g m'`, `'mod+k'`, `'Escape'`); `mod` is Cmd on macOS and Ctrl elsewhere. A sequence must be completed within 1.5 s.
- **Scope** is the heading the shortcut is listed under in the help overlay; registrations exist only while their component is mounted, so the overlay lists what is active. When several registrations share keys, the latest wins.
- **Suppressed** while the focus is in an input, textarea, select or contenteditable element (a direct `shortcuts.register({ ..., allowInInputs: true })` opts out), inside an open dialog, during IME composition and for key repeats. Browser shortcuts with Ctrl/Cmd are left alone unless registered with `mod`.
- **Go to:** `g` then a letter opens a page. Letters are the `shortcut` field of `NAV_ITEMS` (`client/src/config/navManifest.js`, unique; a unit test checks), offered only while the page's feature is on.
- Cmd/Ctrl+K (command palette, handled by Layout) and Escape (closes the kit's overlays) are listed in the overlay for reference.

## Test IDs (data-testid)

All interactive elements should have unique `data-testid` attributes for e2e testing. This enables reliable test automation without depending on CSS classes or text content that may change.

### When to Add data-testid

**Required for:**
- Buttons and clickable elements
- Form inputs (text, checkbox, select, etc.)
- Toggle switches
- Navigation items
- List containers and list items
- Tabs and tab panels
- Modal dialogs
- Cards that are clickable or contain interactive content

**Not required for:**
- Static text content
- Decorative elements
- Icons (unless clickable)
- Layout containers (unless they're test boundaries)

### Naming Convention

Use kebab-case with descriptive, unique names:

```jsx
// Pattern: [component]-[element]-[qualifier]
data-testid="settings-theme-select"
data-testid="template-list"
data-testid="template-item-{id}"
data-testid="memory-content-input"
data-testid="plugin-toggle-{name}"
```

### Standard Test IDs by Component Type

| Component | Pattern | Example |
|-----------|---------|---------|
| Page container | `{page}-page` | `settings-page` |
| List container | `{item}-list` | `template-list` |
| List item | `{item}-item` or `{item}-item-{id}` | `template-item` |
| Form input | `{field}-input` | `memory-content-input` |
| Toggle/Switch | `{feature}-toggle` | `auto-collapse-toggle` |
| Button | `{action}-button` or `btn-{action}` | `save-button` |
| Tab | `tab-{name}` | `tab-graph` |
| Modal | `modal-{name}` | `modal-confirm-delete` |
| Card | `card-{name}` | `card-provider-openai` |

### Examples

```jsx
// List with items
<div data-testid="template-list">
  {templates.map(t => (
    <div key={t.id} data-testid={`template-item-${t.id}`}>
      {t.name}
    </div>
  ))}
</div>

// Form inputs
<input
  data-testid="template-name-input"
  name="name"
  value={name}
  onChange={...}
/>

// Toggle switch
<label data-testid="auto-collapse-toggle">
  <input type="checkbox" checked={enabled} onChange={...} />
  <span>Auto-collapse navigation</span>
</label>

// Tabs
<div role="tablist">
  <button data-testid="tab-list" role="tab">List</button>
  <button data-testid="tab-graph" role="tab">Graph</button>
</div>

// Clickable card
<div
  data-testid={`provider-card-${provider.id}`}
  onClick={() => selectProvider(provider)}
>
  {provider.name}
</div>
```

### Uniqueness Requirements

- Test IDs must be unique within the page
- For lists, include the item's ID: `data-testid={`item-${id}`}`
- For nested components, use hierarchical names: `modal-delete-confirm-button`

## Theme System

See [THEME.md](THEME.md) for complete theme documentation including CSS variables, Tailwind classes, and utility classes.

## Server Logging Format

All server logs use a single-line interpolated format with emoji icons:

```javascript
// Format: emoji + context info on single line
console.log(`📋 GET /api/endpoint param=${value}`);
console.log(`✅ Success message with ${count} items`);
console.log(`❌ Error: ${error.message}`);
```

Don't log the request itself in a route (`📋 GET /api/...`): `server/middleware/request-log.js` writes one line per API write once it is answered, `✅ POST /api/backup/run 200 1204ms` (`⚠️` for a 4xx, `❌` for a 5xx). Reads are not logged, so page loads and polls stay out of the live log, and neither are writes machines send in bulk (browser error reports, walkthrough progress, MCP tool calls). The line holds the path only, scrubbed, never the query string, body or headers. A route logs what the request line can't tell: the outcome (`✅ Created wallet "x" with 3 addresses`) or why it failed.

### Emoji Conventions

| Emoji | Usage |
|-------|-------|
| `📋` | List/fetch operations |
| `👛` | Wallet operations |
| `🪙` | Token operations |
| `🔑` | Key/derivation operations |
| `🔐` | Seed/secret operations |
| `➕` | Create operations |
| `📥` | Import operations |
| `🗑️` | Delete operations |
| `✏️` | Update/edit operations |
| `💸` | Transaction/send operations |
| `✍️` | Sign operations |
| `🔄` | Refresh/sync operations |
| `✅` | Success result |
| `❌` | Error result |
| `⚠️` | Warning |
| `🚀` | Startup/init |
| `🔌` | Plugin/connection |

## Shared server helpers

Reach for these in `server/lib/` (and `server/middleware/`) before writing the pattern by hand:

| Helper | Use it for |
|--------|------------|
| `http-error.js` | `throw new HttpError(status, message)` from a route or service; the error handler answers with that status. Async handlers need no wrapper: `async-routes.js` forwards a rejection to the error handler |
| `middleware/error-handler.js` | `errorHandler` (500s say "Internal server error") and `verboseErrorHandler`, mounted at the end of a router whose page shows an unexpected error's scrubbed message; both keep a `CONFIG_CORRUPT` code and end a stream that already started. A router that needs a different 500 message, a status for an error code or extra body fields mounts `createErrorHandler({ fallback, statusByCode, expose, fields })` instead of writing its own handler |
| `atomic-json.js` | `readJson`, `writeJsonAtomic`, `updateJson` (serialized read-modify-write) for files under `data/`; `writeFileAtomic` for bytes (an image) |
| `safe-path.js` | `assertSafeId`, `resolveInside` for ids and paths taken from a request |
| `secret-files.js` | The list of credential files under `data/` (and secrets-only directories). A new file that holds a key, token or password is written with `{ mode: 0o600 }` and added to `SECRET_FILES`, so startup repairs its mode and `npm run doctor` checks it |
| `slot-queue.js` | Pure time-slotted queue state (`enqueue`, `reorder`, `due`, `start`, `complete`, `fail` with exponential retry); plugins use it through the `queue` capability, which stores it with `services/slot-queue-store.js` |
| `escape-regex.js` | `escapeRegex(s)`: a string as a literal inside a `RegExp` source |
| `coalesce.js` | `coalesce(keyFn, fn)`: concurrent calls with the same key share one in-flight promise (probe runs, one-click launches) |
| `ttl-cache.js` | `createTtlCache({ maxSize })` with `getOrSet(key, ttlMs, load)`, `delete`, `clear`: cached value or one shared load; failed loads are not kept, and `ttlMs` may be a function of the value (0 stores nothing) |
| `safe-listener.js` | `safeListener(label, fn, { onError })` for an async EventEmitter or socket listener, so a rejection is logged instead of becoming an unhandled rejection |
| `pagination.js` | `parseLimit(raw, { fallback, max })`, `parsePage(req.query, { defaultLimit, maxLimit })` (400 on bad values) and `pageResult({ items, total }, page)` adding `hasMore` |
| `token-estimate.js` | `estimateTokens(textOrLines)`: characters / 4, rounded up; the one token estimate for prompt budgets (chat folding, memory context, plugin context) |
| `json-shape.js` | `checkSchema(schema)` and `validate(schema, value, at)`: a strict JSON Schema subset (closed objects, no regex) for typed messages such as the plugin bus; each returns null or the first problem |
| `fenced-json.js` | `parseJsonFromModel(text)` returns `{ ok, value }` for a model reply that may wrap its JSON in a code fence or a sentence |
| `http-client.js` | Logged outbound HTTP for server code: `get`, `post`, `put`, `patch`, `delete` (`url, { body, headers, timeout, json, silent }`; an object `body` is sent as JSON, `timeout` defaults to 30000 ms, `json: false` returns text, `silent: true` skips the log line) and `getJson` (just the parsed body). They resolve to `{ ok, status, statusText, headers, data }`, so check `ok`; network errors and timeouts throw. Plugins do not require core files (see [PLUGINS.md](PLUGINS.md)) |
| `input-sanitizer.js` | `wrapUntrusted(text, { label })` for text the owner did not write before it reaches a model, `detectInjection(text)` (log the codes, not the text), `neutralizeTemplateSyntax(text)`; see [AI-SAFETY.md](AI-SAFETY.md) |
| `agent-safety/` | Trust tiers (`createTrustStore`), message `fingerprint`s, a dry-run `createSender` and the code-only `safetyLog`, for features that act on their own |
| `middleware/request-id.js` | Sets `req.id` and `X-Request-Id`; error log lines include it |
| `middleware/request-log.js` | The request log line for API writes (method, path, status, duration); routes don't log requests themselves |

## Available Icons

Icons from `lucide-react`. Import as needed:

```jsx
import { Home, Box, Settings, Check, X } from 'lucide-react';
```

### Common Icons

| Category | Icons |
|----------|-------|
| Navigation | `Home`, `Box`, `FileText`, `Settings` |
| Actions | `Copy`, `Download`, `RefreshCw`, `Trash2`, `Edit` |
| Status | `Check`, `X`, `AlertTriangle`, `Info` |
| Media | `Play`, `Pause`, `Volume2`, `Music` |

## Component Patterns

### Page Header
Use the kit's `PageHeader` (icon, `<h1>` title, description, right-aligned actions that wrap below on small screens):
```jsx
import { PageHeader } from '../components/ui';

<PageHeader
  icon={Icon}
  title="Page Title"
  description="Page description"
  actions={<button className="btn btn-primary">Action</button>}
/>
```

### Card
```jsx
<div className="card space-y-4">
  <h2 className="text-lg font-semibold text-text-primary">Section</h2>
  {/* content */}
</div>
```

### Form Elements
```jsx
<input className="form-input w-full" placeholder="Input..." />
<button className="btn btn-primary">Action</button>
```

### Toast Notifications
```jsx
import toast from 'react-hot-toast';

toast.success('Operation completed');
toast.error('Something went wrong');
toast.loading('Processing...', { id: 'unique-id' });
toast.dismiss('unique-id');
```
