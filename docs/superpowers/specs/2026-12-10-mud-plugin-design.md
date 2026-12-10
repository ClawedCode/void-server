# MUD Game-Master Plugin — Design (Project 1 of 3)

Date: 2026-12-10
Status: Draft for approval

## Intent

Bring an AI-assisted **game-master MUD studio** into void-server. An owner builds worlds (themes, maps, templates, items, clues, encounters, locations, invitations), defines players/personas, and runs turn-based games where a **host persona narrates** and a **player persona acts**. Every turn renders to a 1080×1350 HTML card (+ PNG) that is ready to become a post. The game is "played" by publishing those posts as a thread.

This is the first of three projects:

1. **This doc** — plugin foundation + MUD studio, up to producing HTML/PNG turn cards.
2. Native X draft/approval/queue system and posting (separate design).
3. Linked-node play: federated void-server nodes hosting/playing games with each other over the relay (separate design).

### Why it matters / the bar

void-server is public software that untrusted people clone and run on their own machines. Anything imported must be **safe to run by anyone**: no references to the author's machine, other local apps, other repos, personal accounts, or wallets; no endpoints that let a remote caller read files, reach internal hosts, run commands, or spend AI credits. This import also sets the pattern for future imports of more features, so the plugin boundary must be clean and reviewable.

## Goals

- All MUD studio pages working in void-server: dashboard (generate/step/edit/regenerate games), map builder, templates + template builder, themes, items, clues, encounters, locations, invitations, players.
- Turn engine fully working: game factory, turn narrator, validator, deterministic action rules, dice, discovery tracking, procedural map generator, HTML/PNG turn renderer.
- AI via void-server's existing provider system (any configured provider: Ollama, LM Studio, OpenAI, Anthropic, Gemini, CLIs).
- A **core walkthrough + streaming framework** usable by any plugin or native page; the MUD dashboard is its first client.
- An expanded, explicit **plugin interface** (capabilities handed to plugins) and an **owner-only guard**.
- Ships with scrubbed starter content.

## Non-goals (this project)

- Posting to X, drafts, approval, queue — Project 2. (Turn cards are produced; nothing is posted.)
- Federated/linked-node play — Project 3. Design should not preclude it (see "Forward compatibility").
- A live, real-time, command-driven MUD. Not imported; may come later.
- Plugin sandboxing/process isolation. Plugins remain in-process (see Constraints).

## Anti-goals (failure even if it "works")

- Any hardcoded path, host, port, handle, persona, wallet address, or repo reference from the source system.
- Any endpoint that writes, renders, or calls an LLM without the owner guard.
- Any user/LLM text reaching rendered HTML unescaped.
- Shelling out (`exec`, `git`, `pm2`, CLI spawns) from MUD code.
- Plugin code reaching into `../../server/...` instead of using the injected interface.

## Constraints (existing system)

- Server: Express + socket.io, CommonJS, `server/index.js` loads plugins from `plugins/` (core, tracked in git via `.gitignore` allowlist) and `data/plugins/` (user). Plugin entry is `module.exports = (app, ctx) => {}`; today `ctx = { mountPath, services: { browserService, ffmpegService, express } }` (`server/index.js:481`).
- Client: React 19, react-router 7, Tailwind 4 with theme CSS variables, `react-hot-toast`, `lucide-react`. **No Redux** (source used Redux Toolkit — port to hooks/context). Plugin client code is discovered at **build time** by `client/vite-plugin-discover-plugins.js`; plugin pages render under `${mountPath}/*` via `PluginViewer`.
- Known bug: `Navigation.jsx:193` reads `plugin.navConfig.*` but server returns flat `navSection/navTitle/navIcon` → plugin nav titles/icons/sections are ignored.
- AI: `server/services/ai-provider.js` `generate(prompt, { modelType })`; providers map tiers `light|medium|deep` (some providers also accept `quick`/`default`).
- Rendering: Playwright is already a dependency (`browser-service.js`, `chrome-finder.js`).
- Auth reality: no user accounts. "Owner" = loopback request or `Authorization: Bearer ADMIN_TOKEN` (`requireLocalOrAdmin`, `server/index.js:101-112`, currently only on plugin management). Server binds `0.0.0.0`.
- Rules from AGENTS.md: no hardcoded colors, toast not alert, avoid try/catch, functional components, all user data under `./data/`, update CHANGELOG.md.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Native (server/services/mud, client/src/pages/mud) | Least plumbing, full access to core services; grows core, cannot be disabled, no reviewable boundary for future imports. |
| B | Plugin using today's plugin interface | Plugins get only express/browser/ffmpeg; MUD would reach into core via relative requires — native code pretending to be a plugin. Rejected. |
| **C** | **Plugin + expanded plugin interface (chosen)** | Each import declares and receives an explicit capability set → reviewable boundary; switchable; platform features (walkthrough, later drafts/queue/federation) stay native and shared. Costs a modest core change. Caveat: in-process, so the boundary aids review but does not contain a malicious plugin. |

