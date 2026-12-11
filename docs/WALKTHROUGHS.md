# Walkthroughs

A walkthrough is a scripted, replayable tour of a page in the app. A **scenario** is a JSON file describing the page, a boot overlay and phases of steps; a **session** is one run of a scenario. The `/walkthroughs/:sessionId/stream` page plays a session in one to four same-origin iframes with a boot overlay and a progress HUD, so you can capture it with OBS or a similar tool, while `/walkthroughs/:sessionId/admin` gives live controls.

Any page can be driven with the built-in **DOM actions** (click, type, scroll, hover), with no changes to the page. A page can also opt into the **bridge** to expose its own actions and state; the MUD dashboard is the first client (see `plugins/void-plugin-mud/walkthroughs/mud-demo.json`). A session can **loop** for unattended streams.

## Scenario format

```json
{
  "id": "my-tour",
  "name": "My tour",
  "description": "Optional",
  "target": { "route": "/mud", "frames": 1 },
  "boot": { "lines": ["> mounting /mud", "> rolling the dice"] },
  "phases": [
    {
      "name": "New game",
      "description": "Optional",
      "steps": [
        {
          "description": "Create a game",
          "action": "mud.newGame",
          "args": { "theme": "terminal" },
          "wait": { "state": "status", "in": ["idle", "error"] },
          "timeout": 600000
        },
        { "wait": { "state": "turnCount", "equals": 1 }, "timeout": 5000 }
      ]
    }
  ]
}
```

Validation (`server/lib/walkthrough-schema.js`):

| Field | Rule |
|-------|------|
| `id` | `^[a-z0-9-]{1,64}$` |
| `name` | Required, non-empty |
| `target.route` | Starts with `/`; the page loaded in each frame |
| `target.frames` | Integer 1 to 4 |
| `boot.lines` | Optional array of strings shown in the boot overlay |
| `phases` | Non-empty array of `{ name, description?, steps[] }` |
| step | Needs an `action`, a `wait`, or both |
| `step.action` | A page action `namespace.name`, matching `^[a-z0-9]+\.[A-Za-z0-9]+$`, or a DOM action: `click`, `type`, `scroll`, `hover`. Anything else is rejected |
| `step.args` | Object passed to a page action (page actions only) |
| `step.selector` | DOM actions only: CSS selector, 1 to 500 characters. Required for `click`, `type` and `hover` |
| `step.text` | `type` only, required: up to 500 characters. A `type` selector may not mention `password` or `type=file` |
| `step.to` | `scroll` only: `"top"`, `"bottom"` or `{ x, y }` (integers 0 to 1000000). A `scroll` takes a `selector` or `to`, not both |
| `step.frame` | Integer 1 to 4 (default 1), not above `target.frames` |
| `step.delay` | Milliseconds before the step, 0 to 600000 |
| `step.timeout` | Milliseconds a `wait` may take, 100 to 3600000 (default 15000). For a DOM action it also bounds the wait for the element (default 10000, at most 60000) |
| `step.wait` | `{ state, equals }`, `{ state, exists }`, `{ state, in: [...] }` (one condition only) or `{ event }`. `state` is a dotted path into the page's state object |

Steps run in order. A page action is sent to the frame and its result awaited, a DOM action runs on the frame's document, then the `wait` (if any) is polled every 500 ms (state) or listened for (event). A failed action or a timeout fails the session at that step.

## DOM actions

DOM actions need no bridge: the stream page runs them itself on the frame's document, so they work on any page of the app, bridged or not, and can be mixed freely with page actions and waits in one scenario.

```json
{ "action": "click", "selector": "[data-testid='new-game']" },
{ "action": "type", "selector": "input[name='search']", "text": "dragons" },
{ "action": "hover", "selector": ".card:first-child" },
{ "action": "scroll", "selector": "#results" },
{ "action": "scroll", "to": "bottom" },
{ "action": "scroll", "to": { "x": 0, "y": 600 } }
```

| Action | What it does |
|--------|--------------|
| `click` | Scrolls the element into view and clicks it. Fails on a disabled element |
| `type` | Focuses a text field (`input` of type text, search, email, url, tel or number, or a `textarea`), clears it and types `text` one character at a time (about 40 ms each), firing `input` events and a final `change`, so React-controlled fields update. Read-only and disabled fields fail |
| `hover` | Fires `pointerover`, `pointerenter`, `mouseover`, `mouseenter`, `pointermove` and `mousemove` on the element. Synthetic events do not apply CSS `:hover` styles, only the page's own hover handlers |
| `scroll` | With `selector`, scrolls the element into view (centred, smooth). With `to`, scrolls the frame's window to the top, the bottom or a point. Pages that scroll an inner container rather than the window should use a `selector` |

Each DOM step first waits for its element (polled every 100 ms) for `timeout` (default 10 s, at most 60 s) and fails with `Element not found: <selector> (waited N ms)` if it never appears; an invalid selector fails at once. Events a DOM step causes can satisfy its `wait: { event }` if the page has a bridge.

Limits that keep the runner on the app:

