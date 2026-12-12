# UI kit

Small, accessible components built on the theme's CSS variables and Tailwind theme classes. Use these before writing a new one, and add any new shared component here (a unit test checks that every component in this folder is exported from `index.js` and has a section below).

```jsx
import { Modal, Tabs, confirm, Spinner } from '../components/ui';
// Plugins: import { Modal } from '@void/components/ui';
```

Every component takes an optional `testId` (sets `data-testid`) and most take `className`.

## Overlays

### Modal

Dialog with `aria-modal`, a focus trap (Tab / Shift+Tab cycle inside), Escape to close, focus restored to the opener on close, and page scroll locked. Nested overlays work: Escape closes the innermost one. Rendered in a portal.

| Prop              | Type                                                 | Default          | Notes                                                                                   |
| ----------------- | ---------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------- |
| `open`            | bool                                                 |                  | Renders nothing when false                                                              |
| `onClose`         | fn                                                   |                  | Escape, backdrop and the close button call it                                           |
| `title`           | node                                                 |                  | Labels the dialog                                                                       |
| `description`     | node                                                 |                  | Under the title; describes the dialog                                                   |
| `children`        | node                                                 |                  | Scrollable body                                                                         |
| `footer`          | node                                                 |                  | Right-aligned button row                                                                |
| `icon`            | node                                                 |                  | Shown left of the title (e.g. a tinted badge)                                           |
| `size`            | `'sm' \| 'narrow' \| 'md' \| 'lg' \| 'wide' \| 'xl'` | `'md'`           | Max width: `sm` 24rem, `narrow` 28rem, `md` 32rem, `lg` 42rem, `wide` 48rem, `xl` 56rem |
| `initialFocusRef` | ref                                                  | first focusable  | Element focused on open                                                                 |
| `closeOnBackdrop` | bool                                                 | `true`           |                                                                                         |
| `closeOnEscape`   | bool                                                 | `true`           | `false` leaves Escape to the content (the sign-in terminal)                             |
| `ariaLabel`       | string                                               |                  | Label when there is no `title`                                                          |
| `closeLabel`      | string                                               | `'Close'`        | Close button tooltip and accessible name                                                |
| `closeTestId`     | string                                               | `<testId>-close` | `data-testid` of the close button                                                       |

The body has `p-4` padding; put a `space-y-4` wrapper inside for stacked fields. Mount it with `open` and render it conditionally (`{editing && <Modal open ...>}`) when its content needs data that only exists while it is shown.

### ConfirmDialog

Promise-based replacement for `window.confirm` (lint bans the global). `<ConfirmDialog />` is mounted once in `main.jsx`; anywhere else call `confirm()`:

```jsx
import { confirm } from '../components/ui';

if (
  await confirm({
    title: 'Delete wallet?',
    body: 'This cannot be undone.',
    confirmLabel: 'Delete',
    danger: true,
    requireText: wallet.id,
  })
) {
  await deleteWallet(wallet.id);
}
```

`confirm(options)` resolves `true` when confirmed and `false` when cancelled (Cancel, Escape, backdrop). A string is shorthand for `{ title }`. Requests queue, so only one dialog shows at a time.

| Option         | Type   | Default           | Notes                                                           |
| -------------- | ------ | ----------------- | --------------------------------------------------------------- |
| `title`        | node   | `'Are you sure?'` |                                                                 |
| `body`         | node   |                   | Explanation under the title                                     |
| `confirmLabel` | string | `'Confirm'`       |                                                                 |
| `cancelLabel`  | string | `'Cancel'`        |                                                                 |
| `danger`       | bool   | `false`           | Danger button and icon; Cancel gets initial focus               |
| `requireText`  | string |                   | User must type this exactly (e.g. an id) before Confirm enables |

### MobileDrawer

Slide-in side panel for small screens. Stays mounted (inert while closed) so it animates; while open it has the Modal's focus trap, Escape, focus restore and scroll lock.

