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
- **No raw `setInterval` in views** - use `startInterval(fn, ms)` from `client/src/utils/interval.js` and return its stop function from the effect; it skips ticks while the tab is hidden
- **No shell commands** - run processes with `execFile`/`spawn` and an argument array, never `exec` with a built string or `shell: true`

Lint enforces the color, alert/confirm, `setInterval` and shell rules (`client/eslint.config.js`, `eslint.config.js`). Files that predate the color rule are listed in `LEGACY_COLOR_FILES` and report warnings until they move to theme variables; don't add to that list.

## UI Kit

`client/src/components/ui/` holds the shared, accessible, theme-based components: Modal, ConfirmDialog (`confirm()`), Tabs, CustomSelect, MultiSelect, PageHeader, StatsCard, EmptyState, Spinner, DiffViewer, ErrorBoundary, ConnectionStatus, MobileDrawer and ToggleSwitch. The catalog with every component's props is [client/src/components/ui/README.md](../client/src/components/ui/README.md).

**Use the kit before writing a new one.** Import from the barrel (`import { Modal, confirm } from '../components/ui'`; plugins use `@void/components/ui`). If a page needs something the kit lacks and another page could use it too, add it to the kit with a README section; a unit test fails when a component in that folder is missing from `index.js` or the README.

Routed pages are lazy-loaded through `client/src/lib/lazyWithReload.js` and rendered inside an ErrorBoundary and a Suspense spinner (see `App.jsx` and `Layout.jsx`); add new pages the same way.

## Navigation and the command palette

`client/src/config/navManifest.js` is the single list of core nav items. The sidebar (`Navigation.jsx`) and the command palette (`CommandPalette.jsx`, Cmd/Ctrl+K) both render from it, merged with plugin `nav` entries and `actions` by `client/src/lib/nav.js`.

- **New page:** add its route in `App.jsx` and an item in `NAV_ITEMS` (`id`, `label`, `path`, `icon` as a kebab-case lucide name, `group`, `keywords`, and `feature` when it belongs to an optional feature). A page that only needs to be findable (a tab, say) goes in its parent's `children`: an item with a `path` is a link whose children are palette-only sub-pages, an item without one is a sidebar section whose children are its links. A unit test checks every manifest path has a route.
- **Moved page:** add `{ from, to }` to `REDIRECTS` in the same file; the router redirects the old path (query kept). Don't write per-page redirect effects.
- **Badges:** `setNavBadge(id, value)` from `client/src/lib/navBadges.js` puts a count or short word on a nav item (`0`, `null` or `''` clears it); `id` is a manifest id (`'memories'`), a child id (`'prompts-templates'`) or a plugin entry id (`'plugin:<name>'`, `'plugin:<name>:<item path>'`). A static `badge` in the manifest works too; a value set at run time wins.
- **Optional features:** read their state with `useFeatures()` (`client/src/hooks/useFeatures.js`) and `isFeatureOn(snapshot, id)`. Items with a `feature` drop out of the sidebar and palette when it is off, and Layout shows a "turned off" notice instead of their pages.
- **Mobile top bar:** `MobileHeader` takes `headerActions` (a node) for header controls such as a notification bell; Layout passes them in, so they share the bar with the menu, search and restart buttons instead of taking a row of their own.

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
| `http-error.js` | `throw new HttpError(status, message)` from a route; `asyncRoute(fn)` forwards rejections to the error handler |
| `async-route.js` | `asyncRoute(fn)` variant that answers a 500 JSON itself (redacted, keeping a `CONFIG_CORRUPT` code) |
| `atomic-json.js` | `readJson`, `writeJsonAtomic`, `updateJson` (serialized read-modify-write) for files under `data/`; `writeFileAtomic` for bytes (an image) |
| `safe-path.js` | `assertSafeId`, `resolveInside` for ids and paths taken from a request |
| `coalesce.js` | `coalesce(keyFn, fn)`: concurrent calls with the same key share one in-flight promise (probe runs, one-click launches) |
| `ttl-cache.js` | `createTtlCache({ maxSize })` with `getOrSet(key, ttlMs, load)`, `delete`, `clear`: cached value or one shared load; failed loads are not kept, and `ttlMs` may be a function of the value (0 stores nothing) |
| `safe-listener.js` | `safeListener(label, fn, { onError })` for an async EventEmitter or socket listener, so a rejection is logged instead of becoming an unhandled rejection |
| `pagination.js` | `parseLimit(raw, { fallback, max })`, `parsePage(req.query, { defaultLimit, maxLimit })` (400 on bad values) and `pageResult({ items, total }, page)` adding `hasMore` |
| `fenced-json.js` | `parseJsonFromModel(text)` returns `{ ok, value }` for a model reply that may wrap its JSON in a code fence or a sentence |
| `input-sanitizer.js` | `wrapUntrusted(text, { label })` for text the owner did not write before it reaches a model, `detectInjection(text)` (log the codes, not the text), `neutralizeTemplateSyntax(text)`; see [AI-SAFETY.md](AI-SAFETY.md) |
| `agent-safety/` | Trust tiers (`createTrustStore`), message `fingerprint`s, a dry-run `createSender` and the code-only `safetyLog`, for features that act on their own |
| `middleware/request-id.js` | Sets `req.id` and `X-Request-Id`; error log lines include it |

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
```jsx
<div className="flex items-center gap-3">
  <Icon className="w-8 h-8 text-primary" />
  <div>
    <h1 className="text-2xl font-bold text-text-primary">Page Title</h1>
    <p className="text-secondary text-sm">Page description</p>
  </div>
</div>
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
