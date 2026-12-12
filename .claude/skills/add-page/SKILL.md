---
name: add-page
description: Use when adding a new core page (a routed screen under client/src/pages) to the void-server client, or moving one to a new path. Covers the route, nav manifest and command palette, lazy loading, theme classes, loading/empty/error states, the reserved mount segment, and the tests and smoke run that catch what you forgot. For a plugin page use add-plugin instead.
---

# Add a core client page

Core pages live in `client/src/pages/`, are routed in `client/src/App.jsx` and listed in `client/src/config/navManifest.js`. Plugin pages are different: they come from the plugin's `client/index.jsx` and `manifest.json` `nav` (see the add-plugin skill).

## 1. The page component

- [ ] Create `client/src/pages/<Name>Page.jsx` as a function component with a default export.
- [ ] Header: `PageHeader` from `client/src/components/ui` (`icon`, `title`, `description`, `actions`).
- [ ] Data: `apiJson` from `client/src/utils/api.js` (never a bare `fetch`; lint flags it). Poll only through `useVisibleRefetch` (`client/src/hooks/useVisibleRefetch.js`) or refresh on a socket event with `useSocketEvent` (`client/src/hooks/useSocketEvent.js`); `setInterval` is banned by lint.
- [ ] States, with the kit components ([docs/UX.md](../../../docs/UX.md)):
  - loading: `Spinner` (`center` for a whole page, `inline` inside a button);
  - empty: `EmptyState` with a `hint` that says what to do next;
  - load failed: `LoadError` with `onRetry` (never a spinner that never ends);
  - action failed: `toast.error(err.message)` from `react-hot-toast`;
  - destructive action: `await confirm({ ..., danger: true })` from the kit (never `window.confirm`).
- [ ] Colors only through theme classes or CSS variables ([docs/THEME.md](../../../docs/THEME.md)); hardcoded colors fail lint.
- [ ] Narrow screens: follow "Narrow screens" in [docs/STYLE-GUIDE.md](../../../docs/STYLE-GUIDE.md) (wrapping rows, `grid grid-cols-1`, `break-all` for ids, kit `Tabs`, `touch-target` on small icon-only buttons).
- [ ] `data-testid` on interactive elements ([docs/STYLE-GUIDE.md](../../../docs/STYLE-GUIDE.md), Test IDs).
- [ ] Remembered tab or filter: `useSessionState` (`client/src/hooks/useSessionState.js`); other storage through `local` / `session` from `client/src/utils/storage.js`.

## 2. Route (lazy-loaded)

In `client/src/App.jsx`:

- [ ] `const <Name>Page = lazyWithReload(() => import('./pages/<Name>Page'));` next to the other pages (`client/src/lib/lazyWithReload.js` retries a failed chunk and reloads once after a deploy).
- [ ] `<Route path="<segment>" element={<<Name>Page />} />` inside the `Layout` route. Layout already wraps every page in an `ErrorBoundary` and a `Suspense` spinner; don't add your own.
- [ ] Moving an existing page: add `{ from, to }` to `REDIRECTS` in `navManifest.js` instead of a redirect effect.

## 3. Nav manifest and command palette

In `client/src/config/navManifest.js` `NAV_ITEMS` (the sidebar and the palette both render from it):

- [ ] An item with a unique kebab-case `id`, `label`, `path`, `icon` (kebab-case lucide name), `group` (`top`, `main` or `footer`) and `keywords`.
- [ ] `feature: '<id>'` when the page belongs to an optional feature (ids in `server/services/feature-registry.js`). Layout then shows the "turned off" notice instead of the page while the feature is off.
- [ ] Optional `shortcut` letter (`g` then the letter); it must be unique.
- [ ] A tab or sub-view that only needs to be findable goes in its parent's `children`.

## 4. Reserved mount segment

- [ ] Add the page's first path segment to `RESERVED_MOUNT_SEGMENTS` ("Client pages") in `server/lib/plugin-config.js` (re-exported by `server/routes/plugins.js`), so no plugin can be mounted over it. `tests/unit/plugin-routes.test.js` reads the routes in `App.jsx` and fails if one is missing.
- [ ] If the page needs a new core API prefix, add that segment too (and see the ship skill for body limits).

## 5. Checks that fail when something is missing

| Check | Catches |
|-------|---------|
| `tests/unit/client-nav-manifest.test.js` | Duplicate or missing ids, unknown `feature` ids, a manifest `path` without a route in `App.jsx` |
| `tests/unit/client-shortcuts.test.js` | Duplicate `g <letter>` shortcuts |
| `tests/unit/plugin-routes.test.js` | A page segment missing from `RESERVED_MOUNT_SEGMENTS` |
| `tests/unit/client-smoke.test.js` | Route discovery over `App.jsx` and the palette |
| `tests/unit/client-ui-kit.test.js` | A new component in `client/src/components/ui/` not exported from `index.js` or not documented in its `README.md`; hand-rolled overlay dialogs |
| `tests/unit/guards/theme-completeness.test.js` | CSS variables used without being declared in every theme |
| `cd client && npx eslint .` | Hardcoded colors, `window.alert`/`confirm`, bare `fetch`, `setInterval`, direct `localStorage` |

Run:

```bash
npm run test:unit
cd client && npx eslint . && npm run build && cd ..
npm run smoke:client        # every route at 1280 px and 390 px: console errors, blank renders, overflow
```

`npm run smoke:client` needs the build first and is not part of CI, so run it locally. It fails on console or page errors and blank renders; overflow only warns unless you pass `-- --strict`. A page that is expected to log a failed request with the backends down needs an `ALLOWLIST` rule in `scripts/lib/client-smoke.js` plus a case in `tests/unit/client-smoke.test.js` (see [docs/TESTING.md](../../../docs/TESTING.md)).

## 6. Finish

- [ ] Document the page in the matching doc under `docs/` (and `docs/SECURITY.md` for any new route).
- [ ] Add a `.changelog/` fragment (section `Added`), then follow the ship skill.