Chosen by the owner: **C**. Rule of thumb for placement: *features other plugins/pages would use are core; game-specific logic is plugin.*

## Design

### 1. Core: expanded plugin interface

`ctx` passed to a plugin's server entry becomes:

```js
{
  mountPath,                 // e.g. /mud
  apiPath,                   // e.g. /api/mud   (plugins mount API here)
  dataDir,                   // absolute path: data/<plugin-name>/ (created on load)
  services: {
    express,
    browserService, ffmpegService,      // existing
    ai: { generate(prompt, { tier, system, json }) },   // wraps ai-provider; tier: light|medium|deep
    render: { htmlToPng(html, { width, height, delayMs }) }, // headless Playwright, see §4
    broadcast(event, payload),          // socket.io emit, event auto-prefixed `<plugin>:`
    walkthrough: { registerStepHandler(...) } // see §3 (server side optional)
  },
  guards: { requireOwner }  // express middleware
  log                       // prefixed logger per STYLE-GUIDE
}
```

- `manifest.json` gains `"capabilities": ["ai","render","broadcast","walkthrough"]`. The loader only injects declared capabilities; undeclared → `undefined`. Plugin list API exposes capabilities so the Plugins page can show them.
- Fix nav bug: Navigation reads flat `navSection/navTitle/navIcon` (or server nests as `navConfig` — pick one, update both ends). Support a plugin providing **multiple nav items in a section** (MUD needs Dashboard, Library ▸ …, Players, Walkthroughs).
- `dataDir` is resolved once by the loader; plugins never build paths from `__dirname`/cwd for user data.

### 2. Core: owner key + owner guard (decided: option B)

Owner = whoever holds the **owner key**. Works the same natively, in Docker, over LAN, and over Tailscale.

