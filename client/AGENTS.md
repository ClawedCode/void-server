# client/

React 19 frontend (Vite, Tailwind, ES modules). The root [AGENTS.md](../AGENTS.md) rules apply; this file covers only what is specific here. Adding a page: the `add-page` skill (`.claude/skills/add-page/SKILL.md`).

## Where things live

| Path | What |
|------|------|
| `src/App.jsx` | Routes; every page is lazy-loaded with `lazyWithReload` |
| `src/components/Layout.jsx` | Sidebar, header, error boundary and Suspense around every page, the "turned off" notice for optional features |
| `src/config/navManifest.js` | The one list of nav items (sidebar and command palette), redirects |
| `src/components/ui/` | The UI kit; catalog in [src/components/ui/README.md](src/components/ui/README.md) |
| `src/pages/`, `src/components/<area>/` | Pages and their components |
| `src/lib/` | Plain logic without React (nav, palette, refetch, feature store), unit-tested under Node |
| `src/hooks/` | `useVisibleRefetch`, `useSocketEvent`, `useFeatures`, `useSessionState`, `useThemeColors`, `useOwnerObjectUrl` (an owner-only file as an object URL for an `<img>`/`<video>` src) |
| `src/utils/` | `api.js` (`apiJson`, `apiFetch`), `storage.js`, `fetch-auth.js` (owner credential on every `/api` call), `clipboard.js` |
| `src/contexts/` | `PluginContext` (`usePluginApi`), `WebSocketContext`, `ThemeContext` |
| `src/index.css`, `src/theme/themes.js` | Theme variables and utilities such as `touch-target`; see [docs/THEME.md](../docs/THEME.md) |
| `vite-plugin-discover-plugins.js` | Bundles every plugin client found in `plugins/` and `data/plugins/` |

Plugins import from here through the `@void` alias (`@void/components/ui`, `@void/utils/api`).

## Conventions

- Theme classes or CSS variables only; `toast` for messages; `confirm()` from the kit instead of `window.confirm`; `apiJson` instead of bare `fetch`; `useVisibleRefetch` or socket events instead of `setInterval`; `local`/`session` from `src/utils/storage.js` instead of `localStorage`. Lint (`eslint.config.js` here) enforces all of these.
- States (loading, empty, unavailable, stale, error), touch targets and narrow screens: [docs/UX.md](../docs/UX.md).
- Put logic that can run without a DOM in `src/lib/` (with `.js` extensions on imports) so a `tests/unit/client-*.test.js` can import it under Node.
- New shared component: add it to `src/components/ui/`, export it from `index.js` and document it in the kit README (a unit test checks both).

## Tests that guard this directory

`tests/unit/client-*.test.js` (nav manifest, palette, shortcuts, UI kit, smoke route discovery, API helper, storage, refetch), `tests/unit/guards/theme-completeness.test.js` and `tests/unit/plugin-routes.test.js` (page segments are reserved mount segments).

```bash
npx eslint . && npm run build     # here; npm run lint also lints the in-tree plugin clients
npm run smoke:client              # from the repo root, after the build
```
