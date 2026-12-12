# UX States and Interaction

How client views (core pages, plugin pages, dashboard widgets) show loading, empty, unavailable, stale and error states, and the interaction rules every view follows. The components are the UI kit in `client/src/components/ui/` (props in its [README](../client/src/components/ui/README.md)); plugins import them from `@void/components/ui`. Code conventions are in [STYLE-GUIDE.md](STYLE-GUIDE.md), colors in [THEME.md](THEME.md).

## States at a glance

| State | When | Show | Where it comes from |
|-------|------|------|---------------------|
| Page loading | A lazy page chunk is downloading | `<Spinner center label="Loading page" />` | Layout's `Suspense` (don't add your own around a page) |
| Data loading | First fetch, nothing to show yet | `Spinner` (`center` for a view, `size={24}` in a card) | `loading && !data` from `useVisibleRefetch` |
| Working | A button's action is running | `<Spinner size={16} inline />` in the button, button disabled | Local `busy` state |
| Long job | A render, re-embed or upload with progress | `ProgressBar` (`value={null}` while the total is unknown) | Socket progress events |
| Empty | Loaded, nothing there | `EmptyState` with a `hint` that says what to do next, and an `action` when there is one | `data` with no items |
| Feature off | The page's optional feature is switched off | The "turned off" notice (an `EmptyState` with a link to Settings › Features); nav entries hidden | `FeatureOff` in `client/src/components/Layout.jsx`, driven by `feature` in `client/src/config/navManifest.js` |
| Backend down | A service the view needs is not running (Neo4j, IPFS, Ollama, ffmpeg), or the server is in degraded mode | `LoadError` with the server's message and **Retry** | The route's 503 (`Neo4j is not connected: ...`, `degraded: true`) |
| Not available here | The action cannot work in this install (for example runtime control in Docker) | A short notice in place of the actions | Server capability flags; e.g. `UnavailableNotice` in `client/src/components/ai/ui.jsx` |
| Stale | A refresh failed but earlier data exists | Keep the data and add a warning line ("Showing the last report; the latest refresh failed: ...") | `error && data` from `useVisibleRefetch` |
| Disconnected | The Socket.IO connection dropped | `ConnectionStatus` badge; refetch on `connect` | `WebSocketContext` |
| Load failed | The first fetch failed | `LoadError` (`title`, `error`, `onRetry`) | `error && !data` |
| Action failed | A save, delete or start failed | `toast.error(err.message)` | `apiJson` throws an `Error` with the server's message |
| Invalid input | A field the owner must fix | Inline message under the field (`role="alert"`, `aria-invalid`, `aria-describedby`) | Client or server validation |
| Render error | A component threw, or a page chunk failed after an update | `ErrorBoundary` fallback with **Try again** and **Reload page** | Layout wraps every page; each dashboard widget has its own |

## Loading

