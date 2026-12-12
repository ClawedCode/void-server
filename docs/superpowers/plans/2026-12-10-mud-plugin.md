# MUD Game-Master Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an owner-key security layer, an expanded plugin interface, a core walkthrough/streaming framework and a headless render service to void-server, then port the game-master MUD studio into `plugins/void-plugin-mud/` on top of them.

**Architecture:** Core gains five reusable pieces (safe-path/HTTP-error helpers, owner key + `requireOwner`, render service, capability-based plugin context, walkthroughs). The MUD plugin is a normal in-tree core plugin that only touches void-server through the `ctx` it is given, keeps all data in `data/void-plugin-mud/`, and renders its own nested routes via an `App` export.

**Tech Stack:** Node 26 (CommonJS server), Express 4, socket.io 4, Playwright 1.57 chromium, React 19 + react-router 7 + Tailwind 4, `node:test` for unit tests, cucumber+Playwright for E2E.

**Spec:** `docs/superpowers/specs/2026-12-10-mud-plugin-design.md`

## Source code being ported

The original code lives in a private source tree. Its location is given to the executor as the shell variable `SRC` at execution time. **Never write that tree's name or path into any committed file, commit message, comment, or doc.** Paths below written `$SRC/...` are read-only references.

## Global Constraints

- CommonJS on the server (`require`/`module.exports`); ESM JSX on the client.
- Express **4**: async handlers must be wrapped in `asyncRoute()` (Task 1); errors are thrown as `HttpError(status, message)` and rendered by the existing error handler at `server/index.js:919` as `{ success: false, error }`.
- AGENTS.md rules: no hardcoded colors (CSS vars / Tailwind theme classes), `toast` from `react-hot-toast` not `alert`, avoid try/catch, functional components, all user data under `data/`, CHANGELOG.md entry under current version.
- No Redux on the client: port Redux slices to hooks.
- Plugin code never `require`s anything under `server/` and never builds user-data paths from `__dirname`/`process.cwd()`; it uses `ctx`.
- No `child_process` anywhere in the plugin. No `file://` URLs in rendered HTML. No `--no-sandbox` unless `VOID_IN_CONTAINER=1`.
- Every id from a request passes `assertSafeId` (`^[A-Za-z0-9_-]{1,80}$`); every data path is built with `resolveInside(base, ...)`.
- The whole `/api/mud` router and all walkthrough writes use `requireOwner`.
- Porting rules for every `$SRC` file: drop wallet/deposit/treasure/Solana fields and UI; drop persona names and hardcoded accounts (host/player come from player records); replace `CONTENT_PATHS.*` with paths under `ctx.dataDir`; replace `promptExecutor.executeStage`/`LLMProvider`/`CodexProvider` with the plugin's `runStage` (Task 14); replace socket `broadcast` with `ctx.services.broadcast`; replace `apiService`/`socketService` on the client with `apiJson` (Task 3) and `useWebSocket`.
- Unit tests: `node --test`; core tests in `tests/unit/`, plugin tests in `plugins/void-plugin-mud/tests/`. Command: `npm run test:unit`.

## Review Focus