- **Key:** on first start, generate a 256-bit random key, store at `data/.owner-key` (mode 0600). Log once at startup with instructions ("Open void-server and paste this key to unlock"). Rotate via a Settings action (owner-only) or by deleting the file.
- **Unlock flow:** loopback browsers can fetch the key from `GET /api/owner/key` (loopback-only; never trusts `X-Forwarded-For` unless `TRUST_PROXY` is set) and are unlocked automatically. Any other browser sees an **Unlock** screen when an owner-only call returns 401; the pasted key is checked against `POST /api/owner/verify` (rate-limited, constant-time compare) and stored in `localStorage`.
- **Client:** a single `apiFetch` wrapper (core `client/src/utils/api.js`) adds `Authorization: Bearer <key>` to every request; plugins use it (exported to plugin client code). Socket.io handshake sends the key in `auth`.
- **Server:** `server/middleware/require-owner.js` exports `requireOwner` = valid owner key **or** `ADMIN_TOKEN` (existing, kept for scripts). Loopback alone is **not** sufficient (the dev proxy and Docker make loopback unreliable). Replaces `requireLocalOrAdmin` on plugin management too.
- **Sockets:** authenticated sockets join room `owner`. `ctx.services.broadcast` emits to the `owner` room only by default; plugins must opt in explicitly for public events (none in this project).
- **Scope in this project:** owner key + guard + unlock UI in core; the whole `/api/mud` router and walkthrough writes are owner-only. Existing unguarded core routes (`/api/chat`, `/api/memories`, etc.) are **not** retrofitted in this project — listed as follow-up — but the guard is built so retrofitting is one line per router.
- Rate limit LLM/render endpoints (reuse existing rate-limit middleware).
- **Dev mode (builder's-call made by designer):** Vite dev server binds `127.0.0.1` by default; `VITE_HOST=0.0.0.0` opts in to LAN.

### 3. Core: walkthroughs + streaming

Generic version of the source's walkthrough system, not tied to any game.

- **Storage:** `data/walkthroughs/scenarios/<id>.json`, `data/walkthroughs/sessions/<id>.json`. Ids validated `^[a-z0-9-]{1,64}$`.
- **Scenario schema:**
  ```json
  { "id", "name", "description", "target": { "route": "/mud", "frames": 1 },
    "phases": [ { "name", "description",
      "steps": [ { "frame": 1, "action": "<namespaced action>", "args": {}, "delay": 1000,
                   "wait": "<condition>", "timeout": 15000, "description" } ] } ] }
  ```
- **Bridge protocol (client):** core module `client/src/utils/walkthrough-bridge.js`. A page opts in via `useWalkthroughBridge({ actions: { 'mud.generate': fn, ... }, getState })`. Host (stream page) ↔ frames talk via `postMessage` with message types `walkthrough:command|response|state|event`. **Both sides check `event.origin === window.location.origin`** and post with the explicit origin, never `'*'`.
- **Pages (native, nav "Walkthroughs"):** list/editor of scenarios; session list; session admin (start/stop/reset/progress); **stream view** (`/walkthroughs/:sessionId/stream`): full-screen, N iframes of the target route (same origin), boot sequence overlay (text lines configurable per scenario, default generic), step caption/progress HUD, optional sound cues. Stream view is designed to be captured by OBS/screen recorders.
- **Who runs it (designer's call):** the **stream page sequences steps** client-side and posts commands into frames; the server only stores scenarios/sessions and records progress the stream page reports (`POST /api/walkthroughs/sessions/:id/progress`). A **session** = one run of a scenario (`created → booting → running → paused → completed|failed|stopped`), resumable from last completed step. No server-side step handlers in this project (drop `walkthrough.registerStepHandler` from `ctx`; the `walkthrough` capability is client-only for now).
- **Wait conditions (designer's call):** a step may `wait` on `{ "state": "<dot.path>", "equals"|"exists"|"in": ... }` evaluated against the frame's `getState()` (polled every 500 ms), or `{ "event": "<name>" }` emitted by the frame's bridge. Each wait has `timeout` (default 15 s; long actions like `mud.generate` set e.g. 600 s). Timeout fails the session with the step recorded.
- **Server:** CRUD + session control routes under `/api/walkthroughs` (owner-only for writes); playback state broadcast via socket.io `walkthrough:*` to the owner room.
- **Nav (designer's call):** "Walkthroughs" is a core nav item only; plugins don't add their own.
- Source scenarios are **not** imported (they drive a different game). Ship one example scenario that runs a MUD game end-to-end on the dashboard.

### 4. Core: HTML→PNG render service

- `server/services/render-service.js` using Playwright chromium (Chrome found via `chrome-finder`, else bundled chromium), **sandbox on** (no `--no-sandbox` unless running as root in Docker, where it's gated by env).
- Input is an HTML **string** loaded with `page.setContent`; **no `file://`**. Network requests from the page are blocked except `data:` URIs (route interception) — renderer cannot be used for SSRF.
- Images (avatars) are inlined as data URIs by the caller.
- Single shared browser, serialized page pool (concurrency 1–2), timeout per render.
- **Docker (designer's call):** the image sets `VOID_IN_CONTAINER=1`; only then is Chromium launched with `--no-sandbox` (the container is the isolation boundary). Native runs always keep the sandbox.

### 5. MUD plugin (`plugins/void-plugin-mud/`)

Tracked in-tree (add to `.gitignore` allowlist). Layout:

```
plugins/void-plugin-mud/
  manifest.json            # capabilities: ai, render, broadcast, walkthrough
  server/index.js          # mounts routers on ctx.apiPath with requireOwner
  server/routes/{games,library,players,renders}.js
  server/services/         # game-factory, turn-narrator, content-orchestrator, staged-game-repository,
                           # content-service (library), character-service, html-generator
  server/engine/           # action-processor, dice, discovery-tracker, validator, state-formatter,
                           # recommendation-builder, map-helpers, map-svg-renderer
  server/mapgen/           # procedural map generator (pure JS, ported as-is + path fixes)
  server/prompts/*.md      # mud stage prompts (persona-free)
  server/lib/safe-id.js    # id validation + path containment helper
  starter/                 # starter content copied into dataDir on first load if absent
  client/index.jsx         # routes, componentMap, nav
  client/pages/            # Dashboard, Library{Themes,Clues,Items,Encounters,Locations,Maps,Templates,
                           # TemplateBuilder,Invitations}, Players
  client/components/       # MessageDisplay, TurnEditor, StatsPanel, AreaInfoPanel, MapView(+css), ...
  client/hooks/            # useMudLibrary, useMudGame (replace Redux)
  tests/
```

**Client routes** (under `/mud`): `/` dashboard, `/game/:id[/:turn[/:role]]`, `/library/{themes,clues,items,encounters,locations,maps,templates,invitations}[/:id]`, `/library/maps/:id/:roomId`, `/library/templates/builder[/:id]`, `/players[/:id]`. Drop the placeholder "narration" page.

**Data** (`data/void-plugin-mud/`): `themes.json`, `templates.json`, `assets/{items,encounters,locations,clues}.json`, `invitations.json`, `maps/index.json` + `maps/<theme>/<id>.json`, `themes/css/*.css`, `themes/animations/*.js`, `players/<id>.json`, `avatars/<id>.<ext>`, `games/<gameId>/{metadata.json,map.json,turns/turn-N.json,messages/,prompts/,renders/turn-N.{html,png}}`. Same schemas as source, minus wallet/deposit/treasure fields.

**Personas / players:** A player record = `{ id, name, handle?, personaPrompt, characterDescription, stats, equipment, record, avatar }`. A game has `hostPlayerId` and `playerPlayerId`. Narrator/player LLM prompts take persona text from these records — no hardcoded persona names or prompt variables. (`handle` is an optional display string; X account binding is Project 2.)

**AI stages:** the 11 source `mud*` stages become plugin prompt files plus a small stage table mapping stage → tier (`mudNarrator`/`mudRefine`: deep; validators/summarizer/invitations/player: light or medium). Calls go through `ctx.services.ai.generate`. Two validator prompts in the source are near-empty stubs — write real ones or make validation deterministic-only (builder's call, see Open items).

**Renderer:** port `mud-html-generator` with:
- One `escapeHtml` applied to every interpolated string; custom narration markup (`[[x]]`, `{{{x}}}`, `**x**`) is applied *after* escaping.
- Avatars embedded as data URIs.
- Theme animation JS is starter/owner-authored content only (not LLM output); inlined into the card.
- PNG via `ctx.services.render.htmlToPng`.
- Fix turn-0 / turn numbering and `.md`/`.txt` message mismatch.

**Walkthrough bridge:** Dashboard registers actions (`mud.selectGame`, `mud.generate`, `mud.nextTurn`, `mud.showTurn`, `mud.regenerateNarration`, `mud.showRender`) and state (`currentGame`, `turn`, `status`).

### 6. Dropped from the source

Legacy X-mention live game (`mud-service`), queue/draft/publish code paths (return in Project 2), persona-specific world/story bridges, live-MUD probe, wallet helper + Solana deposit/treasure UI and rendering, live-MUD iframe walkthrough + its scenarios, existing staged games, characters, avatars, unused components (`TimelineControls`, `mud-walkthrough/*`), dead `map-generator.js`, `MapView.jsx.bak2`, hardcoded ports/hosts/Chrome paths.

### 7. Security fixes (required)

- **Path traversal:** every id from params/body passes `safeId()` (`^[A-Za-z0-9_-]{1,80}$`) and every resolved path is checked to stay inside `dataDir` (`path.resolve` + prefix check). Theme names used in paths are validated the same way.
- **SSRF (avatars):** remove fetch-from-URL. Avatars are **uploaded** (multipart, ≤2 MB, `image/png|jpeg|webp` by magic bytes), stored under `avatars/`, served by id.
- **Shell injection:** no `child_process` in the plugin (git/Pages export removed).
- **XSS:** escaping as above; error responses are JSON, never reflected HTML. Render routes return HTML with `Content-Security-Policy: default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'` and are owner-only.
- **Cost abuse:** owner guard + rate limit on all LLM endpoints.
- **Fix source bugs:** `CONTENT_PATHS` scoping ReferenceErrors, client/server route mismatches (`invitation-response` vs `invitation/response`, `room` vs `area`, missing `POST /invitation`).

### 8. Starter content

Copy from source: 5 themes (terminal, lovecraftian, void, backrooms, glitch), theme CSS (`shared`, `terminal`, `lovecraftian`) and animations (`shared`, `terminal`), templates, items/clues/encounters/locations, invitations. **Designer's call:** themes without their own CSS fall back to `shared.css` (renderer must not error on a missing theme file); only the two real library map templates ship — other source maps were tied to dropped games, and new maps come from the procedural generator. **Scrub pass:** remove handles, personas, account names, wallet/token references, URLs, and any personal text; reset usage counters. Copied into `dataDir` on first load only if files are absent (never overwrite user data). Two example players ("Narrator", "Adventurer") with generic persona prompts.

### 9. Forward compatibility (Projects 2 & 3)

- Each turn already has `publishing` slots in the source schema; keep a neutral `publication` field (null) on invitation/turn records so Project 2 can attach draft/post ids without migration.
- Host/player are player-record ids; Project 3 can let `playerPlayerId` reference a remote node's player, with turns exchanged over relay messages registered via an extended plugin capability (`federation`), added then.
- Turn cards are self-contained HTML (inline CSS, data-URI images) so they can be published anywhere.

### 10. Testing

- Port existing unit tests (game factory, orchestrator, narrator, staged repository) to the plugin with AI mocked.
- New tests: `safeId`/path containment, renderer escaping (XSS payloads in narration/action/names), render service blocks network, owner guard (loopback vs remote vs token), plugin loader capability injection, walkthrough bridge origin checks.
- E2E (existing Playwright/cucumber setup): MUD pages load; create player → generate game with mocked AI → render card; walkthrough stream runs example scenario.
- **Leak check:** a script (run in pre-commit) that scans tracked files for generic forbidden patterns (absolute user paths, local debug ports, wallet-address-like strings) plus literals listed in an **untracked** `.leakcheck.local` file (handles, persona names, private repo names) — so the forbidden list itself never gets committed.

### Docs

`docs/PLUGINS.md` (capabilities, ctx), new `docs/WALKTHROUGHS.md`, `plugins/void-plugin-mud/README.md`, CHANGELOG entry.

## Left to the builder

- Exact stage→tier mapping and whether to write real validator prompts or rely on deterministic validation.
- Socket event names beyond the prefixes given.
- Component-level restructuring while porting (splitting the 2000-line dashboard is encouraged).
- Rate limit numbers.
- Retrofitting the owner guard onto existing unguarded core routes is a **follow-up**, not this project.
- Whether walkthrough scenario editing is a form UI or JSON editor first (JSON editor acceptable for v1).