| Prop       | Type                | Default  | Notes                                 |
| ---------- | ------------------- | -------- | ------------------------------------- |
| `open`     | bool                |          |                                       |
| `onClose`  | fn                  |          | Escape, backdrop and the close button |
| `title`    | node                |          | Header text, labels the dialog        |
| `side`     | `'left' \| 'right'` | `'left'` |                                       |
| `children` | node                |          | Scrollable body                       |

## Navigation and input

### Tabs

Tablist with a roving tabindex: one tab is in the Tab order; Left/Right (Up/Down when vertical) move and select, Home/End jump, disabled tabs are skipped. Tabs get `data-testid="tab-<id>"` unless the tab sets `testId`. A horizontal tablist that is wider than its container scrolls sideways inside itself, so the page doesn't. Below the `sm` breakpoint each tab is at least 44 px tall.

| Prop                 | Type                                         | Default        | Notes                                                                             |
| -------------------- | -------------------------------------------- | -------------- | --------------------------------------------------------------------------------- |
| `tabs`               | `[{ id, label, icon?, disabled?, testId? }]` |                |                                                                                   |
| `value` / `onChange` | string / fn(id)                              |                | Controlled                                                                        |
| `urlParam`           | string                                       |                | URL-synced: `?<urlParam>=<id>`; the first (or `defaultValue`) tab is the bare URL |
| `defaultValue`       | string                                       | first tab      | Uncontrolled start value                                                          |
| `orientation`        | `'horizontal' \| 'vertical'`                 | `'horizontal'` |                                                                                   |
| `label`              | string                                       |                | `aria-label` for the tablist                                                      |
| `children`           | node or fn(activeId)                         |                | Rendered in the `tabpanel`                                                        |

### CustomSelect

Single-value select (select-only combobox with a `listbox`). Closed: Down/Up/Enter/Space open, typing jumps to a match. Open: Up/Down/Home/End move, Enter/Space choose, Escape/Tab close.

| Prop          | Type                                          | Default       | Notes           |
| ------------- | --------------------------------------------- | ------------- | --------------- |
| `options`     | `[{ value, label, description?, disabled? }]` | `[]`          |                 |
| `value`       | any                                           |               |                 |
| `onChange`    | fn(value, option)                             |               |                 |
| `placeholder` | string                                        | `'Select...'` |                 |
| `label`       | string                                        |               | Accessible name |
| `disabled`    | bool                                          | `false`       |                 |
| `id`          | string                                        | generated     |                 |

### MultiSelect

Like CustomSelect with an `aria-multiselectable` listbox: Enter/Space/click toggle an option and keep the list open.

| Prop                      | Type                                          | Default       | Notes                                |
| ------------------------- | --------------------------------------------- | ------------- | ------------------------------------ |
| `options`                 | `[{ value, label, description?, disabled? }]` | `[]`          |                                      |
| `value`                   | array                                         | `[]`          | Selected values                      |
| `onChange`                | fn(values)                                    |               |                                      |
| `placeholder`             | string                                        | `'Select...'` |                                      |
| `maxShown`                | number                                        | `2`           | More selections show as "N selected" |
| `label`, `disabled`, `id` |                                               |               | As CustomSelect                      |

### ToggleSwitch

On/off switch over a native checkbox (`role="switch"`).

| Prop        | Type        | Default | Notes                                            |
| ----------- | ----------- | ------- | ------------------------------------------------ |
| `enabled`   | bool        |         |                                                  |
| `onChange`  | fn(checked) |         |                                                  |
| `label`     | string      |         | Shown beside the switch, and its accessible name |
| `ariaLabel` | string      |         | Accessible name when there is no visible `label` |
| `disabled`  | bool        | `false` |                                                  |

## Display

### PageHeader