1. **AI provider missing, disabled, or erroring** → MUD AI endpoints answer `503 { error: "AI provider unavailable: <reason>" }` and the UI toasts it; no partial game files written. Test: Task 14 `runStage surfaces provider failure as 503`.
2. **Malformed LLM output** (non-JSON where JSON expected, empty narration) → turn generation fails with 502 and the game on disk is unchanged. Test: Task 15 `nextTurn leaves game untouched when narrator returns garbage`.
3. **Double-click / concurrent generation on one game** → second request gets `409 { error: "Game is busy" }`; turn files never interleave. Test: Task 15 `concurrent nextTurn on same game returns 409`.
4. **Stale or rotated owner key in a browser** → first owner-only call returns 401, the unlock screen reappears, nothing fails silently. Test: Task 2 `rotated key is rejected`, Task 3 `apiFetch emits void:owner-required on 401`.
5. **Chromium unavailable** (not installed / sandbox can't start) → turn HTML is still saved; PNG endpoint returns `503 { error: "Renderer unavailable: ..." }`. Test: Task 16 `render failure keeps html and reports 503`.

---

## Phase A — Core foundation

### Task 1: Unit-test harness, safe-path and HTTP-error helpers

**Files:**
- Modify: `package.json` (add script `"test:unit": "node --test \"tests/unit/**/*.test.js\" \"plugins/void-plugin-mud/tests/**/*.test.js\""`)
- Create: `server/lib/safe-path.js`, `server/lib/http-error.js`
- Test: `tests/unit/safe-path.test.js`, `tests/unit/http-error.test.js`

**Interfaces:**
- Produces:
  - `class HttpError extends Error { constructor(status: number, message: string); status }`
  - `asyncRoute(fn: (req,res,next) => Promise<any>) => express handler` (forwards rejections to `next`)
  - `isSafeId(id: unknown, max = 80): boolean` — `^[A-Za-z0-9_-]{1,max}$`
  - `assertSafeId(id: unknown, label = 'id'): string` — throws `HttpError(400, "Invalid <label>")`
  - `resolveInside(baseDir: string, ...segments: string[]): string` — absolute path; throws `HttpError(400, "Path escapes data directory")` if result is not `baseDir` or under `baseDir + path.sep`

- [ ] **Step 1: Write failing tests**

```js
test('isSafeId accepts slugs and rejects traversal', () => {
  assert.equal(isSafeId('mud_terminal_1763'), true)
  for (const bad of ['../x', 'a/b', '', 'a'.repeat(81), 'a b', '%2e%2e', null, 5]) assert.equal(isSafeId(bad), false)
})
test('resolveInside blocks escape', () => {
  assert.equal(resolveInside('/d', 'games', 'g1'), path.resolve('/d/games/g1'))
  assert.throws(() => resolveInside('/d', '..', 'etc'), e => e.status === 400)
  assert.throws(() => resolveInside('/d', '/etc/passwd'), e => e.status === 400)
  assert.throws(() => resolveInside('/data', '../data2/x'), e => e.status === 400)
})
test('asyncRoute forwards rejection to next', async () => {
  const err = new HttpError(418, 'teapot'); let got
  await asyncRoute(async () => { throw err })({}, {}, e => { got = e })
  assert.equal(got, err)
})
```

- [ ] **Step 2:** Run `npm run test:unit` — Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement both modules.
- [ ] **Step 4:** Run `npm run test:unit` — Expected: PASS.
- [ ] **Step 5:** Commit `feat(core): safe-path and http-error helpers with unit test harness`.

### Task 2: Owner key service, `requireOwner`, owner routes, socket owner room

**Files:**
- Create: `server/services/owner-key-service.js`, `server/middleware/require-owner.js`, `server/routes/owner.js`
- Modify: `server/index.js` (mount `/api/owner`; replace `requireLocalOrAdmin` at `:101-112` and all its uses with `requireOwner`; add `io.use` owner auth; call `loadOrCreateKey` at startup and log the unlock hint once), `server/utils/broadcast.js` (add `broadcastToOwner`)
- Test: `tests/unit/owner-key.test.js`, `tests/unit/require-owner.test.js`

**Interfaces:**
- Produces:
  - `loadOrCreateKey(dataDir: string): string` — reads `data/.owner-key` or writes 32 random bytes as hex, mode `0o600`
  - `getKey(): string`, `verifyKey(candidate: unknown): boolean` (`crypto.timingSafeEqual`, false for non-strings/length mismatch), `rotateKey(): string`
  - `isLoopback(req): boolean` — uses `req.socket.remoteAddress`; uses `req.ip` only when `process.env.TRUST_PROXY` is set
  - `extractToken(req): string|null` — `Authorization: Bearer <t>`
  - `requireOwner(req,res,next)` — passes when token verifies **or** equals `process.env.ADMIN_TOKEN`; else `401 { success:false, error:"Owner key required" }`. Loopback alone does NOT pass.
  - Routes: `GET /api/owner/key` (loopback only, else 403) → `{ key }`; `POST /api/owner/verify {key}` → `{ valid }` (express-rate-limit 10/min); `POST /api/owner/rotate` (requireOwner) → `{ key }`; `GET /api/owner/status` → `{ owner: boolean }`
  - Socket: `io.use` reads `socket.handshake.auth?.key`; valid → `socket.data.owner = true`, `socket.join('owner')`. Never rejects the connection.
  - `broadcastToOwner(event: string, payload: any): void` → `io.to('owner').emit(...)`

- [ ] **Step 1: Write failing tests**

```js
test('loadOrCreateKey persists 64-hex key with 0600', ...)          // stat.mode & 0o777 === 0o600, same key on second call
test('verifyKey rejects wrong, empty, non-string', ...)
test('rotated key is rejected', () => { const old = getKey(); rotateKey(); assert.equal(verifyKey(old), false) })
test('requireOwner: loopback without key -> 401', ...)              // req.socket.remoteAddress = '127.0.0.1', no header
test('requireOwner: valid bearer -> next()', ...)
test('requireOwner: ADMIN_TOKEN -> next()', ...)
test('isLoopback ignores X-Forwarded-For unless TRUST_PROXY', ...)
```

- [ ] **Step 2:** `npm run test:unit` — FAIL.
- [ ] **Step 3:** Implement service, middleware, routes, index/broadcast wiring.
- [ ] **Step 4:** `npm run test:unit` — PASS. Then `pm2 restart void-server`, `curl -s localhost:4401/api/owner/status` → `{"owner":false}`; `curl -s localhost:4401/api/owner/key` → `{"key":"<64 hex>"}`; `curl -s -X POST localhost:4401/api/plugins/x/enable` → 401.
- [ ] **Step 5:** Commit `feat(core): owner key and requireOwner guard`.

### Task 3: Client owner key, `apiFetch`, unlock screen, socket auth, dev bind

**Files:**
- Create: `client/src/utils/owner.js`, `client/src/utils/api.js`, `client/src/components/OwnerGate.jsx`
- Modify: `client/src/contexts/WebSocketContext.jsx` (pass `auth: { key }`, reconnect on `void:owner-changed`), `client/src/components/Layout.jsx` (render `<OwnerGate/>`), `client/vite.config.js` (`host: process.env.VITE_HOST || '127.0.0.1'`; alias `'@void': path.resolve(__dirname, 'src')`), `client/src/pages/PluginManager.jsx` (use `apiFetch` for guarded calls), `docs/REMOTE-ACCESS.md` (unlock instructions)
- Test: `tests/unit/client-api.test.js` (imports the ESM util via dynamic `import()`; util must not touch DOM at import time)

**Interfaces:**
- Produces:
  - `getOwnerKey(): string|null` (localStorage `void-owner-key`), `setOwnerKey(k)`, `clearOwnerKey()` — set/clear dispatch `window` event `void:owner-changed`
  - `ensureOwnerKey(): Promise<boolean>` — if none stored, `GET /api/owner/key`; on 200 store it
  - `apiFetch(path: string, opts?: RequestInit): Promise<Response>` — adds `Authorization: Bearer <key>` when present; on 401 dispatches `void:owner-required`
  - `apiJson(path, opts?): Promise<any>` — JSON body helper (`body` objects auto-stringified); throws `Error(data.error || statusText)` on `!ok`
  - `<OwnerGate/>` — calls `ensureOwnerKey()` on mount; on `void:owner-required` shows modal with key input → `POST /api/owner/verify` → `setOwnerKey` + toast success, or toast error
  - Plugins import with `import { apiJson } from '@void/utils/api'`

- [ ] **Step 1:** Failing tests: `apiFetch adds bearer header when key stored`, `apiFetch emits void:owner-required on 401`, `apiJson throws server error message` (stub `globalThis.fetch`, `localStorage`, `window` with EventTarget).
- [ ] **Step 2:** `npm run test:unit` — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm run test:unit` — PASS. `npm run build --prefix client` succeeds. Manual: open `http://localhost:4401` → no prompt (auto-unlocked); in a private window on another host / with localStorage cleared and `/api/owner/key` blocked → plugin enable shows unlock modal.
- [ ] **Step 5:** Commit `feat(client): owner unlock flow and apiFetch`.

### Task 4: Render service

**Files:**
- Create: `server/services/render-service.js`
- Modify: `Dockerfile` (add `ENV VOID_IN_CONTAINER=1`), `server/index.js` (close renderer on shutdown)
- Test: `tests/unit/render-service.test.js`

**Interfaces:**
- Produces:
  - `chromiumLaunchArgs(env = process.env): string[]` — includes `--no-sandbox` iff `env.VOID_IN_CONTAINER === '1'`
  - `htmlToPng(html: string, { width = 1080, height = 1350, delayMs = 0, timeoutMs = 30000 } = {}): Promise<Buffer>` — one shared chromium (`chrome-finder` executable if found, else Playwright bundled), max 2 concurrent pages (simple queue), `page.setContent(html, { waitUntil: 'load' })`, every request whose URL does not start with `data:` or `about:` is aborted via `page.route('**/*')`
  - On launch failure throws `HttpError(503, "Renderer unavailable: <reason>")`
  - `close(): Promise<void>`

- [ ] **Step 1:** Failing tests: `chromiumLaunchArgs sandbox only in container`; `htmlToPng returns PNG of requested size` (check `89 50 4E 47` signature and IHDR width/height 1080×1350); `htmlToPng blocks network` (start `http.createServer` on port 0 counting hits, render `<img src="http://127.0.0.1:${port}/x">` and `<link rel=stylesheet href=...>`, assert hits === 0). Mark the two browser tests `{ skip: !chromiumAvailable }` where `chromiumAvailable` is detected once.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(core): sandboxed html-to-png render service`.

### Task 5: Capability-based plugin loader

**Files:**
- Create: `server/plugin-loader.js` (move `loadPluginManifest`/`loadPlugins` out of `server/index.js:379-507`)
- Create: `server/services/plugin-api/plugin-ai.js`
- Modify: `server/index.js` (call `loadPlugins(app, core)`; `/api/plugins` response includes `capabilities` and `navItems`), `client/src/pages/PluginManager.jsx` (show capabilities as badges)
- Test: `tests/unit/plugin-loader.test.js`, `tests/unit/plugin-ai.test.js`

**Interfaces:**
- Consumes: Task 1 helpers, Task 2 `requireOwner`/`broadcastToOwner`, Task 4 `htmlToPng`.
- Produces:
  - Manifest additions: `"capabilities": string[]` ⊆ `["ai","render","broadcast","walkthrough"]`; `"nav": { "section", "title", "icon", "items"?: [{ "title", "path", "icon" }] }` (`path` relative to mountPath).
  - `buildPluginContext({ manifest, pluginName, mountPath, app, core }): ctx` where
    ```
    ctx = { mountPath, apiPath: `/api${mountPath}`, dataDir /* data/<pluginName>, mkdir -p */,
            services: { express, browserService, ffmpegService,
                        ai?, render?: { htmlToPng }, broadcast?: (event, payload) => broadcastToOwner(`${short}:${event}`, payload) },
            guards: { requireOwner }, lib: { assertSafeId, isSafeId, resolveInside, asyncRoute, HttpError, rateLimit /* express-rate-limit factory */ },
            log: { info, warn, error } /* prefixed "[<short>]" */ }
    ```
    `short` = pluginName without `void-plugin-`. Capabilities not declared are `undefined`. `walkthrough` declares client-side use only (no server object).
  - `createPluginAi(aiProvider): { generate(prompt: string, { tier = 'medium', system, json = false } = {}): Promise<string|object> }` — calls `aiProvider.generate(prompt, { modelType: tier, systemPrompt: system })`; provider throw or `{success:false}` → `HttpError(503, "AI provider unavailable: <error>")`; `json: true` strips ``` fences and `JSON.parse`s, failure → `HttpError(502, "AI returned invalid JSON")`.
  - Remove the sibling-directory fallback scan (`server/index.js:408-420`) — plugins only load from `plugins/` and `data/plugins/`.

- [ ] **Step 1:** Failing tests: `undeclared capabilities are undefined`; `dataDir is data/<name> and exists`; `lib.rateLimit returns middleware`; `broadcast prefixes event and targets owner room`; `apiPath derives from mountPath`; `plugin-ai maps tier to modelType`; `plugin-ai provider failure is 503`; `plugin-ai json mode parses fenced JSON`; `plugin-ai json mode invalid is 502`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `pm2 restart void-server`; ascii + verify plugins still load (`curl -s localhost:4401/api/plugins`).
- [ ] **Step 5:** Commit `feat(core): capability-based plugin context`.

### Task 6: Client plugin nav + nested plugin routing

**Files:**
- Modify: `client/src/components/Navigation.jsx:190-232` (read flat `navSection/navTitle/navIcon`; if `navItems` present, render a section titled `navTitle` with one child per item at `mountPath + item.path`), `client/src/pages/PluginViewer.jsx:70-107` (if `pluginModule.App` exists, render `lazy(pluginModule.App)` inside `Suspense` and let it own nested `<Routes>`; else existing behavior)
- Modify: `client/vite-plugin-discover-plugins.js` only if needed so `App` lazy export resolves.

**Interfaces:**
- Produces: plugin client entry may export `App: () => import('./App')`; inside, routes are relative (`<Route path="library/themes/:id" .../>`). Nav items get icons via `getIcon(name)`.

- [ ] **Step 1:** Add an E2E scenario `tests/e2e/features/plugins/plugin-nav.feature`: "ASCII plugin nav shows title 'ASCII' and terminal icon" (fails today because title falls back to plugin name).
- [ ] **Step 2:** Run `npx cucumber-js tests/e2e/features/plugins/plugin-nav.feature` — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS; `npm run build --prefix client` succeeds.
- [ ] **Step 5:** Commit `fix(client): honor plugin nav config; support nested plugin apps`.

### Task 7: Walkthrough server (storage, sessions, routes)

**Files:**
- Create: `server/services/walkthrough-service.js`, `server/routes/walkthroughs.js`, `server/lib/walkthrough-schema.js`
- Modify: `server/index.js` (mount `/api/walkthroughs`)
- Test: `tests/unit/walkthrough-schema.test.js`, `tests/unit/walkthrough-service.test.js`

**Interfaces:**
- Consumes: Task 1, Task 2.
- Produces:
  - Storage `data/walkthroughs/scenarios/<id>.json`, `data/walkthroughs/sessions/<id>.json`; ids `^[a-z0-9-]{1,64}$` for scenarios, sessions `wt-<Date.now()>-<4 hex>`.
  - `validateScenario(obj): { ok: true, scenario } | { ok: false, errors: string[] }` — shape per spec §3: `{ id, name, description?, target: { route: string starting "/", frames: 1..4 }, boot?: { lines: string[] }, phases: [{ name, description?, steps: [{ frame?: 1..4 = 1, action?: string /^[a-z0-9]+\.[A-Za-z0-9]+$/, args?: object, delay?: 0..600000, wait?: { state: string, equals?|exists?|in? } | { event: string }, timeout?: 100..3600000, description? }] }] }`; each step must have `action` or `wait`.
  - Session: `{ id, scenarioId, status: 'created'|'booting'|'running'|'paused'|'completed'|'failed'|'stopped', currentPhase, currentStep, completedSteps, error?, createdAt, updatedAt }`; `transition(session, to): session` throws `HttpError(409)` on illegal moves (`created→booting→running⇄paused`, `running→completed|failed|stopped`, `paused→stopped`, `any terminal→created` only via reset).
  - Routes: `GET/POST /scenarios`, `GET/PUT/DELETE /scenarios/:id`, `GET/POST /sessions` (`{scenarioId}`), `GET/DELETE /sessions/:id`, `POST /sessions/:id/{boot,start,pause,stop,reset}`, `POST /sessions/:id/progress {phase, step, status?, error?}`. Writes use `requireOwner`; every change `broadcastToOwner('walkthrough:session', session)`.
  - Ship `data_template/walkthroughs/scenarios/` — empty (the MUD example ships with the plugin, Task 20).

- [ ] **Step 1:** Failing tests: `validateScenario accepts minimal scenario`, `rejects step without action or wait`, `rejects frames > 4`, `transition rejects running→created`, `progress advances completedSteps`, `scenario id traversal rejected`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(core): walkthrough scenarios and sessions API`.

### Task 8: Walkthrough bridge + runner (client, pure logic)

**Files:**
- Create: `client/src/walkthrough/bridge.js` (frame side), `client/src/walkthrough/runner.js` (host side, pure), `client/src/walkthrough/conditions.js`, `client/src/walkthrough/useWalkthroughBridge.js`
- Test: `tests/unit/walkthrough-runner.test.js`, `tests/unit/walkthrough-conditions.test.js`

**Interfaces:**
- Produces:
  - Messages (all `postMessage(msg, window.location.origin)`; all listeners drop `event.origin !== window.location.origin`): host→frame `{ type: 'walkthrough:command', id, action, args }`, `{ type: 'walkthrough:query', id }`; frame→host `{ type: 'walkthrough:response', id, ok, result?, error? }`, `{ type: 'walkthrough:state', id, state }`, `{ type: 'walkthrough:event', name, data }`, `{ type: 'walkthrough:ready', actions: string[] }`.
  - `useWalkthroughBridge({ actions: Record<string, (args) => any|Promise<any>>, getState: () => object })` — no-op unless `window.parent !== window` and URL has `?walkthrough=1`; returns `{ emit(name, data) }`.
  - `evaluateCondition(cond, state): boolean` — `state` path by dot notation; `equals` deep-equal, `exists` boolean, `in` array membership.
  - `createRunner({ scenario, send(frame, msg): Promise<response>, waitForEvent(frame, name, timeoutMs), getState(frame), sleep, onProgress({phase, step, status, error?}) }): { run(fromPhase = 0, fromStep = 0): Promise<'completed'|'failed'|'stopped'>, pause(), resume(), stop() }` — per step: `sleep(delay)` → run `action` (await response, `ok:false` → failed) → if `wait.state` poll `getState` every 500 ms until true or `timeout` (default 15000) → if `wait.event` await event or timeout. Timeout → `failed` with `error: "Timed out waiting: <desc>"`.

- [ ] **Step 1:** Failing tests with fake `send/getState/sleep` (fake clock): `runner executes steps in order`, `runner fails on action error`, `runner times out state wait`, `runner resumes from given phase/step`, `stop halts before next step`, `evaluateCondition handles equals/exists/in and missing paths`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(client): walkthrough bridge and runner`.

### Task 9: Walkthrough pages (list/editor, admin, stream)

**Files:**
- Create: `client/src/pages/walkthroughs/WalkthroughsPage.jsx` (scenario list + JSON editor with `validateScenario`-equivalent errors from server + session list), `client/src/pages/walkthroughs/WalkthroughAdminPage.jsx`, `client/src/pages/walkthroughs/WalkthroughStreamPage.jsx`, `client/src/pages/walkthroughs/BootOverlay.jsx`
- Modify: `client/src/App.jsx` (routes `walkthroughs`, `walkthroughs/:sessionId/admin`, `walkthroughs/:sessionId/stream` — stream route rendered **outside** `Layout`, full-screen), `client/src/components/Navigation.jsx` (core item "Walkthroughs", icon `clapperboard`)
- Reference: `$SRC/client/src/pages/MudWalkthroughPage.jsx`, `MudWalkthroughAdminPage.jsx`, `MudWalkthroughStreamPage.jsx` for layout and boot sequence feel only (no live-MUD logic, no audio import; boot text from `scenario.boot.lines` or generic default `["> VOID WALKTHROUGH", "> Loading scenario...", "> READY"]`).

**Interfaces:**
- Consumes: Task 7 routes, Task 8 `createRunner`, Task 3 `apiJson`, `useWebSocket` (`walkthrough:session`).
- Stream page: renders `scenario.target.frames` same-origin iframes of `target.route + '?walkthrough=1&frame=<n>'` in a responsive grid, HUD with phase/step caption and progress bar, reports each step via `POST /sessions/:id/progress`. Admin page: start/pause/stop/reset, live progress.

- [ ] **Step 1:** E2E `tests/e2e/features/core/walkthroughs.feature`: create a scenario targeting `/` with one `wait: { event: 'never' }, timeout: 500` step → start in stream view → session ends `failed` with "Timed out waiting".
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm run build --prefix client`; `npm run lint --prefix client`.
- [ ] **Step 5:** Commit `feat(client): walkthrough pages and stream view`.

---

## Phase B — MUD plugin

### Task 10: Plugin skeleton, starter content, leak check

**Files:**
- Modify: `.gitignore` (add `!plugins/void-plugin-mud/`)
- Create: `plugins/void-plugin-mud/{manifest.json,package.json,README.md}`, `server/index.js`, `server/data-dirs.js`, `server/seed.js`, `client/index.jsx`, `client/App.jsx`, `starter/**`
- Create: `scripts/leak-check.js`, `.leakcheck.local.example`; add `.leakcheck.local` to `.gitignore`; add `"leak-check": "node scripts/leak-check.js"` to `package.json`; call it from `.githooks/pre-commit`
- Test: `plugins/void-plugin-mud/tests/seed.test.js`, `tests/unit/leak-check.test.js`

**Interfaces:**
- Manifest: `name: "void-plugin-mud"`, `defaultMountPath: "/mud"`, `capabilities: ["ai","render","broadcast","walkthrough"]`, `nav: { section: "MUD", title: "MUD", icon: "swords", items: [ {title:"Dashboard",path:"",icon:"layout-dashboard"}, {title:"Themes",path:"/library/themes",icon:"palette"}, {title:"Maps",path:"/library/maps",icon:"map"}, {title:"Templates",path:"/library/templates",icon:"layout-template"}, {title:"Items",path:"/library/items",icon:"package"}, {title:"Clues",path:"/library/clues",icon:"search"}, {title:"Encounters",path:"/library/encounters",icon:"skull"}, {title:"Locations",path:"/library/locations",icon:"map-pin"}, {title:"Invitations",path:"/library/invitations",icon:"mail"}, {title:"Players",path:"/players",icon:"users"} ] }`, `client.entry: "client/index.jsx"`.
- `dataDirs(ctx): { root, themesFile, templatesFile, assetsDir, invitationsFile, mapsDir, mapsIndex, themeCssDir, themeAnimDir, playersDir, avatarsDir, gamesDir }` (all under `ctx.dataDir`).
- `seedIfEmpty(dirs, starterDir): Promise<string[]>` — copies each starter file only when the target is absent; returns copied relative paths.
- Server entry: `module.exports = async (app, ctx) => { await seedIfEmpty(...); const router = ctx.services.express.Router(); router.use(ctx.guards.requireOwner); router.use(express.json({ limit: '4mb' })); const aiLimit = ctx.lib.rateLimit({ windowMs: 60_000, max: 30 }); /* later tasks apply aiLimit to every LLM and render route; sub-routers added by later tasks */ app.use(ctx.apiPath, router) }`.
- Client entry exports `App: () => import('./App')`; `App.jsx` holds `<Routes>` with placeholder pages for every route in spec §5.
- Starter content from `$SRC/content/mud/`: `themes.json` (5 themes), `themes/css/{shared,terminal,lovecraftian}.css`, `themes/animations/{shared,terminal}.js`, `templates.json`, `assets/{items,encounters,locations,clues}.json`, `invitations/invitations.json` → `starter/invitations.json`, the two library map templates in `maps/` (`map_lovecraftian_*.json` and the terminal library map — **not** `mud_*_map.json` game copies) + rebuilt `maps/index.json`, two players `starter/players/{narrator,adventurer}.json` with generic `personaPrompt`. Scrub: no handles, account names, persona names, token/wallet terms, URLs, `timesUsed` reset to 0, `source` fields set to `"starter"`.
- `scripts/leak-check.js`: scans tracked files under `plugins/void-plugin-mud/`, `server/`, `client/src/`, `docs/` for built-in patterns `/\/Users\/[^/\s]+/`, `/localhost:92\d\d/`, base58 32–44-char strings next to "wallet|address|deposit", plus one literal per line from the untracked `.leakcheck.local`; prints `file:line pattern` and exits 1 on any hit. `checkText(text, patterns): {line, pattern}[]` exported for tests.

- [ ] **Step 1:** Failing tests: `seedIfEmpty copies into empty dir`, `seedIfEmpty never overwrites existing file`, `checkText flags /Users/ path and localhost debug port (92xx)`, `checkText flags literal from local list`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement + copy and scrub starter content. Create `.leakcheck.local` locally with the source's handles/persona names/repo name/wallet address (never committed).
- [ ] **Step 4:** PASS; `npm run leak-check` → exit 0; `pm2 restart void-server`; `curl -s localhost:4401/api/mud/anything` → 401; `/mud` shows MUD section with 10 nav items.
- [ ] **Step 5:** Commit `feat(mud): plugin skeleton, starter content, leak check`.

### Task 11: Pure engine + map generator port

**Files:**
- Create: `plugins/void-plugin-mud/server/engine/{action-processor,dice,discovery-tracker,state-formatter,recommendation-builder,map-helpers,map-svg-renderer}.js` from `$SRC/server/utils/mud-*.js` (not `mud-wallet-helper`, `mud-map-renderer`, `mud-map-discovery`, `mud-validator`)
- Create: `plugins/void-plugin-mud/server/mapgen/**` from `$SRC/server/utils/mapgen/**`; `placement/template-loader.js` takes `templatesFile` as a parameter instead of reading a `__dirname`-relative path
- Test: `plugins/void-plugin-mud/tests/{dice,action-processor,mapgen,map-svg}.test.js`

**Interfaces:**
- Produces (names kept from source; list each module's existing exports unchanged except): `loadTemplates(templatesFile: string)`; `MapGenerator` constructor accepts `{ templatesFile }` option.
- [ ] **Step 1:** Failing tests: `dice is deterministic for a seed`, `action-processor: move through exit updates location`, `action-processor: attack applies damage and defeat`, `MapGenerator same seed → identical level JSON`, `MapGenerator produces connected graph (every area reachable)`, `map-svg escapes area names` (name `<script>` appears as `&lt;script&gt;`).
- [ ] **Step 2:** FAIL. **Step 3:** Port (strip wallet fields, fix requires). **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(mud): engine and procedural map generator`.

### Task 12: Library content service + routes

**Files:**
- Create: `plugins/void-plugin-mud/server/services/content-service.js` (from `$SRC/server/services/mud-content-service.js`), `server/routes/library.js` (from `$SRC/server/routes/mud-library.js`), `server/lib/json-store.js`
- Test: `plugins/void-plugin-mud/tests/{json-store,content-service,library-routes}.test.js`

**Interfaces:**
- Consumes: `dirs` (Task 10), `ctx.lib`, `runStage` (Task 14 — this task wires generate endpoints to a `generate` function injected into `createContentService`; until Task 14 lands, tests inject a fake).
- Produces:
  - `json-store`: `readJson(file, fallback)`, `writeJsonAtomic(file, data)` (tmp + rename, per-file promise lock), `withLock(key, fn)` (rejects concurrent second caller with `HttpError(409, "Game is busy")` when `{ exclusive: true }`).
  - `createContentService({ dirs, generate }): { list(kind), get(kind, id), create(kind, body), update(kind, id, body), remove(kind, id), generateEntries(kind, { theme, count, prompt }), themes: {...}, maps: {list, index, get, save, remove, use, generate({ theme, seed, templateId, size })}, templates: {...}, invitations: {..., byTheme, use} }` where `kind ∈ items|clues|encounters|locations`.
  - Routes = spec's library endpoint list, mounted at `/library`. Map files at `maps/<theme>/<id>.json` with both segments via `assertSafeId`.
- [ ] **Step 1:** Failing tests: `writeJsonAtomic survives concurrent writes`, `CRUD round-trip for items`, `maps.get rejects theme "../x"`, `maps.generate returns {level, gameMap}`, `routes: POST /library/items without owner → 401 (via ctx stub)`, `generateEntries uses injected generate and saves results`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(mud): library content service and routes`.

### Task 13: Players service, routes, avatar upload

**Files:**
- Create: `plugins/void-plugin-mud/server/services/player-service.js` (from `$SRC/server/services/mud-character-service.js` + `$SRC/server/routes/mud-players.js`), `server/routes/players.js`
- Test: `plugins/void-plugin-mud/tests/player-service.test.js`

**Interfaces:**
- Produces:
  - Player: `{ id, name, handle?, personaPrompt, characterDescription, level, xp, stats, equipment, record: { gamesPlayed, victories, deaths }, avatar?: "<id>.<ext>" }` (no wallet fields).
  - `createPlayerService({ dirs }): { list, get, create, update, remove, setAvatar(id, { dataBase64, mimeType }), avatarDataUri(id): string|null, recordResult(id, outcome) }`
  - `setAvatar`: decoded ≤ 2 MB; type determined by magic bytes (PNG `89504E47`, JPEG `FFD8FF`, WebP `RIFF....WEBP`) and must match `mimeType`; else `HttpError(400)`.
  - Routes: `GET/POST /players`, `GET/PUT/DELETE /players/:id`, `PUT /players/:id/avatar {dataBase64, mimeType}`, `GET /players/:id/avatar` (sends file with stored content type). No URL-fetch path exists.
- [ ] **Step 1:** Failing tests: `create/get/update/remove`, `setAvatar rejects >2MB`, `setAvatar rejects mismatched magic bytes (html renamed .png)`, `avatarDataUri returns data:image/png;base64,...`, `get rejects id "../x"`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(mud): players with uploaded avatars`.

### Task 14: AI stages — prompts, `runStage`, narrator, validator

**Files:**
- Create: `plugins/void-plugin-mud/server/prompts/*.md` (from `$SRC/server/prompts/stages/mud*.md`, persona-free; persona text injected via `{{hostPersona}}`/`{{playerPersona}}`), `server/ai/stages.js`, `server/ai/run-stage.js`, `server/services/turn-narrator.js` (from `$SRC/server/services/mud-turn-narrator.js`), `server/engine/validator.js` (from `$SRC/server/utils/mud-validator.js`)
- Test: `plugins/void-plugin-mud/tests/{run-stage,turn-narrator,validator}.test.js` (port `$SRC/server/tests/mud-turn-narrator.test.js`)

**Interfaces:**
- Consumes: `ctx.services.ai.generate` (Task 5).
- Produces:
  - `STAGES: Record<string, { file: string, tier: 'light'|'medium'|'deep', json: boolean }>` — `mudNarrator, mudRefine: deep`; `mudPlayer, mudRewriteAction, mudInvitation, mudInvitationResponse, mudOpeningNarration: medium`; `mudSummarizer, mudActionValidator, mudTurnValidator, mudContentGenerate: light`. Validators are `json: true`.
  - `createRunStage({ ai, promptsDir }): (stage: string, vars: Record<string,string>) => Promise<string|object>` — loads prompt file, replaces `{{name}}` (missing var → `''`), calls `ai.generate(prompt, { tier, json })`. Provider errors propagate as the 503/502 from Task 5.
  - Validator: deterministic checks always run; LLM validator stages are used only if their prompt file is non-trivial (> 200 chars) — the two source stubs are replaced by written prompts returning `{ "valid": boolean, "issues": string[] }`.
  - `createTurnNarrator({ runStage }): { invitation, invitationResponse, openingNarration, playerAction, rewriteAction, narration }` — each takes `{ game, host, player, turn, ... }` with `host`/`player` player records; persona text = `record.personaPrompt`.
- [ ] **Step 1:** Failing tests: `runStage substitutes vars and passes tier`, `runStage surfaces provider failure as 503`, `narrator uses host.personaPrompt (no hardcoded persona)`, ported narrator tests, `validator flags move through non-existent exit without LLM`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(mud): AI stages, narrator and validator`.

### Task 15: Game factory, repository, orchestrator, game routes

**Files:**
- Create: `plugins/void-plugin-mud/server/services/{game-repository,game-factory,orchestrator}.js` (from `$SRC/server/services/mud-staged-game-repository.js`, `mud-game-factory.js`, `mud-content-orchestrator.js`, `mud-pre-generator.js`), `server/routes/games.js` (from `$SRC/server/routes/mud.js`, staged-builder section only)
- Test: port `$SRC/server/tests/{mud-staged-game-repository,mud-game-factory,mud-content-orchestrator}.test.js` to `plugins/void-plugin-mud/tests/`, plus new tests below

**Interfaces:**
- Produces:
  - Game metadata: source schema minus `depositRequirement`, `treasureReward`, `hostAccount`, `playerAccount`; plus `hostPlayerId`, `playerPlayerId`, `invitation.publication: null`, each turn `publication: null`.
  - `gameId` = `mud_<theme>_<Date.now()>`; turns `turns/turn-<n>.json` for n ≥ 1; messages always `.md`.
  - `createGameRepository({ dirs, lib })`, `createGameFactory({ content, players, repo })`, `createOrchestrator({ repo, narrator, validator, renderer, broadcast })` (renderer from Task 16, injected; tests pass a fake).
  - Every mutating orchestrator call runs inside `withLock(gameId, fn, { exclusive: true })`.
  - Routes (under `/games`, replacing `/staged`): `GET /`, `POST /` (generate; body `{ theme, hostPlayerId, playerPlayerId, mapId?, templateId?, seed?, autoGenerate? }`), `GET/DELETE /:gameId`, `POST /:gameId/{resume,next-turn}`, `POST /:gameId/turn/generate/{action,narration}`, `POST /:gameId/turn/rewrite-action`, `POST /:gameId/regenerate-narration`, `PUT/DELETE /:gameId/turn/:n`, `PUT /:gameId/area/:areaId`, `POST|PUT|DELETE /:gameId/invitation/response`, `POST|PUT|DELETE /:gameId/opening-narration`, `PUT /:gameId/invitation`. Progress events: `broadcast('game:progress', { gameId, stage, turn })`.
- [ ] **Step 1:** Failing tests (plus ported): `nextTurn leaves game untouched when narrator returns garbage` (fake narrator returns `''` → 502, turn count unchanged, no new files), `concurrent nextTurn on same game returns 409`, `generate requires existing host and player ids`, `game id traversal rejected`, `deleting turn n rewinds to n-1`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(mud): game factory, repository, orchestrator and routes`.

### Task 16: Turn-card HTML generator + render routes

**Files:**
- Create: `plugins/void-plugin-mud/server/services/html-generator.js` (from `$SRC/server/services/mud-html-generator.js`), `server/lib/escape-html.js`, `server/routes/renders.js`
- Test: `plugins/void-plugin-mud/tests/{escape-html,html-generator,renders}.test.js`

**Interfaces:**
- Consumes: Task 11 map-svg, Task 13 `avatarDataUri`, Task 15 repo, `ctx.services.render.htmlToPng`.
- Produces:
  - `escapeHtml(s: unknown): string` (`& < > " '`); `formatNarration(text): string` = `escapeHtml` first, then `[[x]]`/`{{{x}}}`/`**x**` → spans.
  - `createHtmlGenerator({ repo, content, players, dirs, render }): { turnHtml(gameId, n): Promise<string>, saveTurn(gameId, n): Promise<{ htmlPath, pngPath|null, renderError? }>, saveAll(gameId) }`. Missing `themes/css/<theme>.css` → `shared.css` only. Final turn uses the summary layout without deposit/treasure sections.
  - Routes: `GET /games/:gameId/renders/turn-:n.html` (header `Content-Security-Policy: default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'`), `GET /games/:gameId/renders/turn-:n.png`, `POST /games/:gameId/renders/turn-:n`, `POST /games/:gameId/renders/generate-all`.
- [ ] **Step 1:** Failing tests: `narration XSS payloads are escaped` (`<img src=x onerror=alert(1)>`, `"><script>` in narration, action, player name, area name — none appear raw), `markup applies after escaping`, `no file:// in output`, `avatar embedded as data URI`, `theme without css falls back to shared`, `render failure keeps html and reports 503` (render fake throws `HttpError(503)`; html file exists; PNG route → 503).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(mud): escaped turn-card renderer and render routes`.

### Task 17: Client — library CRUD pages

**Files:**
- Create under `plugins/void-plugin-mud/client/`: `hooks/useMudLibrary.js`, `components/library/{LibraryLayout,LibraryHeader,LibraryFilters,LibraryTable,LibraryStats,ThemeBadge}.jsx`, `pages/library/{ThemesPage,CluesPage,ItemsPage,EncountersPage,LocationsPage,InvitationsPage}.jsx` (from `$SRC/client/src/pages/MudLibrary*Page.jsx` and `components/mud/library/*`)
- Modify: `client/App.jsx` routes.

**Interfaces:**
- Consumes: Task 12 routes via `apiJson('/api/mud/library/...')`.
- Rules: replace Redux with `useMudLibrary(kind)` → `{ items, loading, create, update, remove, generate, reload }`; colors via theme classes only; toasts for success/failure; route params `:id` select the detail panel.
- [ ] **Step 1:** E2E `tests/e2e/features/plugins/mud-library.feature`: create item "Test Lantern" → appears in list → edit → delete.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm run lint --prefix client`; build.
- [ ] **Step 5:** Commit `feat(mud): library pages`.

### Task 18: Client — MapView, map builder, templates, template builder

**Files:**
- Create: `plugins/void-plugin-mud/client/components/mapview/{MapView.jsx,MapView.css}` (from `$SRC/client/src/components/mud/mapview/`, not `.bak2`; hex/rgb colors in CSS replaced by CSS variables), `components/AreaEditorModal.jsx`, `pages/library/{MapsPage,TemplatesPage,TemplateBuilderPage}.jsx`
- Modify: `client/App.jsx` routes (`library/maps[/:id[/:roomId]]`, `library/templates[/:id]`, `library/templates/builder[/:id]`).

- [ ] **Step 1:** E2E `mud-maps.feature`: generate map (theme terminal, seed 42) → preview SVG has ≥ 1 area → save → appears in list; open template builder → save template "e2e-template".
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; lint; build.
- [ ] **Step 5:** Commit `feat(mud): map builder and template builder`.

### Task 19: Client — Players page

**Files:** `plugins/void-plugin-mud/client/pages/PlayersPage.jsx` (from `$SRC/client/src/pages/MudPlayersPage.jsx`, wallet UI removed; avatar via file input → base64 → `PUT /players/:id/avatar`; persona prompt textarea).

- [ ] **Step 1:** E2E `mud-players.feature`: create player "E2E Hero" with persona prompt, upload `tests/e2e/fixtures/avatar.png` → avatar shows.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(mud): players page`.

### Task 20: Client — Dashboard, walkthrough actions, example scenario

**Files:**
- Create: `plugins/void-plugin-mud/client/pages/dashboard/{DashboardPage,GameList,GameView,NewGameForm}.jsx` (split from `$SRC/client/src/pages/MudPage.jsx`; publish panel removed), `client/components/{MessageDisplay,TurnEditor,StatsPanel,AreaInfoPanel,MudMapPreview,ProgressiveMapView,RoomEditor,InvitationEditor,DiceRollEditor}.jsx`, `client/hooks/useMudGame.js`
- Create: `plugins/void-plugin-mud/starter/walkthroughs/mud-demo.json`; seed copies it to `data/walkthroughs/scenarios/mud-demo.json` if absent
- Modify: `client/App.jsx` routes (`''`, `game/:id`, `game/:id/:turn`, `game/:id/:turn/:role`)

**Interfaces:**
- Consumes: Task 15/16 routes, `useWebSocket` events `mud:game:progress`, Task 8 `useWalkthroughBridge`.
- Fixes the source client/server mismatches: use `/invitation/response`, `/area/:areaId`, `PUT /invitation`.
- Bridge actions: `mud.selectGame({gameId})`, `mud.newGame({theme, hostPlayerId, playerPlayerId, seed})` → `{gameId}`, `mud.nextTurn()`, `mud.showTurn({n})`, `mud.regenerateNarration()`, `mud.showRender({n})`; state `{ gameId, turn, turnCount, status: 'idle'|'generating'|'error', outcome }`.
- `mud-demo.json`: target `/mud`, 1 frame; phases: new game (wait `status equals idle`, timeout 600000) → 3× nextTurn with waits → showRender for each.
- [ ] **Step 1:** E2E `mud-dashboard.feature` with the AI provider pointed at the existing LM Studio mock (`tests/e2e/mocks/lmstudio`), extended to return canned MUD responses: create game → next turn → turn 1 card PNG loads.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; lint; build; run `mud-demo` from the Walkthroughs page against the mock and watch it complete.
- [ ] **Step 5:** Commit `feat(mud): dashboard, walkthrough bridge and demo scenario`.

### Task 21: Docs, changelog, final verification

**Files:** `docs/PLUGINS.md` (capabilities, ctx, `App` export, nav items, `@void` alias), `docs/WALKTHROUGHS.md` (new), `docs/SECURITY.md` (owner key, render isolation), `plugins/void-plugin-mud/README.md`, `CHANGELOG.md`, `AGENTS.md` docs list (+WALKTHROUGHS.md); spec line 177/203 wording already neutral.

- [ ] **Step 1:** Run `npm run test:unit` → all PASS; `npm run leak-check` → exit 0; `npm run lint --prefix client` → 0 errors; `npm run build --prefix client` → success; `npm run test:native` → PASS.
- [ ] **Step 2:** `docker build .` succeeds; in container, `/api/mud/...` with key works and a turn PNG renders (`VOID_IN_CONTAINER=1`).
- [ ] **Step 3:** Commit `docs: plugin capabilities, walkthroughs, MUD plugin`.

---

## Follow-ups (not in this plan)

- Retrofit `requireOwner` onto existing unguarded routes (`/api/chat`, `/api/memories`, `/api/ai-providers`, `/api/ipfs`, `/api/browsers`, `/api/backup`, `/wallet`), and restrict `server-log` socket broadcasts to the owner room.
- `server/index.js` defaults `CONTENT_DIR` to a sibling-repo path (`../../void-server/content`); move under `data/`.
- Project 2 (X drafts/queue/posting) and Project 3 (linked-node play) designs.