- It only touches a document on the app's own origin (anything else, including a frame that is still `about:blank`, counts as not loaded yet). The browser enforces the same rule, since only a same-origin frame's document is reachable.
- `click` refuses a link (`a[href]`, `area[href]`) or submit button whose target resolves to another origin (`javascript:` URLs included), so a scenario never navigates off the app.
- `type` refuses password and file inputs, both in the scenario (selector) and on the page (the element's type).
- Everything runs in the owner's own browser, in the stream page's frames; nothing runs on the server.

## Where scenarios live

| Source | Location | Editable |
|--------|----------|----------|
| User | `data/walkthroughs/scenarios/<id>.json` | Yes |
| Plugin | `<plugin>/walkthroughs/*.json`, for plugins declaring the `walkthrough` capability | No (read-only; PUT/DELETE answer 409). Duplicate it to get an editable copy |

The `/walkthroughs` page lists both kinds, edits user scenarios as JSON and duplicates plugin ones.

## Sessions

`POST /api/walkthroughs/sessions { scenarioId }` creates a session in state `created`, with `run: 1`. Sessions move through a validated state machine:

```
created -> booting -> running <-> paused
                      running -> completed | failed | stopped
booting -> failed | stopped        paused -> stopped
```

`reset` is the only way out of `completed`, `failed` or `stopped` (back to `created`, run counter back to 1). Illegal transitions answer 409. Every change is broadcast as a `walkthrough:session` Socket.IO event to the owner.

### Loop mode

`POST /api/walkthroughs/sessions { scenarioId, loop: true, loopPauseSec: 30 }` creates a looping session for unattended streams (`loopPauseSec` is optional, an integer 0 to 600, default 0, and only allowed with `loop: true`). When the scenario finishes, the stream page reports `completed` as usual; for a loop session the server counts the run instead of ending the session: `run` goes up by one, the position and `completedSteps` go back to 0 and the status stays `running`. The stream page waits `loopPauseSec` and plays the scenario again from the first step, in the same frames (pages are not reloaded, so a scenario that loops should set up its own starting state).

The run counter shows in the stream HUD (`RUN 3 · RUNNING`), on the admin page and in the sessions list; the **Loop until stopped** switch and pause on the `/walkthroughs` page apply to sessions started from there.

- **Stop** ends the loop at once, whether a step, a delay or the pause between runs is in progress: the step's wait and the pause are cancelled and their timers cleared, and the frames' pending requests are dropped.
- **Pause** holds the next step, or the next run if it comes during the pause between runs.
- A **failed** run ends the session as usual (status `failed`); `reset` starts over at run 1.

## API

All routes are under `/api/walkthroughs`. Reads are open; **every write requires the owner key**.

| Route | Purpose |
|-------|---------|
| `GET /scenarios`, `GET /scenarios/:id` | List or read scenarios (each carries its source) |
| `POST /scenarios`, `PUT /scenarios/:id`, `DELETE /scenarios/:id` | Create, update, delete a user scenario |
| `POST /scenarios/:id/duplicate { newId }` | Editable copy |
| `GET /sessions`, `GET /sessions/:id` | List or read sessions |
| `POST /sessions { scenarioId, loop?, loopPauseSec? }` | Create a session (see [Loop mode](#loop-mode)) |
| `POST /sessions/:id/{boot,start,pause,stop,reset}` | State transitions |
| `POST /sessions/:id/progress { phase, step, status, error }` | Progress report from the stream page |
| `DELETE /sessions/:id` | Delete a session |

## Making a page controllable (the bridge)

A page opts in with `useWalkthroughBridge`. It does nothing unless the page runs inside an iframe loaded with `?walkthrough=1`, and it only talks to a parent of the **same origin**.

```jsx
import { useWalkthroughBridge } from '@void/walkthrough/useWalkthroughBridge';

const { emit } = useWalkthroughBridge({
  // Names are matched as "namespace.name" by scenario steps; only own properties are callable.
  actions: {
    'demo.openItem': async ({ id }) => { /* ... */ return { opened: id }; },
  },
  // Returns a plain object; scenario `wait.state` paths read from it.
  getState: () => ({ status, itemId }),
});

emit('demo:done', { itemId });   // satisfies a { wait: { event: 'demo:done' } } step
```

`actions` and `getState` may change between renders; the hook keeps the latest. Long operations should start work and return, then let the scenario `wait` on state: a command that outlasts the transport timeout fails the step.

Protocol (`window.postMessage`, same origin only): `walkthrough:ready` (frame announces its action names), `walkthrough:command` / `walkthrough:response` (run an action), `walkthrough:query` / `walkthrough:state` (read state) and `walkthrough:event` (frame to runner).

The MUD dashboard registers `mud.selectGame`, `mud.newGame`, `mud.nextTurn`, `mud.showTurn`, `mud.regenerateNarration` and `mud.showRender`, with state `{ gameId, turn, turnCount, status, outcome, card }`.

## Streaming for OBS

1. Create a session from `/walkthroughs`.
2. Open `/walkthroughs/<sessionId>/stream` in the capture browser (full screen, no app chrome). It boots the session, plays the boot overlay and then starts the session on its own.
3. Control the run from `/walkthroughs/<sessionId>/admin` (pause, stop, reset).

The stream page needs the owner key like any other owner-only page. The app sends `X-Frame-Options: SAMEORIGIN`, so it can only frame itself.