| Prop          | Type      | Notes                                       |
| ------------- | --------- | ------------------------------------------- |
| `icon`        | component | lucide icon                                 |
| `title`       | node      | `<h1>`                                      |
| `description` | node      |                                             |
| `actions`     | node      | Right-aligned; wraps below on small screens |

### StatsCard

A labelled figure in a `card`. With `onClick` it renders as a button.

| Prop      | Type                                                                                  | Default     | Notes                      |
| --------- | ------------------------------------------------------------------------------------- | ----------- | -------------------------- |
| `label`   | node                                                                                  |             |                            |
| `value`   | node                                                                                  |             |                            |
| `icon`    | component                                                                             |             |                            |
| `hint`    | node                                                                                  |             | Small text under the value |
| `tone`    | `'primary' \| 'accent' \| 'highlight' \| 'success' \| 'warning' \| 'error' \| 'info'` | `'primary'` |                            |
| `onClick` | fn                                                                                    |             |                            |

### EmptyState

| Prop      | Type      | Default | Notes                      |
| --------- | --------- | ------- | -------------------------- |
| `icon`    | component |         |                            |
| `title`   | node      |         |                            |
| `hint`    | node      |         | What to do next            |
| `action`  | node      |         | e.g. a button              |
| `compact` | bool      | `false` | Less padding, smaller icon |

### LoadError

A view whose data could not be loaded: a warning icon, what failed, the server's message and a **Retry** button, in place of a spinner that would never end. Built on EmptyState, announced with `role="alert"`.

```jsx
const { data, error, loading, refetch } = useVisibleRefetch(signal =>
  apiJson('/api/ipfs/pins', { signal })
);
if (error && !data)
  return <LoadError title="Could not load pins" error={error} onRetry={refetch} />;
```

| Prop      | Type           | Default | Notes                                      |
| --------- | -------------- | ------- | ------------------------------------------ |
| `title`   | node           |         | What could not be loaded                   |
| `error`   | Error / string |         | Its message is shown as the hint           |
| `onRetry` | fn             |         | Optional; shows Retry (`load-error-retry`) |
| `compact` | bool           | `false` | Less padding, smaller icon                 |

### SlotQueueList