- Never leave a spinner that can spin forever: every fetch ends in data, `EmptyState` or `LoadError`.
- Keep the page frame (`PageHeader`, tabs) visible while a section loads; put the spinner where the content goes.
- Poll only with `useVisibleRefetch` and refresh on socket events with `useSocketEvent` (see [STYLE-GUIDE.md](STYLE-GUIDE.md#live-data-socket-events-and-polling)). Both keep the last data while a refresh runs, so a refresh never blanks the view.

## Empty

`EmptyState` with an `icon`, a `title` that names what is missing ("No renders yet") and a `hint` with the next step. Use `compact` inside cards and lists. An empty search or filter result says so and offers to clear the filter rather than reusing the "nothing yet" text.

## Unavailable

- **Feature off.** Pages of an optional feature are replaced by Layout's notice and their nav and palette entries disappear; a plugin page is never feature-filtered. API calls to the feature answer `404 Feature disabled`. Give a new page `feature` in the nav manifest instead of checking the switch yourself. Health rows show **Disabled**, which is neither healthy nor failing.
- **Backend down.** Routes answer 503 with a message that names the missing service; show it with `LoadError` so the owner reads the reason and can retry after starting the service. Don't turn a 503 into an empty list: an empty list says "you have nothing", which is false.
- **Degraded mode.** After a failed migration every data API answers 503 with `degraded: true` and the fix in the message ([DATA.md](DATA.md#when-a-migration-fails)); the same `LoadError` covers it.
- **Missing renderer or ffmpeg.** Media routes answer 503 without downloading anything; show the message, not a generic failure.

## Stale

When a refresh fails after a successful load, keep showing the data and add a one-line warning (`text-warning`, `text-xs`) that says what is shown and why it may be old. The System Health card is the reference (`system-health-stale` in `client/src/components/health/SystemHealthCard.jsx`). `useVisibleRefetch` keeps the last data and backs off on consecutive errors, so the view only has to branch on `error && data`.

A page chunk that fails to download after an update is a different kind of stale: `lazyWithReload` retries and reloads once, and the `ErrorBoundary` fallback says "This page could not be loaded" with a reload button.

## Errors: toast or inline

| Use | For |
|-----|-----|
| `toast.error(err.message)` | An action the owner started that failed (save, delete, start, copy). Short, the server's message as it came back. `usePluginApi().request` shows it for you |
| `toast.success(...)` | Confirming an action that leaves no visible change; skip it when the view updates by itself |
| Inline message under a field | Input the owner has to fix: keep it next to the field until it is fixed, with `role="alert"`, `aria-invalid` and `aria-describedby` (see `client/src/components/renders/RenderForm.jsx`) |
| `LoadError` | A view whose data could not be loaded |
| `ErrorBoundary` | Unexpected render errors; already in place around every page and widget |

Never use `window.alert` (lint error). Error text comes from the server, which scrubs secrets; don't add request bodies or stack traces to it.

## Confirm dialogs

Ask with `await confirm({ ... })` from the kit before anything destructive or hard to undo, as the client already does for deleting (images, renders, wallets, rules, jobs), uninstalling a plugin, blocking a peer, restoring a saved prompt version, resetting the dashboard layout and restarting the app. `window.confirm` is a lint error.

- `title` names the action and the object ("Delete wallet?"), `body` says what is lost, `confirmLabel` repeats the verb ("Delete").
- `danger: true` for destructive actions: Cancel gets the initial focus.
- `requireText: <id>` when one slip would be costly (deleting a wallet).
- Don't confirm cheap, reversible actions; undo or an inline toggle is better.

## Touch targets

Buttons need a hit area of at least 44 px on phones. Small icon-only buttons get the `touch-target` utility (`client/src/index.css`): below the `sm` breakpoint it gives them a 44 px minimum width and height and centers the icon, and changes nothing on wider screens. The kit's `Tabs` are at least 44 px tall below `sm`. Give icon-only buttons an `aria-label` (and a `title` for the tooltip).

## Narrow screens

Every page must fit a 390 px wide screen without sideways scrolling. Follow "Narrow screens" in [STYLE-GUIDE.md](STYLE-GUIDE.md#ui-kit): wrapping rows (`flex flex-wrap`, `min-w-48` on text blocks), `grid grid-cols-1` instead of a bare `grid`, `break-all` or `truncate` for ids and paths, the kit's `Tabs` for tab bars, `MobileDrawer` for side panels. `npm run smoke:client` opens every route at 1280 px and 390 px and reports any page wider than the screen ([TESTING.md](TESTING.md#built-client-smoke-run)).

## Accessibility basics

- Kit overlays (`Modal`, `MobileDrawer`, `confirm()`) trap focus, close on Escape and restore focus; don't build your own (a unit test rejects hand-rolled overlay dialogs).
- `Spinner`, `ConnectionStatus` and `ProgressBar` announce themselves (`role="status"` / `role="progressbar"`); `LoadError` and `ErrorBoundary` use `role="alert"`.
- Label every form control (`<label>` around it, or `aria-label`), and add `data-testid` to interactive elements ([STYLE-GUIDE.md](STYLE-GUIDE.md#test-ids-data-testid)).
