# Walkthroughs

A walkthrough is a scripted, replayable tour of a page in the app. A **scenario** is a JSON file describing the page, a boot overlay and phases of steps; a **session** is one run of a scenario. The `/walkthroughs/:sessionId/stream` page plays a session in one to four same-origin iframes with a boot overlay and a progress HUD, so you can capture it with OBS or a similar tool, while `/walkthroughs/:sessionId/admin` gives live controls.

Any page can take part by opting into the **bridge**; the MUD dashboard is the first client (see `plugins/void-plugin-mud/walkthroughs/mud-demo.json`).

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
| `step.action` | `namespace.name`, matching `^[a-z0-9]+\.[A-Za-z0-9]+$` |
| `step.args` | Object passed to the action |
| `step.frame` | Integer 1 to 4 (default 1), not above `target.frames` |
| `step.delay` | Milliseconds before the step, 0 to 600000 |
| `step.timeout` | Milliseconds a `wait` may take, 100 to 3600000 (default 15000) |
| `step.wait` | `{ state, equals }`, `{ state, exists }`, `{ state, in: [...] }` (one condition only) or `{ event }`. `state` is a dotted path into the page's state object |

Steps run in order. An action is sent to the frame and its result awaited, then the `wait` (if any) is polled every 500 ms (state) or listened for (event). A failed action or a timeout fails the session at that step.

## Where scenarios live

| Source | Location | Editable |
|--------|----------|----------|
| User | `data/walkthroughs/scenarios/<id>.json` | Yes |
| Plugin | `<plugin>/walkthroughs/*.json`, for plugins declaring the `walkthrough` capability | No (read-only; PUT/DELETE answer 409). Duplicate it to get an editable copy |

The `/walkthroughs` page lists both kinds, edits user scenarios as JSON and duplicates plugin ones.

## Sessions

`POST /api/walkthroughs/sessions { scenarioId }` creates a session in state `created`. Sessions move through a validated state machine:

```
created -> booting -> running <-> paused
                      running -> completed | failed | stopped
booting -> failed | stopped        paused -> stopped
```

`reset` is the only way out of `completed`, `failed` or `stopped` (back to `created`). Illegal transitions answer 409. Every change is broadcast as a `walkthrough:session` Socket.IO event to the owner.

## API

All routes are under `/api/walkthroughs`. Reads are open; **every write requires the owner key**.

| Route | Purpose |
|-------|---------|
| `GET /scenarios`, `GET /scenarios/:id` | List or read scenarios (each carries its source) |
| `POST /scenarios`, `PUT /scenarios/:id`, `DELETE /scenarios/:id` | Create, update, delete a user scenario |
| `POST /scenarios/:id/duplicate { newId }` | Editable copy |
| `GET /sessions`, `GET /sessions/:id` | List or read sessions |
| `POST /sessions { scenarioId }` | Create a session |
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
