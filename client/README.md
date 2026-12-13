# Client

React 19 + Vite + Tailwind 4 frontend, served by the Express server after `npm run build`. This is the map; the rules live in [AGENTS.md](AGENTS.md), [docs/STYLE-GUIDE.md](../docs/STYLE-GUIDE.md), [docs/UX.md](../docs/UX.md) and [docs/THEME.md](../docs/THEME.md). Adding a page: `.claude/skills/add-page/SKILL.md`.

```bash
npm run dev --prefix client       # Vite dev server
npm run lint --prefix client      # core client plus the in-tree plugin clients
npm run build --prefix client
```

## Where things live (`src/`)

| Path | What |
|------|------|
| `pages/` | One lazy-loaded component per route (`App.jsx` routes, `lazyWithReload`) |
| `components/<domain>/` | A page's components, grouped by domain: `ai/`, `settings/` and `logs/` (the Settings and Logs panels), `memories/`, `health/`, ... Only app chrome sits at the top level (`Layout`, `Navigation`, `CommandPalette`) |
| `components/ui/` | The UI kit, see below |
| `lib/` | Pure logic without React or the DOM (nav, palette, icons, feature store, refetch); unit-tested under Node, so imports carry `.js` extensions |
| `utils/` | Browser helpers: `api.js`, `fetch-auth.js`, `storage.js`, `sse.js`, `clipboard.js`, `format.js`, `interval.js` |
| `hooks/` | `useVisibleRefetch`, `useSocketEvent`, `useFeatures`, `useSessionState`, `useThemeColors`, `useOwnerObjectUrl` and friends |
| `contexts/` | `ThemeContext`, `WebSocketContext`, `PluginContext` |
| `config/` | `navManifest.js` (the one list of nav items and redirects), `icons.js`, `dashboardWidgets.js` |
| `shortcuts/`, `walkthrough/` | Keyboard shortcut registry; the walkthrough runner and page bridge ([docs/WALKTHROUGHS.md](../docs/WALKTHROUGHS.md)) |
| `theme/themes.js`, `index.css` | Theme variables (the only place literal colors live) and shared utilities |

Plugin clients are bundled by `vite-plugin-discover-plugins.js` and import core code through the `@void` alias (`@void/components/ui`, `@void/utils/api`).

## Making requests

- `apiJson(path, opts)` from `utils/api.js` is the default: JSON in and out, the owner credential attached, and the server's message thrown as an `Error` on failure (`requireSuccess: true` for routes that answer a failure with a 200). Catch it with `toast.error(err.message)` for actions.
- `apiFetch` is plain fetch with the same auth, for streams, uploads, blobs and status checks. Bare `fetch` is a lint error in views.
- Plugin pages call `usePluginApi()` (`contexts/PluginContext`): `json`, `fetch`, `url` bound to the plugin's `/api/<mount>` prefix, and `request`, which never rejects and toasts the failure.
- Loading data: `useVisibleRefetch` returns `{ data, error, loading, refetch }`, pauses when the tab is hidden and backs off on errors. Use `useSocketEvent` to refetch on a server event. No `setInterval` in views.
- First load failed (`error && !data`): render `LoadError` with `onRetry`. The other states are in [docs/UX.md](../docs/UX.md).

## UI kit

`components/ui/` holds Modal, `confirm()`, Tabs, CustomSelect, PageHeader, EmptyState, LoadError, Spinner, ToggleSwitch and the rest. Use it before writing a custom dialog, tab strip, select, spinner or confirmation; props are in [components/ui/README.md](src/components/ui/README.md). A new shared component goes there, is exported from `index.js` and gets a README section (`client-ui-kit.test.js` checks both).

## Icons

Components import from `lucide-react` directly. Icons named by string (nav manifest, plugin manifests, the picker) resolve through `lib/icons.js`: a name lucide knows loads on first use, an unknown name falls back to `Box`. To make an icon available up front, register it in `lib/icons.js`; to offer it in the icon picker, add it to `ICON_DEFINITIONS` and `ICON_COMPONENTS` in `config/icons.js`.

## Theming

No literal colors (`#fff`, `rgb()`, `bg-blue-500`, `text-white`): use `var(--color-*)` or theme classes such as `bg-background`, `text-text-secondary`, `bg-success/10`. New themed variables go in `theme/themes.js` for every theme. Details and the variable list: [docs/THEME.md](../docs/THEME.md).

## What enforces what

ESLint (`eslint.config.js`, run by `npm run lint`, the pre-commit hook and CI) covers core and in-tree plugin clients:

- Literal colors and Tailwind palette classes, `alert`, browser `confirm`, `setInterval`: errors.
- Views (`pages/`, `components/`, plugin clients) may not import `utils/interval`, call bare `fetch` or import `apiFetch` without a reasoned `eslint-disable` comment.
- `react-hooks/exhaustive-deps` is an error.

Guard tests in `tests/unit/guards/` (run by `node scripts/test-unit.js`):

- `theme-completeness`: every theme defines every themed variable, and every `var(--x)` without a fallback is declared.
- `label-association`: every `<label>` points at a control with `htmlFor` or wraps one.
- `docs-links`: relative markdown links resolve, so keep links in this file valid.

`tests/unit/client-*.test.js` cover `lib/`, `utils/` and the UI kit under Node: nav manifest, palette, shortcuts, API helper, storage, refetch, icons.