The items of a time-slotted queue (`ctx.services.queue`, see [PLUGINS.md](../../../../docs/PLUGINS.md#time-slotted-queues-queue-capability)) in slot order: id, status badge, slot time (local), a **fixed** badge for items with their own time, the attempt count, the next retry time and the last error. Untimed queued items can be reordered by dragging (native HTML5 drag and drop) or with the **Move earlier** / **Move later** buttons, which keep keyboard focus and announce the new position to screen readers. Timed, running and finished items do not move.

```jsx
<SlotQueueList
  items={queue.items}
  onReorder={ids => post(`/api/queues/${owner}/${name}/reorder`, { ids })}
  onRetry={item => retry(item.id)}
  onRemove={item => remove(item.id)}
  busy={saving}
/>
```

| Prop        | Type     | Default        | Notes                                                                    |
| ----------- | -------- | -------------- | ------------------------------------------------------------------------ |
| `items`     | array    |                | The queue's items as the API returns them (slot order)                   |
| `onReorder` | fn(ids)  |                | New order of the untimed queued items' ids                               |
| `onRetry`   | fn(item) |                | Optional; shows Retry on failed and running items                        |
| `onRemove`  | fn(item) |                | Optional; shows Remove on every item (ask with `confirm()` first)        |
| `busy`      | bool     | `false`        | Disables moving and the buttons while a change is saved                  |
| `testId`    | string   | `'slot-queue'` | Rows are `<testId>-item-<id>`, buttons `<testId>-up-<id>`, `-down-`, ... |

### Spinner

`role="status"` with a screen-reader label.

| Prop        | Type                             | Default     | Notes                                              |
| ----------- | -------------------------------- | ----------- | -------------------------------------------------- |
| `size`      | `'sm' \| 'md' \| 'lg'` or number | `'md'`      | A number is a pixel size (`size={14}`)             |
| `label`     | string                           | `'Loading'` |                                                    |
| `showLabel` | bool                             | `false`     | Show the label beside the icon                     |
| `center`    | bool                             | `false`     | Centre in a block (page loads, Suspense fallbacks) |
| `inline`    | bool                             | `false`     | Take the surrounding text colour (buttons, badges) |

### ProgressBar

Thin bar with `role="progressbar"` and `aria-valuenow` in percent. A `null` value (total not known yet) shows a full, pulsing bar and leaves `aria-valuenow` out.

| Prop    | Type          | Default      | Notes                           |
| ------- | ------------- | ------------ | ------------------------------- |
| `value` | number / null |              | Done so far, clamped to 0-`max` |
| `max`   | number        | `100`        |                                 |
| `label` | string        | `'Progress'` | Accessible name                 |

### DiffViewer

Renders a line diff in the shape `server/lib/line-diff.js` returns. Added lines use the success colour, removed lines the error colour; screen readers hear "added" / "removed".

| Prop         | Type                                         | Default             | Notes                   |
| ------------ | -------------------------------------------- | ------------------- | ----------------------- |
| `lines`      | `[{ type: 'add' \| 'del' \| 'same', text }]` | `[]`                |                         |
| `label`      | string                                       | `'Line diff'`       | Accessible name         |
| `emptyLabel` | node                                         | `'No differences.'` | Shown for an empty list |

### ConnectionStatus

Badge for the Socket.IO connection (`connected`, `connecting`, `disconnected`), read from `WebSocketProvider`. `role="status"`, so changes are announced.

| Prop        | Type   | Default      | Notes                                                |
| ----------- | ------ | ------------ | ---------------------------------------------------- |
| `status`    | string | from context | Override the context value                           |
| `showLabel` | bool   | `true`       | Dot only when false (label stays for screen readers) |

### CopyButton

Icon button that copies text through `copyText()` (`utils/clipboard.js`: toasts the result, and an error toast when the browser refuses) and shows a check for two seconds. Use `copyText` directly when the trigger is not an icon button.

| Prop      | Type           | Default                 | Notes                       |
| --------- | -------------- | ----------------------- | --------------------------- |
| `text`    | string         |                         | What to copy                |
| `size`    | `'sm' \| 'md'` | `'sm'`                  | Icon size                   |
| `label`   | string         | `'Copy to clipboard'`   | Tooltip and accessible name |
| `success` | string         | `'Copied to clipboard'` | Toast text                  |

### ErrorBoundary

Catches render errors below it and shows a fallback with "Try again" and "Reload page". A failed page download (stale chunk after an update) gets its own message, and "Try again" re-imports a page loaded through `lazyWithReload`. Layout wraps every routed page in one, keyed on the path, so navigating away recovers. Caught errors are sent to Logs → Browser through the error reporter (`reportError`), since React does not pass them to `window.onerror`.

| Prop        | Type                 | Notes                                   |
| ----------- | -------------------- | --------------------------------------- |
| `resetKeys` | array                | Clears the error when any value changes |
| `fallback`  | fn({ error, reset }) | Custom fallback                         |
| `onError`   | fn(error, info)      | Called from `componentDidCatch`         |
| `title`     | string               | Override the fallback heading           |

## Helpers (not components)

- `keyNav.js` - `nextTabIndex`, `nextOptionIndex`, `typeaheadIndex`: the roving-index key logic, unit-tested.
- `../../utils/clipboard.js` - `copyText(text, { success, failure })`, the one place that calls `navigator.clipboard`.
- `confirmStore.js` - the queue behind `confirm()`.
- `useOverlay.js` - focus trap, Escape, scroll lock and focus restore for Modal and MobileDrawer; call it directly for a dialog with its own layout (the prompt HistoryDrawer). A unit test fails when a `role="dialog"` does not use it.
- `useListbox.js` - open state and keyboard handling for CustomSelect and MultiSelect.
