# Changelog

## [Unreleased]

### Added

- **Crash-safe JSON writes** - `server/lib/atomic-json.js` writes a temp file, fsyncs it and renames it over the target, with a per-file write queue and serialized read-modify-write (`updateJson`). Chat, memories, prompts, wallet, federation identity and peers, DHT, IPFS, audio library, backup, browser, Neo4j, relay and plugin config now use it instead of plain `writeFile`, so a crash mid-write can no longer leave truncated JSON; plugins get `readJson`, `writeJsonAtomic` and `updateJson` on `ctx.lib`

### Security

- **wallets.json is owner-only** - The file holding wallet seeds is now written with mode 0600 (applied on the next save)
- **Every API route is owner-only by default** - `server/middleware/owner-gate.js`, mounted before all routes, requires the owner (key or password session) for every `/api/*` and `/wallet/api/*` request, reads and writes, core and plugin, so new routes are protected unless listed as public. Previously chat, memories, prompts, AI, audio, IPFS, browsers, version/update and the whole wallet API (seed export, send, sign) answered anyone who could reach the port. Public API routes: owner sign-in (`/api/owner/key|verify|login|status`), the federation API (own auth) and `GET /api/version`; path case variants cannot bypass the gate. All `broadcast` events now go to owner sockets only. The client installs a fetch interceptor (`client/src/utils/fetch-auth.js`) that attaches the stored owner credential to same-origin API requests (plain `fetch()` included) and raises the sign-in dialog on 401; chat export downloads through `fetch` instead of `window.open`. Federation admin actions now need a local caller, the owner or `FEDERATION_ADMIN_TOKEN` even with `FEDERATION_AUTH_MODE=off`, and the owner counts as a federation admin
- **Owner password sign-in for other devices** - An optional owner password (Settings → Owner access) lets phones and other machines on the network sign in as the owner without copying `data/.owner-key`. `POST /api/owner/login` (rate limited) checks the password (scrypt, stored as hash + salt in `data/.owner-password.json`, mode 0600) and issues a per-device session token that `requireOwner` and the owner socket room accept like the key; only SHA-256 hashes of tokens are stored (`data/.owner-sessions.json`), sessions last 30 days. `PUT`/`DELETE /api/owner/password` set, change (current password required) or remove it; changing signs out every other device and removing signs out all. `GET`/`DELETE /api/owner/sessions[/:id]` list and revoke device sessions and `POST /api/owner/logout` ends the caller's; revoked sessions' sockets leave the owner room. A password session cannot rotate the owner key (`POST /api/owner/rotate` now needs the key or `ADMIN_TOKEN`). `GET /api/owner/status` adds `passwordSet`; the unlock dialog offers password sign-in when one is set
- **PM2 log routes: command injection fixed and owner key required** - `GET /api/pm2/logs` put the `process` query value into a shell command, so any client that could reach the port (including a web page the owner visited, via a plain GET) could run commands. The PM2 routes moved to `server/routes/pm2.js`: pm2 now runs as `node <pm2 bin>` with an argument array and no shell, process names must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` (no leading `-`), `lines` is clamped to 1-1000, and both `/api/pm2/processes` and `/api/pm2/logs` require the owner key (the process list exposed every PM2 app on the machine). The Logs page reads the stream through a new `openEventStream` helper (`client/src/utils/sse.js`) that sends the owner key, since `EventSource` cannot, and stops retrying after a 401
- **One shell-free way to run pm2 and other tools** - New `server/services/pm2-service.js` (`runPm2`, `spawnPm2`, `restartApps`) runs pm2 as `node <pm2 bin>` with argument arrays and `shell: false`, validates app names, and falls back to a `pm2` on `PATH` when the local package is absent (production Docker image, which previously failed to load the PM2 routes). `POST /api/server/restart` uses it instead of `npx pm2` with `shell: true` (still detached so the restart outlives the server), `server/routes/pm2.js` is built on it, and the Linux ffmpeg download extracts with `execFileSync('tar', [...])` instead of an interpolated shell string. A unit test (`tests/unit/no-shell-exec.test.js`) fails on `shell: true` or `exec`/`execSync`/`execAsync` with a template literal or string concatenation in server and plugin server code
- **Backup routes require the owner key; no shell for compression** - Every `POST /api/backup/*` route (`toggle`, `config`, `run`, `restore`, `restore/upload`) now requires the owner key, and the Memories page sends it. Old backups are compressed with Node's zlib (`file.json` → `file.json.gz`, source mtime kept, original removed) instead of a `gzip` shell command built from the configured backup path. `POST /api/backup/config` accepts only known keys (`backupPath`, `schedule`, `time`, `retention.keepDays/archiveDays`, `compression.enabled/afterDays`), requires `backupPath` to be an absolute path without NUL bytes, validates schedule, time and day counts, and answers 400 on invalid input; `enabled` changes only through `toggle`
- **Server logs go to the owner only** - Console lines (and the replay buffer sent on connect) are emitted as `server-log` to owner-authenticated sockets only, instead of every connected socket
- **Federation auth helpers** - `federation-auth.js` uses the shared byte-length-safe `safeEqual` (a multi-byte token no longer throws) and the shared loopback check, which now covers all of `127.0.0.0/8`

### Fixes

- **Walkthroughs page crash** - The scenario list omitted `target` and `phases`, so the Walkthroughs page threw while rendering a scenario row; `listScenarios` now includes both
- **One PM2 daemon** - The npm scripts (`npm start`, `stop`, `restart`, `logs`, `status`, `kill`) no longer set `PM2_HOME=./.pm2`; like the setup/update/run scripts, the docs and the server's own pm2 calls, they use PM2's default home (`~/.pm2`, or `$PM2_HOME` when set), so the two could not start duplicate daemons. If you previously started the app with `npm start`, stop that daemon once with `PM2_HOME=./.pm2 npx pm2 kill`
- **Graceful shutdown completes** - PM2 `kill_timeout` for `void-server` is now 12s (was 5s, below the 10s shutdown budget, so PM2 could SIGKILL mid-shutdown). Shutdown also closes the Neo4j driver and stops the backup schedule, federation bootstrap timer and relay connection, peer health checks and DHT refresh (new `stop()`/`closeNeo4j()` hooks that never create a service just to stop it)
- **Reload after update** - The post-update poll used `/api/health`, which does not exist, so the page never reloaded. It now polls `/health`, treats network errors while the server restarts as "not yet", and reloads once the server has been seen down or reports a new version

### CI and tooling

- **Unit tests in CI** - PR Checks runs `npm ci` and `npm run test:unit` on Node 20 (the Dockerfile base image); on Node below 22 `scripts/test-unit.js` runs each test file in its own process, avoiding an intermittent "Unable to deserialize cloned data" failure of the older `--test` runner
- **Boot smoke test** - `npm run smoke` (`scripts/smoke-boot.js`) boots the server in lite mode with a temp data dir, a minimal environment and a random port, then checks `GET /health`, that the process stays up, and a clean exit on SIGTERM; runs in CI after the unit tests
- **Configurable data directory** - `VOID_DATA_DIR` relocates `data/` (default unchanged); every server module now resolves it through `server/utils/data-dir.js`, including the few that used the working directory
- **Server lint** - Root `eslint.config.js` with correctness rules only for `server/` and `scripts/` (`npm run lint:server`, reusing the client's ESLint); runs in CI
- **Actions pinned to commit SHAs** - Every GitHub Action in `.github/workflows/` is pinned to a full commit SHA with a `# vX.Y.Z` comment; `tests/unit/actions-pinned.test.js` fails on any tag or branch reference (local `./` actions and `docker://` images excepted)
- **Leak check covers commits and pushes** - `.leakcheck.local` literals now apply to every scanned directory and the root docs; new `--commit-msg`, `--range` (commit messages, author/committer identities and added diff lines), `--identity` and `--remote-url` modes; optional `identity:` and `remote:` directives make commits and pushes fail on the wrong git identity or remote. New `commit-msg` and `pre-push` hooks (the version-tag e2e run is kept), the pre-commit hook also checks the identity, all checks fail closed, and `install-hooks.sh` installs every hook (worktree-aware). Setup is documented in `docs/SECURITY.md`

### Features

#### Core: owner key, plugin interface, walkthroughs, rendering

- **Owner key** - A per-install 256-bit key in `data/.owner-key` (mode 0600) marks the owner. `requireOwner` accepts it as a bearer token (`ADMIN_TOKEN` also works for scripts); `GET /api/owner/key` auto-unlocks browsers on the server machine only (loopback peer, loopback `Host`, no non-loopback forwarded client; `TRUST_PROXY=true` is refused); `POST /api/owner/verify` (rate limited), `POST /api/owner/rotate` and `GET /api/owner/status`. Socket.IO clients authenticate with the key and owner-only events go to an owner room. Remote use is described in `docs/REMOTE-ACCESS.md`
- **Client owner unlock** - `apiFetch`/`apiJson` helpers attach the owner key, an unlock dialog appears on 401 (only an explicit invalid-key answer clears the stored key; server errors keep it), and the socket authenticates with the key; Vite dev server binds to 127.0.0.1 unless `VITE_HOST` is set
- **Capability-based plugin loader** - Plugins declare `capabilities` (`ai`, `render`, `broadcast`, `walkthrough`) and optional `nav.items` in `manifest.json` and receive a scoped `ctx` (`dataDir` under `data/<plugin>`, `apiPath`, `guards.requireOwner`, safe-path/HTTP-error/rate-limit helpers, prefixed logger); async plugin init is awaited before the server listens; capabilities show as badges in the Plugin Manager; sibling-directory plugin fallback removed. An optional manifest `bodyLimit` (up to `16mb`) raises the JSON body cap under the plugin's API path while core routes keep 100 kB; plugin names must start with `void-plugin-`, and a malformed `manifest.json` skips only that plugin. Documented in `docs/PLUGINS.md`
- **Plugin nav and nested plugin apps** - Sidebar honors each plugin's `nav` title/icon and renders a section with one child per manifest `nav.items` entry; plugin client entries may export `App: () => import('./App')` to own nested routes under their mount path; plugin client code can import core modules through the `@void` alias
- **Render service** - Sandboxed HTML-to-PNG renderer (shared Playwright chromium, inline JS allowed, all non-data requests, WebSockets, popups and raw TCP blocked, max 2 concurrent pages) for plugins; `--no-sandbox` only when `VOID_IN_CONTAINER=1` (set in Dockerfile)
- **Walkthroughs** - `/api/walkthroughs` scenarios (user-editable in `data/walkthroughs/scenarios`, read-only from plugins' `walkthroughs/` dirs, duplicable) and sessions with a validated state machine (`boot/start/pause/stop/reset/progress`); writes require the owner key and session changes broadcast `walkthrough:session` to the owner. `useWalkthroughBridge` lets any page opt into same-origin postMessage control (`?walkthrough=1` in an iframe: commands, state queries, events) and a step runner executes scenario phases with delays, state/event waits, timeouts and pause/resume/stop. `/walkthroughs` lists scenarios (JSON editor, plugin scenarios read-only and duplicable) and sessions, `/walkthroughs/:id/admin` has live controls, and a full-screen `/walkthroughs/:id/stream` view (boot overlay, same-origin iframe grid, HUD, progress reporting) suits OBS capture; `X-Frame-Options` is now `SAMEORIGIN` so the app can frame itself. See `docs/WALKTHROUGHS.md`
- **Lint covers the MUD plugin client** - `npm run lint` in `client/` (and the pre-commit hook) now also lints `plugins/void-plugin-mud/client` with the core React and react-hooks rules

#### UI: Neon Void theme redesign

- **Neon Void default theme** - A richer cyberpunk-terminal palette replaces the single-green look: ultraviolet-black backdrop with pink/violet/cyan color washes and a faint terminal grid, phosphor-green primary plus hot-pink accent, violet highlight and amber signal colors, CRT scanlines and vignette, and a modern monospace stack (JetBrains Mono / Fira Code / SF Mono, falling back to Menlo/Consolas). The clawed cat background keeps its place, size and green tint. A stored `clawed` theme (the old default) moves to Neon Void once; picking Clawed Classic again sticks
- **New themes** - Chrome Sunset (synthwave orange/magenta/violet) and Acid Rain (acid lime/teal); the originals remain as Clawed Classic, Phosphor and Monochrome. The theme picker shows four accent swatches, a description and each theme's backdrop
- **Theme-backed Tailwind utilities** - A `@theme reference inline` block makes `bg-surface`, `border-border`, `text-text-primary/secondary/tertiary`, `bg-primary/10`, `text-accent`, `text-highlight`, semantic `text-success/warning/error/info`, `font-mono` and the Federation page's `void-*` names real utilities; about 550 of these classes were never generated before, so those elements ignored the theme. The hand-written `.text-primary/.text-secondary/...` classes were removed so `hover:` variants on the same element work
- **Themed components** - Cards get accent-washed tops and HUD corner ticks; buttons, badges, banners, inputs, focus rings, selection, scrollbar and toasts use theme tokens (semantic colors via `color-mix`); the sidebar gets per-item accent icons, a gradient active state and edge, and a gradient `@void:~` brand; the Dashboard VOID logo uses the theme gradient. Hardcoded Tailwind palette colors in core pages and the MUD/dice/git styles were mapped to theme tokens (red→error, green→success, yellow/amber→warning, blue/cyan→info, purple→highlight, orange→signal)

#### MUD plugin (`void-plugin-mud`, mounted at `/mud`)

- **Game-master studio** - New core plugin with an owner-only `/api/mud` router, a MUD sidebar section with 10 items and a read-only `mud-demo` walkthrough (new terminal game, three turns, every card). It seeds scrubbed starter content (5 themes, theme CSS/animations, templates, library assets, invitations, 2 library maps, Narrator/Adventurer players) into `data/void-plugin-mud/` once (a `.starter-seeded.json` marker keeps deleted starter files deleted; existing files are never overwritten)
- **Engine and map generator** - Pure game engine (actions, dice with optional seed, discovery, state formatting, recommendations, SVG map renderer with escaped labels) and procedural map generator
- **Library** - Owner-only `/api/mud/library` CRUD for items, clues, encounters, locations, themes, templates, invitations and saved maps, procedural map generation (room count, floors, loops and chances clamped to the generator form's ranges; encounter xp clamped to 0-10000) and rate-limited LLM content generation (502 on malformed replies without writing); atomic JSON store with per-file locks. List/search/sort/create/edit/delete pages for each kind (`/mud/library/<kind>/:id?`), AI generate controls and theme affinity enrichment; AI-unavailable errors surface as toasts
- **Map and template builders** - `MapView` draws levels as theme-coloured React SVG (multi-floor and all-floors views, pan/zoom, legend, stats, player marker; `--mud-*` CSS variables default to the core theme colours) with a layout editor (drag with snapping and alignment guides, corridor and secret-passage tool, align & simplify, delete). `/mud/library/maps/:id?/:roomId?` lists and generates maps (theme, seed, layout template, grid size, areas, loops, secrets, floors) with a preview before saving and fullscreen editing of layout, metadata and per-area content; `/mud/library/templates/:id?` previews and edits parametric and visual templates and `/mud/library/templates/builder/:id?` draws visual templates
- **Players** - Owner-only `/api/mud/players` CRUD for host/player personas (record, level 1-99 and xp 0-1,000,000 clamped, stats, equipment) and a `/mud/players/:id?` page; avatars are uploaded files only (base64, PNG/JPEG/WebP up to 2 MB, checked in the browser, then by the server against the declared type by magic bytes), served with the stored content type plus `nosniff` and fetched with the owner key into object URLs; if the avatar upload fails after the fields saved, the form stays open with the error
- **AI stages, narrator and validator** - Persona-free MUD prompt files with a stage table (tier and JSON flag per stage) and `runStage`, which renders Mustache-style `{{vars}}`/sections (substituted values are never re-parsed) and calls the provider through `ctx.services.ai` with everything in the prompt body; provider failures surface as 503, empty or non-object replies as 502. The turn narrator builds invitation, opening, player-action, rewrite and narration prompts with persona text taken only from host/player records' `personaPrompt`. The validator runs deterministic checks (exits, moves through missing exits, victory/XP, rest/death rules, meta-commentary) and calls the LLM validator stages only when their prompt is a real prompt
- **Games** - Owner-only `/api/mud/games` creates games for a host and player record (theme, library map copy or a procedural map stored as a game-instance library map, invitation from the library, theme or narrator) and steps them: turn 1 is the invitation response plus opening narration, later turns are a player action plus DM narration, numbered from 1 with `.md` messages in `data/void-plugin-mud/games/<id>/`. AI replies are checked before anything is written (empty output gives 502, game unchanged), every game operation holds an exclusive per-game lock (second caller gets 409 `Game is busy`), endings (death, exit, boss) set the outcome, record the player's result once and, on victory, store an adventure summary. Interactive routes edit, regenerate and rewind turns, invitation response and opening narration; background `resume`/`autoGenerate` report `mud:game:progress` events carrying only `{ gameId, stage, turn }`
- **Turn cards** - Every saved turn renders to a self-contained 1080x1350 card (`games/<id>/renders/turn-<n>.html`, plus a PNG through the render service): narration, character sheet with the player's avatar as a data URI, encounter, dice rolls, progressive map and next actions; the last turn of an ended game uses a summary layout. All user, library and model text is HTML-escaped before narration markup is applied; theme CSS and the optional theme animation are inlined. Owner-only `GET /games/:id/renders/turn-<n>.html` (strict CSP: inline style/script and data: images only) and `.png`, and rate-limited `POST /games/:id/renders/turn-<n>` and `/renders/generate-all`; when chromium can't run the HTML is still saved and the PNG answers 503 `Renderer unavailable: ...`. Rewinding a game removes the removed turns' cards
- **Dashboard** - `/mud` lists games and creates new ones (theme, host and player records, library or procedural map with template and seed), generating the opening right away; `/mud/game/:id/:turn?/:role?` shows the game as a conversation with edit/regenerate/rewind controls for the invitation, response, opening and every turn, Next Turn and Auto-play, the selected turn's card (PNG fetched with the owner key; on a renderer 503 the error is shown and the HTML can be previewed in an `allow-scripts`-only sandboxed frame), hero stats, game-master area details, the map discovered so far (expandable, with area editing) and a dice-roll editor. Status follows `mud:game:progress` events, and an auto-play run that ends while another game is shown (or whose end event is missed) is noticed through the game's `busy` flag (`GET /api/mud/games/:id`)
- **Walkthrough bridge actions** - `mud.selectGame/newGame/nextTurn/showTurn/regenerateNarration/showRender` with state `{ gameId, turn, turnCount, status, outcome, card }`. The E2E OpenAI-compatible mock answers MUD prompts with canned replies

### Documentation

- `docs/PLUGINS.md` (capabilities, `ctx`, nested apps, `@void` alias, nav items), new `docs/WALKTHROUGHS.md`, owner key, render isolation and known unguarded routes in `docs/SECURITY.md`, and a usage guide in the MUD plugin README
- `npm run leak-check` (also run by the pre-commit hook) flags absolute user paths, local debug ports, wallet-address-like strings and literals from the untracked `.leakcheck.local`

## [0.18.0]

### Features

- **One-click Neo4j start** - The "Neo4j is not running" banner on the Memories page now has **Start Neo4j** and **Retry Connection** buttons. The server starts Neo4j via `docker compose up -d neo4j` (or an existing container, launching Docker Desktop on macOS if needed), falling back to Homebrew `neo4j start`, then reconnects in-process with no void-server restart. If the container crashes, the reason from its logs is shown with a suggested fix (`POST /api/memories/neo4j/start`, owner key required)
- **AI providers overhaul: harnesses, backends, presets, assignments** - A preset is a Harness (Claude Code, Antigravity `agy`, Codex, or built-in direct) plus a Backend (Splash, Ollama, Anthropic/OpenAI/Gemini API, OpenAI-compatible server, or a CLI subscription) plus models and settings; assignments choose the preset for `chat` and `embeddings`. See `docs/AI-PROVIDERS.md`
- **Text-only harnesses** - Harnesses only generate text: never coding agents, never run with permission-skipping flags. Presets have no user-editable argv, a safety guard refuses `--dangerously…`/`--allow-dangerously…`/`--yolo`/`bypass-approvals` arguments on save and again before spawn, and harness processes get an allowlisted environment. Claude Code runs isolated (`--bare`, plus `CLAUDE_CODE_MAX_RETRIES=0` on local backends), Antigravity runs `--mode plan` with `--print=<prompt>` (plan mode may write plan artifacts under `~/.gemini`), and Codex runs `exec --sandbox read-only --skip-git-repo-check --ephemeral --ignore-user-config --ignore-rules --color never -` with the prompt on stdin (the user's `config.toml`, so its MCP servers and profiles, is never loaded). MCP servers configured for agy stay reachable in plan mode; don't configure MCP on that account
- **Antigravity (`agy`) support** - Antigravity subscription backend and harness; the legacy `gemini-cli` provider migrates to it
- **Managed Splash runtime** - Pinned Splash 1.7.8 downloaded on an explicit click into `data/cache/runtimes/splash/` (SHA-256 verified while streaming, disk preflight, traversal-checked extraction), model prepared with progress, and supervised as the PM2 app `void-splash` bound to 127.0.0.1, offline; `GET /api/ai/runtimes` (also lists Splash's context windows) and loopback-only `POST /api/ai/runtimes/splash/:action` (install|start|stop|uninstall; uninstall removes the runtime and its models). A port held by anything other than our PM2 process reports `external` and is never touched. Optional "start with void-server" is off by default. Requires macOS 26.4+ and an M3 or newer chip
- **Inkling 2 Mini and Qwen4-35B-A3B** - Allowlisted Splash models (Apache-2.0; Qwen4's draft model card states no license), about 17 GB and 36 GB
- **`/api/ai` routes** - Catalog, presets (readiness included), assignments, system capabilities with recommended setup steps, and `recommendation/apply`
- **Software inventory and install jobs** - `GET /api/ai/software` reports installed/latest versions of Claude Code, Antigravity, Codex and Ollama; `POST /api/ai/software/:id/:action` (loopback-only, install|update) streams progress over SSE through a single-flight job runner that is cancelled when the client disconnects (it watches the response, so a consumed JSON body no longer aborts every job)
- **Ollama runtime status and pulls** - `GET /api/ai/runtimes` reports Ollama (running/stopped, version, models, credential-free endpoint, platform start hint; cached 5 s). `POST /api/ai/runtimes/ollama/pull` (validated model tag, SSE) pulls on an explicit click. One `ollamaEndpoint()` (OLLAMA_URL, then saved endpoint, then `http://127.0.0.1:11434`) feeds presets, embeddings and status. void-server never installs or starts Ollama on its own
- **Sign-in terminal** - Loopback-only socket.io PTY (`terminal:open/input/resize/close`), only from the Software tab, that runs exactly `claude auth login`, `agy login` or `codex login` (never a shell) after checking the CLI supports the subcommand; no output logging, 4 KB input cap, resize clamping, ends when login exits, after 10 minutes idle or a hard 15-minute cap, unavailable in Docker. Uses the optional `node-pty` dependency; a postinstall script fixes the prebuilt helper's execute bit
- **Settings ▸ AI** - The Providers tab is replaced by an AI tab (`/settings/providers` redirects to `/settings/ai`) with a guided Setup view (recommended chain, step checklist, one-click apply), chat/embeddings assignments, a preset editor (Harness → Backend → Models → Settings, incompatible backends greyed with the reason), managed Splash and Ollama cards with streamed logs, software inventory with install/update, and an in-app xterm sign-in terminal
- **Chat, Dashboard and Templates follow presets** - A not-ready or unassigned chat preset returns 409 with `code` (`PRESET_NOT_READY` / `NO_PRESET_ASSIGNED`), `error` and `fix` (`/api/chat` and `/api/prompts/execute`) with no silent fallback, and the Chat page turns it into a one-click fix banner (start Splash, install, sign in, open settings); the Dashboard shows a Local AI indicator (Splash and Ollama); templates pin a preset or use the chat assignment; a chat override naming a preset that no longer exists falls back to the assignment with a log warning; `openai-compatible` presets, and Ollama/Splash presets with their own endpoint, are probed (`GET <endpoint>/models`, 2 s, cached 5 s) before use; an external Splash that answers ready counts as ready; an auth failure offers sign-in only for subscription backends and "Check the API key" otherwise
- **Model listing** - `GET /api/ai/presets/:id/models` returns `[{ model, label? }]` for every provider (Anthropic lists the catalog ids), so "Fetch models" fills the model pickers
- **Corrupt config is reported, not overwritten** - If `data/ai-providers.json` is not valid JSON, the server logs one line and keeps running; `/api/ai` answers 500 `CONFIG_CORRUPT` ("ai-providers.json is not valid JSON; fix or remove it") and nothing writes over the file. AI route handlers answer JSON 500s instead of hanging on an unexpected error
- **Preset validation** - `timeout` is clamped to 1 s - 30 min (a non-number is a 400); `apiKey` must be a string or null
- **Plugin AI follows the chat assignment** - `ctx.services.ai.generate` uses the chat preset (the plugin picks the tier per call); a missing or not-ready preset is a 503 for the plugin, never another preset
- **`server/middleware/access.js`** - `requireLocalOrAdmin`, `requireLoopback`, `isLoopbackSocket`
- **Docs** - New `docs/AI-PROVIDERS.md`; CHAT, MEMORIES, README and TESTING updated for Splash/Ollama and `npm run test:unit`

### Breaking

- **LM Studio integration removed** - `lmstudio-cli`, `/api/ollama/lm-studio/*`, `/api/memories/lmstudio/models` and the LM Studio embedding provider are gone; existing LM Studio settings migrate to an "LM Studio (custom endpoint)" OpenAI-compatible preset with the same enabled state
- **`/api/ai-providers` replaced by `/api/ai`** - `data/ai-providers.json` migrates to v2 on first load (a v1 backup is kept). `claude` and `codex-cli` keep their enabled state, `gemini-cli` becomes a disabled Antigravity preset, a non-default Ollama endpoint moves to the Ollama runtime setting, and a migrated preset that can't be used as saved (e.g. enabled without a key) starts disabled
- **Embeddings are Ollama-only** - Endpoint and model come from the `embeddings` assignment, falling back to `OLLAMA_URL` / `OLLAMA_EMBEDDING_MODEL`; `/api/memories/embedding/provider` accepts only `ollama` (anything else is a 400) and `EMBEDDING_PROVIDER` is no longer read
- **Compose Ollama is opt-in** - The `ollama` service now sits behind the `ollama` profile (`docker compose --profile ollama up -d`); macOS users should run native Ollama for Metal GPU
- **E2E suite** - The `@requires-lmstudio` tag became `@requires-mock-llm`, the config key `lmstudio` became `mockLlm`, tests use an OpenAI-compatible mock preset (`e2e-mock`), and the crash-safe restore file lives in `tests/e2e/.state/`; the dead LM Studio mock from `scripts/test-env.sh` is removed

### Security

- **Access control for AI routes** - Mutating `/api/ai/*` routes require a local request or the admin token; software installs and updates, runtime actions, Ollama pulls (`/api/ollama/pull`, `DELETE /api/ollama/models/:name`) and `/api/ai/recommendation/apply` are loopback-only with no token bypass
- **Proxy-safe local check** - A request that arrives through a proxy with a non-loopback `X-Forwarded-For` counts as non-local (the Vite dev proxy forwards it); `trust proxy` stays unset
- **Cross-site and DNS-rebinding protection** - A local request (HTTP guards and the sign-in terminal socket) also needs a loopback `Host` header (`localhost`, `127.0.0.1`, `[::1]`) and, when an `Origin` header is sent, a loopback Origin (`Origin: null` is refused). A page on another website can no longer drive installs, pulls, preset edits or the sign-in terminal through your browser
- **Docker image** - Software, runtime control and terminal features are unavailable and only `direct` presets can be created; `GET /api/ai/runtimes` still reports Ollama. Preset and assignment edits accept the Docker bridge (a private-range peer with a loopback Host); a LAN client forging `Host` could therefore edit presets on a Docker install, so set `ADMIN_TOKEN` there

### Fixes

- **Neo4j crash loop on small Docker VMs** - Default Neo4j memory lowered to 512m heap / 256m page cache (was 1G / 512m, which exceeds a ~1 GiB Docker VM) and moved to the non-deprecated `server.memory.*` settings; override with `NEO4J_HEAP_INITIAL_SIZE`, `NEO4J_HEAP_MAX_SIZE`, `NEO4J_PAGECACHE_SIZE` in `.env`
- **Stale Neo4j status** - Memory status now re-verifies a cached connection, so Neo4j going down after startup shows as disconnected instead of "Connected"
- **Wrong container name in Neo4j help text** - Help now says `docker compose up -d neo4j` (the compose container is `void-neo4j`, not `neo4j-void`)

## [0.17.3] - 2026-02-20

### Features

- **Federation trust level selector** - Click a peer's trust badge to change it (unknown/seen/verified/trusted) via dropdown; protected and blocked peers show static badges
- **Custom server names** - Set a human-friendly display name for your server in the identity card; name persists to identity.json, propagates via manifest to relay peers, and displays in peers table and trust graph
- **`seen` trust level styling** - Yellow badge and graph node color for the `seen` trust level

## [0.17.2] - 2026-02-20

### Fixes

- **Fix plugin route crash on fresh install** - Use `loadedPlugins` (runtime state with mountPath) instead of `installed` (catalog without mountPath) for dynamic route generation and navigation

## [0.17.1] - 2026-02-20

Patch release.

### Fixes

- **Windows deployment fix** - Fix ERR_CONNECTION_REFUSED on Windows caused by IPv4/IPv6 localhost resolution mismatch; bind Express to `0.0.0.0`, use `127.0.0.1` in all proxy targets, and add dynamic CORS origins for dev port
- **Resilient plugin loading** - Catch plugin require/init errors so one bad plugin doesn't crash the entire server

## [0.17.0]

### Security Fixes (Code Audit)

- **Command injection fix** - Replace `exec()` with `execFile()` in backup service disk usage calculation
- **Path traversal protection** - Sanitize filenames in backup restore, IPFS file upload, and IPFS directory pin routes
- **CORS restriction** - Replace wildcard `origin: "*"` with configurable allowlist (`ALLOWED_ORIGINS` env var)
- **Security headers** - Add X-Content-Type-Options, X-Frame-Options, Referrer-Policy, Permissions-Policy
- **Admin endpoint protection** - Add `requireLocalOrAdmin` middleware to plugin install/remove/update/config and server restart
- **Federation auth bypass fix** - Reject peers with no public key when auth mode is active (previously skipped verification)
- **Cryptographic stream IDs** - Replace `Math.random()` with `crypto.randomBytes()` for PM2 log stream identifiers
- **Input validation hardening** - Add bounds checking on all numeric query parameters (limit, minHealth, threshold, port)
- **Environment variable bounds** - Clamp federation rate limit and body size env vars to safe ranges
- **XSS fix** - Remove `innerHTML` usage in WalletPage token image fallback

### Bug Fixes (Code Audit)

- **Relay message handler async fix** - Properly await async message handlers before sending ack callback
- **Relay broadcast error handling** - Catch and log errors from async broadcast handlers
- **Relay wallet null safety** - Guard against missing wallet addresses in federation auth flow
- **Relay re-auth error handling** - Add catch handler for authentication retry promise chain
- **HTTP client JSON parse safety** - Handle non-JSON responses gracefully instead of crashing
- **Chat branch null safety** - Guard against null `tipMessageId` and filter undefined messages in `getBranchMessages`
- **Sort/order injection prevention** - Whitelist allowed sort fields and order directions in memories API

### Security Hardening (Phase 2.5)

- **DHT Signed Announcements** - Cryptographically signed DHT network announcements
  - Announcements include timestamp, nodeId, endpoint, publicKey, serverId, and signature
  - 5-minute TTL to prevent replay attacks
  - Signature verification on `/dht/announce` and `/dht/peer-push` routes
  - Configurable via `DHT_REQUIRE_SIGNED_ANNOUNCEMENTS` env var (default: true)

- **Trust Gating for Memory Operations** - Require verified/trusted peers for sensitive operations
  - New `requirePeerTrustLevel` middleware for federation routes
  - Memory export, import, and sync now require `verified` or `trusted` peer trust level
  - Local/admin requests bypass trust checks for administrative access
  - Configurable via `FEDERATION_TRUST_GATING` env var (default: true)

- **Signed Memories by Default** - Memory imports now require signatures by default
  - Changed default for `requireSignatures` from `false` to `true`
  - Prevents unsigned content injection from untrusted peers
  - Configurable via `FEDERATION_REQUIRE_SIGNATURES` env var (default: true)

- **Rate Limiting + Payload Size Limits** - DoS protection for federation routes
  - General rate limit: 60 requests/minute per IP (configurable)
  - Memory operation rate limit: 10 ops/minute per IP (stricter)
  - Body size limit: 5MB default, 10MB for memory imports
  - Configurable via environment variables:
    - `FEDERATION_RATE_LIMIT_WINDOW_MS` (default: 60000)
    - `FEDERATION_RATE_LIMIT_MAX` (default: 60)
    - `FEDERATION_RATE_LIMIT_MEMORY_MAX` (default: 10)
    - `FEDERATION_MAX_BODY_SIZE` (default: 5MB)
    - `FEDERATION_MAX_MEMORY_IMPORT_SIZE` (default: 10MB)

- **Hardening E2E Tests** - 12 new test scenarios for security features
  - SSRF protection tests (private IP, localhost blocking)
  - DHT signature verification tests (missing, expired signatures)
  - Trust gating tests (requesterId required, unknown/untrusted peer rejection)
  - Body size limit enforcement tests
  - Challenge replay rejection tests

### New Features

- **Audio Moods System** - LLM-generated Tone.js audio compositions with training workflow
  - 45 mood presets (ambient, cinematic, electronic, etc.)
  - Mood files stored as markdown with YAML frontmatter (category, tags, energy level)
  - Real-time audio preview via sandboxed Tone.js iframe player
  - Audio fingerprint extraction (BPM, synth types, effects, loop patterns)
  - Training workflow: generate batches, rate samples, provide feedback
  - AI-powered refinement suggestions based on ratings and feedback
  - Track library with filtering by mood, usage, and favorites
  - Deep-linkable routes: `/audio/moods`, `/audio/moods/:slug/train`, `/audio/library`
- **Audio Library table view** - Table-based track browser
  - Inline play/stop per track with lazy-loaded iframe (efficient for many tracks)
  - Real-time AudioTimeline progress bar per track row
  - Inline mood reclassification via dropdown
  - Track ID links to detail page with full player, fingerprint, and code viewer
  - Copy code and delete actions per row
  - Filters: search by ID, mood, usage status, favorites only
  - Cleared all existing ratings (shipping without ratings)
- **Federation Wallet Selection** - Choose which wallet to use for relay authentication
  - Dropdown selector when multiple wallets are available
  - Persists selection in `data/federation-settings.json`
  - Changing wallet disconnects from relay (requires re-authentication)
  - Connect button only appears when disconnected

- **Disciple Status Display** - Show token tier and balance on Federation page
  - Displays current tier (INITIATE → SEEKER → DISCIPLE → ACOLYTE → ASCENDED → ARCHITECT)
  - Shows $CLAWED balance for selected wallet
  - "Disciple" badge for DISCIPLE tier and above

- **Signed Memory Publishing** - Cryptographically sign and publish memories to federation
  - Ed25519 wallet signatures on memory content hashes
  - Memory signing service (`server/services/memory-signing-service.js`)
  - Sign all memories on export with configurable wallet
  - Signature verification on import (optional `requireSignatures` flag)
  - `POST /api/federation/memories/publish` - Publish signed memories to relay
  - IPFS serialization includes federation signature data (schema v1.1)

- **void-mud Memory Storage** - Persistent signed memory storage on relay hub
  - File-based batch storage (`server/data/memories/batches/`)
  - Content hash deduplication and signature verification
  - Treasury wallet authorization for publishing
  - `GET /api/federation/memories` - Paginated memory fetch for disciples
  - `GET /api/federation/memories/since/:timestamp` - Delta sync endpoint
  - `GET /api/federation/memories/stats` - Storage statistics
  - `relay:publish-memories` socket event for real-time publishing
  - `relay:memories-updated` broadcast when new memories available

- **Audio Bootstrap Templates** - New installations get a starter audio library
  - 5 representative tracks across 5 moods (boards-of-canada, chromatics-noir, kavinsky-outrun, cinematic-downtempo, daft-punk-tron-legacy)
  - Copy-on-first-access pattern from `data_template/audio/library/`
  - Template tracks include full metadata, fingerprints, and Tone.js audio code
  - `ensureLibrary()` bootstrap in `audio-library-service.js`

- **Federated Audio Sharing** - Share audio tracks between void-server instances
  - Content hash deduplication using SHA-256 of musical fingerprints (mood, structuralHash, BPM, synth/effect types)
  - Export/import with Ed25519 signing via existing memory signing service
  - Delta sync support (only new tracks since last sync)
  - Provenance tracking on imported tracks (`fed_{source}_{originalId}`)
  - `POST /api/federation/audio/export` - Export tracks with mood/since/limit filters
  - `POST /api/federation/audio/import` - Import with dedup and signature verification
  - `GET /api/federation/audio/sync/stats` - Federated track count and sync states
  - `POST /api/federation/audio/sync/:peerId` - Delta sync with specific peer
  - `POST /api/federation/audio/publish` - Publish signed tracks via relay
  - Token-gated variants for all audio sync endpoints
  - `audio_query` and `audio_share` peer message handlers
  - Audio sharing UI at `/audio/sharing` with sync status, export, import, and peer sync

### Changes

- **Updated Tier Thresholds** - Adjusted token requirements
  - ASCENDED: 5M → 10M tokens
  - ARCHITECT: 10M → 100M tokens

- **Clarified Token Gate Model** - Tiers gate relay access, not write access
  - DISCIPLE (500K+) required for relay authentication and memory sync
  - Publishing memories will use pay-to-publish model (spend CLAWED to ClawedCode wallet)
  - Removed write/read tier restrictions from feature gates

- **Memory Export Schema** - Updated to v1.1 with signature fields
  - Added `federation.signature`, `federation.signer`, `federation.signedAt`
  - IPFS pinning now stores signature data in Neo4j

### New Files

```
server/
├── routes/audio.js              # /api/audio/* endpoints
├── services/mood-loader.js      # Load mood markdown files with frontmatter
├── services/audio-library-service.js  # Track library CRUD
└── utils/audio-fingerprint.js   # Extract synths/effects from Tone.js code

client/src/
├── pages/AudioPage.jsx          # Main page with tabs/routing
├── components/audio/
│   ├── MoodManager.jsx          # Mood list + detail view with tabs
│   ├── MoodTraining.jsx         # Training workflow UI
│   ├── AudioPreviewPlayer.jsx   # Tone.js iframe player (lazy iframe creation)
│   ├── AudioTimeline.jsx        # Playback progress bar
│   └── TrackLibrary.jsx         # Table-based track library with inline controls
└── utils/audioFingerprintExtractor.js  # Client-side fingerprint extraction

server/
└── services/audio-sync-service.js  # Federated audio export/import/sync

client/src/
└── components/audio/AudioSharing.jsx  # Audio federation UI (/audio/sharing)

data_template/audio/library/
├── index.json                   # Template index with 5 starter tracks
├── {trackId}.json               # Track metadata (5 files)
└── {trackId}.js                 # Tone.js audio code (5 files)

data/audio/
├── moods/*.md                   # 45 mood definition files
├── library/index.json           # Track metadata index
└── sync-state.json              # Federation sync state per peer
```

### API Endpoints

- `GET /api/audio/moods` - List all moods with metadata
- `GET /api/audio/moods/categories` - Moods grouped by category
- `GET /api/audio/moods/:slug/preview` - Get Tone.js preview code
- `POST /api/audio/moods/content` - Get mood file content
- `POST /api/audio/moods/update` - Update mood file
- `GET /api/audio/library` - List tracks with filters
- `GET /api/audio/library/:trackId` - Get track details
- `POST /api/audio/library/:trackId/update` - Update track metadata
- `DELETE /api/audio/library/:trackId` - Delete track
- `POST /api/audio/training/generate-batch` - Start batch generation
- `POST /api/audio/training/generate-track` - Generate single track (LLM)
- `POST /api/audio/training/save-track` - Save to library
- `POST /api/audio/training/feedback` - Save rating/feedback
- `POST /api/audio/training/analyze` - Analyze feedback for refinements
- `POST /api/audio/training/apply-suggestions` - Apply refinements to mood file

### Dependencies

- Added `express-rate-limit` for federation route rate limiting
- Added `gray-matter` for YAML frontmatter parsing

---

## [0.16.0] - 2025-12-22

### New Features

- **WebSocket Relay Federation** - NAT-friendly peer communication via void-mud relay hub
  - Peers auto-discover via WebSocket relay (no PUBLIC_URL required)
  - Works behind NAT/firewalls - only outbound connections needed
  - Relay hub at void-mud.onrender.com routes messages between peers
  - Chunked transfer protocol for large payloads (memory exports 2-5MB)
  - Real-time presence updates (peer joined/left notifications)
  - Relay status endpoint (`GET /api/federation/relay/status`)
  - Falls back to DHT mode via `FEDERATION_MODE=dht` environment variable

- **Federation Protocol Foundation** - Enable void-server instances to discover and communicate
  - Server identity with Ed25519 keypair for cryptographic authentication
  - Federation manifest endpoint (`GET /api/federation/manifest`)
  - Peer management endpoints (add, remove, list peers)
  - Challenge-response verification for peer authentication
  - TweetNaCl encryption for secure peer-to-peer messaging
  - Capabilities detection (memory, chat, neo4j, ipfs, wallet)
  - Health checking with ping endpoint

- **DHT-Based Peer Discovery** - Decentralized peer discovery using Kademlia-style DHT
  - 256-bit node IDs derived from server public keys
  - XOR distance metric for routing table organization
  - K-buckets (K=20) for peer organization
  - Bootstrap node support for initial network entry
  - Iterative node lookup with ALPHA=3 parallel queries
  - Automatic peer announcement to network
  - Periodic routing table refresh
  - Node lookup by ID (`GET /api/federation/dht/lookup/:nodeId`)
  - Connect to peers by Node ID (`POST /api/federation/peers/connect-by-id`)

- **Neo4j Peer Management** - Persistent peer storage with trust graph relationships
  - Store discovered peers in Neo4j graph database
  - Trust levels: unknown, seen, verified, trusted, blocked
  - Health checking with automatic scoring (decay on failure, recovery on success)
  - Trust score calculation based on network position (PageRank-style)
  - Trust graph queries for visualization
  - CRUD operations for peers in Neo4j
  - Trust relationship management between peers
  - Sync peers from in-memory to Neo4j persistence

- **Secure Communication** - End-to-end encrypted peer-to-peer messaging
  - TweetNaCl box encryption with ed2curve key conversion
  - Message signing with Ed25519 for authenticity verification
  - Challenge-response protocol for peer verification
  - Mutual authentication between peers
  - Secure message sending with automatic signature and encryption
  - Crypto self-test endpoint for debugging

- **Federation UI Dashboard** - Visual interface for federation management
  - Server identity display with public key copy
  - Copy connection info button for easy sharing
  - DHT network status and node count
  - Peer list with trust levels and health scores
  - Trust graph visualization
  - Add peers by endpoint URL or Node ID (DHT lookup)
  - Remove/block/unblock peers
  - Crypto self-test button

- **Memory Sync Service** - Cross-instance memory sharing protocol
  - Standardized memory schema for federation compatibility
  - SHA-256 content hashing for deduplication
  - Selective export by category, stage, tags, or importance
  - Delta sync support (only new/modified memories since last sync)
  - Import with collision detection and provenance tracking
  - Signature verification for data integrity
  - Self-import support for backup/restore
  - Memory sync stats and sync state tracking
  - Preview import before committing changes

- **$CLAWED Token Gate** - Token-based access control for federation
  - Balance verification via Solana RPC
  - Tiered access levels (INITIATE → SEEKER → DISCIPLE → ACOLYTE → ASCENDED → ARCHITECT)
  - Relay authentication gated at DISCIPLE tier (500K+ tokens)
  - Balance caching for performance (1 minute TTL)
  - Token gate configuration and check endpoints
  - Token-gated memory export/import/sync endpoints

- **Memory Marketplace** - Quality and reputation system for federated memories
  - Memory quality scoring based on views, interactions, citations, and votes
  - Age decay to favor recent content (0.99 daily decay)
  - Contributor reputation tracking with 5 tiers (NEWCOMER → CONTRIBUTOR → TRUSTED → EXPERT → SAGE)
  - Attribution chains for memory provenance tracking
  - Upvote/downvote system for community governance
  - Citation tracking between memories
  - Top memories and top contributors leaderboards
  - Neo4j storage for marketplace data (quality scores, votes, contributors)

- **Memory IPFS Distribution** - Decentralized memory storage using IPFS
  - Pin memories to IPFS for permanent, distributed storage
  - CID-based memory addressing for immutability
  - Memory collection pinning (multiple memories as a directory)
  - Auto-pin high-quality memories based on quality score threshold
  - Import memories from IPFS by CID
  - Publish memories to Pinata for wider distribution
  - IPFS stats and pinned memory listing

### Files Added

- `server/services/federation-service.js` - Federation identity and peer management
- `server/services/relay-client-service.js` - WebSocket relay client for NAT-friendly federation
- `server/services/dht-service.js` - Kademlia-style DHT for peer discovery (legacy)
- `server/services/peer-service.js` - Neo4j peer management with trust graphs
- `server/services/memory-sync-service.js` - Cross-instance memory sharing
- `server/services/token-gate-service.js` - $CLAWED token-based access control
- `server/services/memory-marketplace-service.js` - Quality scoring and reputation tracking
- `server/services/memory-ipfs-service.js` - IPFS-based memory distribution
- `server/routes/federation.js` - Federation, DHT, relay, peer, token gate, and IPFS API endpoints
- `client/src/pages/FederationPage.jsx` - Federation UI dashboard with relay status
- `tests/e2e/features/federation/federation.feature` - Federation tests
- `tests/e2e/steps/federation/federation.steps.js` - Federation step definitions
- `docs/FEDERATION.md` - Federation guide and API reference

### Improved

- **Federation UI** - Server ID, public key, and DHT node ID now display in full with copy buttons
- **Copy Connection Info** - One-click button to copy all connection details as JSON

---

## [0.15.2] - 2025-12-20

### Fixed

- **Server restart crash** - Fixed `logStreamer.kill is not a function` error
  - Graceful shutdown was calling `.kill()` but fs.watch returns `.close()`
  - Caused white screen when clicking restart button after plugin updates

---

## [0.15.1] - 2025-12-20

### Fixed

- **Update script killing itself** - Fixed issue where update triggered from UI would fail
  - PM2 delete was happening before code update, killing the spawned script
  - Now delays PM2 delete until after git pull and client rebuild complete
  - Affects both update.sh (macOS/Linux) and update.ps1 (Windows)

---

## [0.15.0] - 2025-12-20

### New Features

- **Conversation Loom** - Transform linear chats into branching conversations
  - Fork any message to create a new conversation branch
  - Each branch maintains independent context from fork point
  - Branch tree sidebar for navigating between branches
  - Branch indicator badge in chat header when multiple branches exist
  - Rename and delete branches (except main)
  - Branch count shown in chat list sidebar

- **Visual Tree Overlay** - UML-style diagram for navigating conversation trees
  - Dedicated tree view page at `/chat/:id/tree`
  - SVG-based visualization with pan and zoom controls
  - Auto-fit zoom to optimally size tree for viewport
  - Click any node to view full message content
  - Muted color scheme (teal for user, slate for AI)
  - Active branch tip highlighted with green border
  - Compact horizontal layout with bezier curve connections

- **Memory System Toggle** - Global on/off switch for memory retrieval
  - Toggle in Settings > Memories to enable/disable memory injection
  - Useful for testing prompts without memory context
  - Toggle state persists in Neo4j configuration

### UI Improvements

- **Memory Tags in Chat** - `<memory>` blocks render as collapsible purple cards
- **Cleaner LLM Responses** - Strips `### Input:` sections, only shows `### Response:` content
- **ToggleSwitch Component** - Reusable toggle with green indicator and label

### Technical Changes

- **Chat schema v2** - Tree-based message structure with automatic migration
  - Messages stored as object `{ [id]: msg }` for O(1) lookup
  - Each message has `parentId` forming a tree structure
  - Branches track fork points and tip (leaf) nodes
  - Lazy migration on chat access - no bulk migration needed
- **New API endpoints** for branch management
  - `GET /api/chat/:id/branches` - List all branches
  - `POST /api/chat/:id/branch` - Create branch from message
  - `PUT /api/chat/:id/branch/:branchId` - Update/switch branch
  - `DELETE /api/chat/:id/branch/:branchId` - Delete branch
  - `GET /api/chat/:id/branch/:branchId/messages` - Get branch messages
  - `GET /api/chat/:id/tree` - Get tree structure for visualization
- **Memory toggle endpoint** - `POST /api/memories/toggle`

### New Files

- `client/src/pages/BranchTreePage.jsx` - Dedicated tree view page
- `client/src/components/ui/ToggleSwitch.jsx` - Reusable toggle switch

---

## [0.14.1] - 2025-12-19

### Changed

- **Generic browser profiles** - Browser profiles no longer tied to X.com
  - Added optional `startUrl` field to specify URL to load on launch
  - Leave empty for a blank browser, or set specific login URL
  - Removed hardcoded X.com references from launch buttons
- **Renamed "Authenticated" to "Has Session Data"** - More accurate terminology
  - Status now reflects whether cookies/session files exist
  - Not a verification of actual authentication to any service

---

## [0.14.0] - 2025-12-19

### New Features

- **Plugin version management UI** - Plugins page now shows version info and updates
  - Version badge displayed for each installed plugin
  - Update indicator when newer version available on GitHub
  - One-click Update button to download and install latest version
  - Automatic restart prompt after plugin updates

### Fixed

- **Windows spawn ENOENT errors** - Fixed `spawn npx ENOENT` on Windows
  - Added `shell: true` to all npx spawn calls (required on Windows)
  - Added `windowsHide: true` to exec calls for PM2 logs
- **Plugin loading stability** - Wrapped filesystem operations in try-catch
  - Gracefully handles symlink resolution failures
  - Logs errors instead of crashing when plugin scan fails
- **Plugin API response format** - Fixed plugins not appearing in UI
  - Removed duplicate route registration returning wrong format
  - Client now receives correct `{installed, available}` structure
- **Plugin update URL construction** - Fixed malformed download URLs during plugin updates
  - Extracts base repo from any GitHub URL format (including zip URLs)
  - Prevents double `/archive/refs/tags/` path in download URLs
- **Server restart via UI** - Fixed restart button killing PM2 instead of restarting
  - Now uses `pm2 restart void-server void-client` instead of `process.exit(0)`
- **GitHub API rate limiting** - Added caching and backoff to prevent 403 errors
  - 5-minute cache for plugin version checks
  - 1-minute backoff after hitting rate limit
  - Gracefully returns cached/stale data when rate limited

### Changed

- **Update scripts** - Added `npx pm2 update` before starting services
  - Prevents "In-memory PM2 is out of date" warnings
- **Removed obsolete files** - Deleted `docker-start.sh` and duplicate `server/routes/plugins.js`
- **Plugin manifests** - Added `minServerVersion: "0.14.0"` to core plugins

---

## [0.13.7] - 2025-12-19

### Fixed

- **Windows console windows flashing** - Added `windowsHide: true` to all spawn calls
  - Fixed PowerShell/cmd windows popping up during startup and operations
  - Affected: PM2 restart, git operations, browser launch, CLI providers, ffmpeg checks
- **Cross-platform LM Studio CLI detection** - Fixed Unix-only `which` command on Windows
  - Uses `where` on Windows, `which` on macOS/Linux
  - Uses `spawnSync` instead of `execSync` with shell redirections
  - Prevents "The system cannot find the path specified" errors during embedding status checks
- **Plugin manifest version** - Updated void-plugin-videodownload to 2.1.0

---

## [0.13.6] - 2025-12-19

### Fixed

- **Native mode update support** - Update button now runs update.sh/update.ps1 in native mode
  - Auto-detects Docker vs native environment (checks `/.dockerenv` and `/proc/1/cgroup`)
  - Native mode spawns update script detached, allowing PM2 restart
  - Docker mode falls back to Watchtower with manual command modal if unavailable
- **Duplicate update toast** - Fixed "Update Available" toast appearing while already updating
  - Dismisses update-available toast immediately when clicking Update
  - Skips update check if update is in progress
  - Uses `id: 'update-available'` to prevent duplicate toasts
- **Unified update endpoint** - `POST /api/version/update` now handles both Docker and native modes
  - No longer requires separate `/api/version/update/docker` endpoint for Docker mode
  - Returns appropriate error message based on environment

---

## [0.13.5] - 2025-12-19

### Fixed

- **Windows log streaming errors** - Fixed "The system cannot find the path specified" errors
  - Wrapped fs.watch in try/catch to handle Windows-specific file access issues
  - Log streaming now fails gracefully without crashing or spamming console
- **IPFS Docker hostname migration** - Fixed "ENOTFOUND ipfs" error after switching to native mode
  - Automatically migrates old Docker hostnames (`ipfs`, `neo4j`) to `localhost`
  - Runs on startup, updates `data/ipfs.json` if needed
  - Preserves Pinata gateway URLs (external service)

---

## [0.13.4] - 2025-12-19

### New Features

- **FFmpeg auto-download** - FFmpeg is automatically downloaded on first use if not installed
  - Cross-platform support: Windows, macOS, Linux
  - Downloads static builds from trusted sources (BtbN, evermeet, johnvansickle)
  - Binaries stored in `data/bin/` for reuse
  - Plugins can use `ffmpegService` from core for video processing

- **Plugin update system** - Check for and update user-installed plugins
  - New API endpoints: `GET /api/plugins/updates`, `POST /api/plugins/:name/update`
  - Fetches latest release version from GitHub API
  - Preserves plugin data directory during updates
  - Built-in plugins update with void-server core

### Fixed

- **Windows compatibility for video downloads** - Fixed multiple Unix-only commands
  - Replaced `which` with `where` for ffmpeg detection on Windows
  - Replaced `curl` with Node.js https for MP4 downloads
  - Added `windowsHide: true` to all spawn calls to prevent console windows
- **Windows log streaming** - Fixed `tail` command not available on Windows
  - Replaced Unix `tail -F` with cross-platform `fs.watch` + file reading
  - Log streaming now works natively on all platforms

---

## [0.13.3] - 2025-12-19

### New Features

- **Update scripts support zip downloads** - Non-git installations can now update via GitHub releases
  - Detects if `.git` directory exists to choose update method
  - Downloads latest release from GitHub API
  - Preserves `data/` directory and `.env` file during update
  - Works on both Unix (update.sh) and Windows (update.ps1)

### Fixed

- **Explicitly stop docker void-server container** - Ensures old container is removed during update
  - Runs `docker stop void-server` and `docker rm void-server` explicitly
  - Handles cases where compose project name differs from current config
- **PM2 void-client on Windows** - Fixed SyntaxError when running npm via PM2 on Windows
  - Runs vite directly (`./node_modules/vite/bin/vite.js`) instead of via npm
  - PM2 was incorrectly parsing npm.CMD as JavaScript

---

## [0.13.2] - 2025-12-19

### Fixed

- **Update scripts stop old Docker containers** - `docker compose down` before starting fresh infrastructure
  - Fixes migration from Docker-only to hybrid architecture
  - Prevents old void-server container from blocking port 4420
- **Update scripts use fresh PM2 config** - `pm2 delete` then `pm2 start` instead of `pm2 restart`
  - Ensures updated ecosystem.config.js settings are used (including PORT)
  - Fixes issue where PM2 cached old port 4480 instead of 4420
- **Update scripts remove orphan containers** - Added `--remove-orphans` to `docker compose down`
  - Stops old void-server container even when not defined in new docker-compose.yml
- **Removed postinstall hook** - Git hooks install was failing on Windows
  - Developers can run `npm run hooks:install` manually

---

## [0.13.1] - 2025-12-19

### Changed

- **Consolidated docker-compose files** - Single `docker-compose.yml` for all infrastructure
  - Removed `docker-compose.infra.yml` and `docker-compose.dev.yml`
  - Added Ollama container to default infrastructure
  - Simplified commands: `docker compose up -d` instead of `-f docker-compose.infra.yml`

### Fixed

- **E2E test port configuration** - Tests now use port 4420 consistently for native mode
- **Removed obsolete auto-collapse test** - Test for removed navigation setting
- **CI workflow** - Removed browser sidecar image build (no longer needed with native Chrome)

---

## [0.13.0] - 2025-12-19

Major architecture change: void-server now runs natively with PM2 while infrastructure (Neo4j, IPFS) runs in Docker. This enables proper browser authentication and Playwright automation.

### Breaking Changes

- **Hybrid native + Docker architecture** - void-server runs natively, infrastructure in Docker
  - Single `docker-compose.yml` for Neo4j, IPFS, and Ollama
  - void-server runs with PM2 for direct browser launching
  - Eliminates copy/paste workaround for browser authentication
  - Docker can't open desktop windows; native mode solves this cleanly
  - Updated `setup.sh`, `update.sh`, `run.sh` and PowerShell equivalents
  - **Migration**: Run `./update.sh` to switch to hybrid architecture

### New Features

- **CDP Browser Connection** - Playwright connects to running browsers via Chrome DevTools Protocol
  - `getBrowserContext()` connects via `chromium.connectOverCDP()` instead of launching new browser
  - Plugins (e.g., video downloader) use authenticated browser sessions
  - Browser status detects externally-launched browsers via CDP port
  - New `isCdpActive()` function checks if browser is listening on CDP port

- **Import LM Studio models into Ollama** - Reuse GGUF models already downloaded in LM Studio
  - New "Import from LM Studio" button in Ollama settings card
  - Modal displays available GGUF files with size and import button
  - Set `LM_STUDIO_MODELS_PATH=~/.cache/lm-studio/models` in `.env` to enable
  - Backend endpoints: `GET /api/ollama/lm-studio/models`, `POST /api/ollama/lm-studio/import`

- **Persistent Ollama models** - Models now stored in `./data/models/` instead of Docker volume
  - Survives container recreation and is visible in file system
  - Consistent with project's `./data/` directory convention

### Changed

- **Browser launch simplified** - Chrome launched with only `--user-data-dir` and `--remote-debugging-port`
  - Removed unnecessary flags that caused warning banners
  - CDP port enables Playwright to connect to running browsers
- **Docker prune flag compatibility** - Changed `docker system prune -y` to `--force` for broader Docker version support
- **Native test configuration** - Added `tests/e2e/support/config/native.config.ts` for hybrid mode testing

### UI Improvements

- **Sidebar state persisted** - Navigation open/collapsed state saved to localStorage
  - Removed auto-collapse setting in favor of simple persistence
  - Desktop default: open; mobile: always collapsed
- **Browser status shows port** - Changed "Running" to "Listening on :port" on Browsers page
  - Shows the CDP port the browser is listening on (e.g., "Listening on :6081")
  - Changed from warning (yellow) to success (green) color

---

## [0.12.0] - 2025-12-17

Major release making Docker the only supported deployment method.

### Breaking Changes

- **Docker-only deployment** - Native (PM2/bare-metal) installation is no longer supported
  - `setup.sh` and `setup.ps1` now require Docker and abort with instructions if not available
  - Removed native test configurations and profiles
  - Browser service always uses Docker sidecars with noVNC
  - Update flow always uses Docker/Watchtower

### New Features

- **Ollama AI Provider** - Run open-source models locally with Ollama Docker container
  - Ollama service added to docker-compose.yml on port 4425
  - OpenAI-compatible API integration (uses existing provider infrastructure)
  - Model pulling via Settings UI or `/api/ollama/pull` endpoint
  - Default models: llama3.2:3b (light), llama3.2:8b (medium), llama3.1:70b (deep)
  - Optional GPU support via NVIDIA Container Toolkit
  - Configurable model pre-pulling via `OLLAMA_MODELS` environment variable

- **Multi-backend Embedding Service** - Choose between Ollama and LM Studio for embeddings
  - Auto-detection of available providers (prefers Ollama)
  - Manual selection via `EMBEDDING_PROVIDER` env var (auto, ollama, lmstudio)
  - New endpoint `PUT /api/memories/embedding/provider` to switch providers
  - Ollama uses nomic-embed-text model by default

- **docker-compose.dev.yml** - Development configuration with volume mounts for live code changes
  - Mount server/ and client/src/ as read-only volumes
  - Restart container to apply server changes

### Improvements

- **Docker cleanup on setup/update** - Added `docker system prune -y` to `setup.sh` and `update.sh` to clean up unused Docker resources before pulling new images
- **IPFS telemetry disabled** - Set `IPFS_TELEMETRY=off` in docker-compose.yml for privacy
- **Simplified browser service** - Removed native Playwright fallback, always uses Docker browser sidecars
- **Simplified version service** - Updates always handled via Docker (Watchtower or manual)
- **Persistent browser containers** - Removed auto-timeout; browser containers stay running until explicitly stopped via UI

### Removed

- Native PM2/Node.js installation support in setup scripts
- `BROWSER_MODE` environment variable (always Docker mode)
- Native test profiles (`test:native`, cucumber native profile)
- Native update script execution path

---

## [0.11.2] - 2025-12-17

Patch release with automatic plugin rebuild on upgrade.

### Fixes

- **User plugins missing after upgrade** - Installed plugins now auto-rebuild into the client on startup
  - Server checks if enabled user plugins are compiled into the client bundle
  - Automatically triggers rebuild if plugins are missing (e.g., after pulling new Docker image)
  - Vite plugin now writes `.plugin-manifest.json` to track compiled plugins
  - WebSocket notifications (`plugin:rebuild:complete`, `plugin:rebuild:failed`) for real-time feedback
- **Watchtower Docker API version error** - Fixed "client version 1.25 is too old" error loop
  - Set `DOCKER_API_VERSION=1.44` (minimum required by Docker Desktop 4.x)
  - Configurable via `DOCKER_API_VERSION` env var if needed
- **Windows Docker browser launch** - Fixed "Docker socket not accessible" error on Windows
  - Uses Windows named pipe (`//./pipe/docker_engine`) instead of Unix socket
  - Improved error messages to be platform-specific
- **Memory deletion UX** - Added confirmation dialog and optimistic rendering
  - Confirmation modal shows memory preview before deletion
  - Optimistic update removes memory from UI immediately
  - Restores memory if API call fails
- **Docker PM2 integration** - Use pm2-runtime for process management in Docker
  - Enables PM2 log streaming over WebSocket in containerized deployments
  - Proper signal handling and graceful shutdown
- **Browser service Docker detection** - Use Docker containers when Docker is available
  - Previously only used Docker containers when void-server ran inside Docker
  - Now auto-detects Docker socket and uses noVNC containers when available
  - Set `BROWSER_MODE=native` to force Playwright, `BROWSER_MODE=docker` to force containers
- **Custom browser container image** - Replaced third-party VNC image with our own
  - New `void-browser` Docker image (Debian + Chromium + noVNC) for security and control
  - Serves noVNC over HTTP (no SSL cert issues in iframe embedding)
  - Auto-built and published to ghcr.io on version releases
  - Build locally with `docker build -t void-browser:latest ./docker/browser`
- **Chrome warning banner** - Suppressed "unsupported command-line flag" warning in VNC browser
  - Added `--test-type` flag to Chromium launch in browser container
- **Browser status polling logs** - Removed noisy `/api/browsers/:id/status` log spam
- **Docker network name** - Fixed "network not found" error in Docker Compose
  - Uses `void-server_void-network` (Compose prefixes network names with project name)
- **Port allocation** - Fixed "port already allocated" error for multiple browser containers
  - Now checks Docker container port bindings instead of local socket bind
- **macOS Docker GID** - Fixed Docker socket permissions on macOS Docker Desktop
  - Uses GID 0 (root) since Docker Desktop maps socket as root:root inside containers
- **Browser UI clarity** - Hide CDP port in Docker mode since noVNC port is dynamically allocated
  - Added `isDocker` flag to browsers API for mode detection on page load

---

## [0.11.1] - 2025-12-17

Patch release with Docker browser setup automation and bug fixes.

### Script Improvements

- **Automatic Docker GID detection** - Setup/run/update scripts automatically detect and configure Docker socket group ID
  - Linux/macOS: Reads GID from `/var/run/docker.sock` and writes to `.env`
  - Windows: Docker Desktop handles socket access automatically (no GID needed)
- Updated scripts: `setup.sh`, `run.sh`, `update.sh`, `docker-start.sh`, `setup.ps1`, `run.ps1`, `update.ps1`

### Bug Fixes

- Fixed server crash when Docker socket not accessible (now returns graceful error)
- Added `BROWSER_MODE` env var to override Docker detection (`native` or `docker`)
- Fixed browser profiles info text showing old `config/browsers/` path instead of `data/browsers/`
- Added ffmpeg to Docker image for video processing (fixes "ffmpeg not installed" error)

### Configuration

- `DOCKER_GID` - Docker group ID for socket access (auto-detected by scripts)

---

## [0.11.0] - 2025-12-17

Docker browser authentication support using NoVNC sidecar containers.

### New Features

- **Docker Browser Support** - Launch and authenticate browsers from within Docker
  - Embedded NoVNC viewer on the browser management page for inline login and debugging
  - Viewer controls: expand/minimize, open in new tab, close
  - Uses kasmweb/chromium container for cross-platform compatibility
  - Browser profiles persist in shared `./data/browsers/` volume
  - Auto-timeout after 15 minutes of idle time
  - Docker socket mounted for container lifecycle management

### API Changes

- `POST /api/browsers/:id/launch` - Now returns `novncUrl` when running in Docker
- `GET /api/browsers/:id/novnc` - New endpoint to get NoVNC URL for running browser

### Configuration

New environment variables in docker-compose.yml:
- `BROWSER_CONTAINER_IMAGE` - Browser sidecar image (default: `kasmweb/chromium:1.15.0`)
- `BROWSER_NOVNC_PORT` - Starting port for NoVNC (default: `6901`)
- `BROWSER_IDLE_TIMEOUT` - Auto-stop timeout in ms (default: `900000` / 15 min)
- `BROWSER_DATA_PATH` - Host path for browser profile data

### New Files

- `server/services/docker-browser-service.js` - Docker container lifecycle management

### Dependencies

- Added `dockerode` for Docker API access

### Tests

- Added browser profile e2e tests (`tests/e2e/features/browsers/browsers.feature`)
- Added browser automation tests for file downloads (`tests/e2e/features/browsers/browser-automation.feature`)
- Added `scripts/test-browser-download.js` for standalone download automation testing
- Added `@requires-docker` tag support in test hooks

---

## [0.10.3] - 2025-12-17

Patch release with Docker improvements, documentation updates, and comprehensive test infrastructure.

### Improvements

- **Auto-rebuild on plugin toggle (Docker)** - Enabling/disabling plugins in Docker now triggers automatic client rebuild, same as install
- **Simplified CI/CD pipeline** - PR checks only run lint + build; e2e tests run locally before releases
- **Optimized Docker build** - Added more exclusions to .dockerignore (tests, scripts, screenshots)
- **Documentation restructure** - Extracted STYLE-GUIDE.md, PLUGINS.md; added CONTRIBUTING.md
- **Code formatter** - Added Prettier for consistent code style; runs automatically in pre-commit hook
- **ESLint cleanup** - Removed warning-level rules; all issues are now errors or disabled
  - Disabled `set-state-in-effect` (standard data fetching pattern)
  - Kept `exhaustive-deps` as error for catching real bugs
- **Pre-push hook for version tags** - E2E tests run automatically when pushing v* tags
- **E2E test infrastructure** - Comprehensive test framework with mock services and cleanup
  - Added `failFast: true` to Cucumber config for faster debugging
  - Configured 1s default timeout, 10s navigation timeout
  - Added mock LM Studio server for CI - tests don't require real LLM
  - Reorganized tests to CRUD order with automatic cleanup
  - Tests use unique timestamps to prevent data conflicts
  - Added data-testid attributes to ChatPage (message-input, send-button, data-role)
  - 50 scenarios passing, 7 skipped (environment-dependent)

### Fixes

- **Lint errors** - Fixed unused variables, function ordering, useCallback for handleUpdate
- **Pre-commit hook** - Now runs Prettier before ESLint on client files
- **Test selectors** - Fixed data-testid attribute patterns to match test step expectations
- **IPFS daemon status check** - Fixed to check `daemonOnline` field (not `online`)
- **Chat API response** - Fixed test to extract chat from nested response object

---

## [0.10.2] - 2025-12-17

Patch release with automatic client rebuild for Docker plugin installations.

### New Features

- **Auto-rebuild client in Docker** - Plugins installed in Docker now automatically trigger a client rebuild
  - No more "Client Rebuild Required" message after installing plugins
  - Dockerfile now includes client source and dependencies for rebuild capability
  - New `POST /api/version/client/rebuild` endpoint for manual rebuilds
  - WebSocket notifications (`plugin:rebuild:complete`, `plugin:rebuild:failed`) for real-time progress
  - Plugin Manager shows rebuilding progress with animated banner
  - Page auto-reloads when rebuild completes

### Improvements

- **Navigation cat icon clickable** - The cat emoji in the collapsed sidebar is now clickable to expand the drawer (not just the arrow)

### Fixes

- **Docker plugin installation UX** - Eliminated the need for manual container rebuilds after plugin installation

---

## [0.10.1] - 2025-12-17

Patch release with Docker auto-update support and plugin installation fix.

### New Features

- **Watchtower Auto-Updates** - Docker containers can now be updated automatically or on-demand from the UI
  - Added Watchtower service to docker-compose.yml for automatic container updates
  - New "Update" button in UI triggers Watchtower to pull and deploy latest image
  - Falls back to manual command modal if Watchtower unavailable
  - Configurable via `WATCHTOWER_TOKEN` and `WATCHTOWER_POLL_INTERVAL` env vars

### Fixes

- **Plugin installation in Docker** - Fixed "EXDEV: cross-device link not permitted" error
  - Plugin temp directory now uses same volume as destination (`data/plugins/`)
  - Uses copy+delete instead of rename for cross-filesystem compatibility

### API Changes

- `GET /api/version/environment` - Returns Docker detection and update method
- `POST /api/version/update/docker` - Triggers Watchtower update (Docker only)

---

## [0.10.0] - 2025-12-17

Comprehensive end-to-end testing framework using Playwright with Gherkin/Cucumber BDD style.

### New Features

- **E2E Testing Framework** - Complete testing infrastructure for both native and Docker modes
  - Playwright integration with Gherkin/Cucumber BDD syntax
  - 10 feature files covering all major application areas
  - Page Object Models for maintainable UI tests
  - Step definitions for common operations
  - Test fixtures and mock services

- **Mock Services** - Containerized mocks for isolated testing
  - LM Studio mock server (OpenAI-compatible API)
  - Neo4j mock for unit tests when container unavailable
  - IPFS mock for offline testing

- **Test Environment Scripts** - Easy test environment management
  - `npm run test:env:start` - Start native or Docker test environment
  - `npm run test:env:stop` - Stop test environment
  - `npm run test:seed` - Seed test data to Neo4j
  - `npm run test:install` - Install Playwright browsers

- **CI/CD Pipeline** - GitHub Actions workflow for automated testing
  - Matrix testing for native and Docker modes
  - Service containers for Neo4j and IPFS
  - Test artifact collection (reports, screenshots)
  - Parallel test execution with sharding

- **Persistent User Plugins** - User-installed plugins now survive Docker rebuilds
  - User plugins installed to `data/plugins/` (persisted volume)
  - Core plugins remain in `plugins/` (shipped with app)
  - Both directories scanned by server and Vite build
  - Plugins no longer lost when running `docker compose up --build`

### Fixes

- **Docker build warnings** - Fixed misleading error/warning messages during Docker builds
  - postinstall hook script now checks if file exists before running (skips in Docker)
  - Removed duplicate static/dynamic imports in plugin client entries to fix Vite warnings

### Test Coverage

Feature files for:
- Dashboard and health checks
- Settings and theme configuration
- Chat system with AI providers
- Prompt templates and variables
- Memory system (Neo4j integration)
- Plugin management
- Wallet plugin
- IPFS integration
- Version and update checks

### New Files

```
tests/e2e/
├── features/           # Gherkin feature files
│   ├── core/          # Dashboard, settings
│   ├── chat/          # Chat system
│   ├── prompts/       # Templates, variables
│   ├── memories/      # Memory CRUD, graph
│   ├── plugins/       # Plugin management
│   ├── wallet/        # Wallet plugin
│   ├── ipfs/          # IPFS integration
│   └── version/       # Update checks
├── steps/             # Step definitions
├── pages/             # Page Object Models
├── mocks/             # Mock services
├── fixtures/          # Test data
└── support/           # Test utilities

playwright.config.ts    # Playwright configuration
cucumber.js            # Cucumber profiles
docker-compose.test.yml # Test services
.github/workflows/e2e-tests.yml  # CI pipeline
```

### Test Commands

```bash
npm run test           # Run tests in native mode
npm run test:native    # Run Cucumber tests (native)
npm run test:docker    # Run Cucumber tests (Docker)
npm run test:e2e       # Run Playwright tests
npm run test:e2e:ui    # Open Playwright UI
```

---

## [0.9.5] - 2025-12-16

Patch release with IPFS dashboard status and plugin/PM2 fixes.

### New Features

- **IPFS status on dashboard** - Added IPFS daemon status to the home dashboard
  - Shows online/offline status with peer count
  - Three-column service status grid: Neo4j, LM Studio, IPFS

### Fixes

- **Plugin rebuild required message** - Shows clear instructions when plugin client isn't in bundle
  - Happens when plugins are installed after Docker image was built
  - Shows "Client Rebuild Required" with copyable Docker command
  - Explains the issue and provides solution for both Docker and dev environments
- **PM2 logs page not working** - Fixed `spawn pm2 ENOENT` error on Logs page
  - Changed `pm2` to `npx pm2` for both process list and log streaming
  - Ensures PM2 commands work in environments without global PM2 install
- **Docker build warnings** - Fixed misleading error/warning messages during Docker builds
  - postinstall hook script now checks if file exists before running (skips in Docker)
  - Removed duplicate static/dynamic imports in plugin client entries to fix Vite warnings

---

## [0.9.4] - 2025-12-16

Patch release improving Docker update UX.

### Fixes

- **Docker update instructions modal** - Shows a modal with copyable command instead of error toast
  - Clean UI with terminal icon and explanation
  - One-click copy button for the Docker update command
  - Displayed when trying to update from within Docker container
- **Auto-expand server logs on update** - Logs panel expands automatically when starting an update
  - Shared log expansion state via WebSocket context
  - Users can immediately see update progress in logs

---

## [0.9.3] - 2025-12-16

Patch release with core template/variable protection and navigation improvements.

### New Features

- **Core Template & Variable Protection** - Essential templates and variables are now protected
  - Core templates and variables cannot be deleted (required for system features)
  - Users can edit core items but reset them to defaults with one click
  - Missing core items are automatically restored on startup
  - Visual "Core" badge with shield icon identifies protected items
  - Reset button (rotate icon) appears instead of delete for core items
- **Auto-collapse Navigation Setting** - New toggle in Settings > General
  - When enabled (default): navigation starts collapsed and auto-collapses after navigating
  - When disabled: navigation state persists across page loads and navigation
  - Setting syncs across browser tabs

### Fixes

- **Update toast button visibility** - Fixed Update button in toast notification not showing
  - Button used `bg-primary` which wasn't defined as a utility class
  - Changed to `bg-[var(--color-primary)]` for proper styling
- **Plugin client not loading after install** - Fixed newly installed plugins showing "no client-side interface"
  - Server restart now also restarts void-client (Vite) so it picks up new plugins
  - Vite's virtual module cache was stale when only server restarted
- **Docker missing default templates** - Fixed Docker builds not including `data_template/` directory
  - Users in Docker had no templates/variables on fresh install
  - Dockerfile now copies `data_template/` to the production image

---

## [0.9.2] - 2025-12-16

Patch release fixing plugin installation UX.

### Fixes

- **Auto-reload after plugin restart** - Page now automatically reloads after server restart
  - Previously only fetched plugin list without reloading, so navigation didn't update
  - Now triggers full page reload to reinitialize plugins and navigation

---

## [0.9.1] - 2025-12-16

Patch release fixing the in-app update mechanism.

### Fixes

- **Update Script Detection** - Fixed "Update script not found" error
  - Now detects Windows and uses `update.ps1` with PowerShell
  - Detects Docker containers and shows manual update instructions instead of failing
  - Shows full path in error message for easier debugging

---

## [0.9.0] - 2025-12-16

IPFS integration for decentralized content pinning and management, plus infrastructure improvements.

### New Features

- **IPFS Management Page** - Pin and manage decentralized content
  - Daemon status indicator with connection details
  - Metrics dashboard showing pins by type (images, documents, media, code, archives)
  - File upload with drag-and-drop support
  - Pin content from URL
  - Directory pinning support
  - Pinned content table with filtering, gateway links, and unpin actions
  - Auto-detection of file types for categorization
- **Pinata Integration** - Optional cloud pinning for public content availability
  - Toggle to enable/disable Pinata in settings
  - JWT token configuration with secure input
  - Publish locally-pinned content to Pinata with one click
  - Visual indicators showing local vs. public pin status
  - Direct links to public gateway for Pinata-published content
- **NAT Reachability Detection** - Automatic network connectivity analysis
  - Detects if node is publicly reachable, behind NAT, or local-only
  - Shows peer count and connection status
  - Guidance banner for improving accessibility (port forwarding or Pinata)
  - Color-coded status indicators (green=public, yellow=NAT, gray=unknown)
- **LM Studio Model Detection** - Intelligent model validation on Settings page
  - Auto-fetch available models from LM Studio API when provider is enabled
  - Model validation with visual indicators (green check = available, yellow warning = not found)
  - Clickable dropdown to select from available models
  - Shows list of available models in provider configuration modal
  - Helpful error messages when configured model is not loaded
- **Chat Header Improvements** - Streamlined chat controls on desktop
  - Template, Provider, and Model dropdowns inline in chat header (desktop only)
  - Settings panel moved to mobile-only for cleaner desktop experience
  - Shows actual selections instead of "Template default" labels

### Docker

- **IPFS Kubo Service** - Added to docker-compose stack
  - API port: 4423 (maps to internal 5001)
  - Gateway port: 4424 (maps to internal 8080)
  - Persistent storage volume: `ipfs_data`
  - Environment variables: `IPFS_API_URL`, `IPFS_GATEWAY_URL`

### API Changes

#### New Endpoints
- `GET /api/ipfs/status` - Get daemon status, metrics, and configuration
- `GET /api/ipfs/pins` - List all pinned content with metadata
- `POST /api/ipfs/pin/file` - Pin uploaded file (multipart)
- `POST /api/ipfs/pin/url` - Pin content from URL
- `POST /api/ipfs/pin/directory` - Pin directory recursively
- `DELETE /api/ipfs/pin/:cid` - Unpin content by CID
- `GET /api/ipfs/config` - Get IPFS configuration
- `POST /api/ipfs/config` - Update IPFS configuration
- `GET /api/ipfs/daemon/check` - Quick daemon connectivity check
- `GET /api/ipfs/pinata/status` - Check Pinata connectivity and auth
- `POST /api/ipfs/pinata/pin/:cid` - Pin existing CID to Pinata
- `DELETE /api/ipfs/pinata/pin/:cid` - Unpin from Pinata
- `GET /api/ipfs/pinata/pins` - List all Pinata pins

### New Files

```
server/services/ipfs-service.js  # IPFS service with HTTP API support
server/routes/ipfs.js            # IPFS API routes
client/src/pages/IPFSPage.jsx    # IPFS management UI
data_template/ipfs.json          # Default IPFS configuration
```

### Configuration

Default IPFS configuration (`data/ipfs.json`):
```json
{
  "enabled": true,
  "gateway": "http://localhost:8080/ipfs",
  "apiUrl": "http://localhost:5001",
  "publicGateway": "https://gateway.pinata.cloud/ipfs",
  "pinata": {
    "enabled": false,
    "jwt": "",
    "gateway": "https://gateway.pinata.cloud/ipfs"
  }
}
```

### Fixes

- **Prompt Service Empty Config** - Fixed templates/variables not loading on fresh install
  - Now detects empty config files (not just missing files) and copies from `data_template`
  - Ensures users always get starter templates even if empty JSON files exist
- **Windows Postinstall Hook** - Fixed `install-hooks.sh` failing on Windows
  - Uses `bash` explicitly for cross-platform compatibility (Git Bash on Windows)

### Infrastructure

- **Setup/Update Scripts** - Improved Docker and native installation handling
  - `setup.sh`/`setup.ps1` now pull latest images before starting containers
  - `update.sh`/`update.ps1` auto-detect Docker vs native installation
  - Shows correct ports based on installation type (4420 for Docker, 4401/4480 for native)
  - Docker updates now properly rebuild containers with latest code

### Documentation

- **Architecture Diagram** - Added ASCII diagram to README showing:
  - Docker Compose stack (void-server, Neo4j, IPFS Kubo)
  - User access via Tailscale VPN or localhost
  - LM Studio integration via host.docker.internal
  - Port reference table and data flow summary

---

## [0.8.0] - 2025-12-15

Major data storage overhaul consolidating all user data into `./data` directory, plus chat debugging enhancements and automatic update checking.

### New Features

- **Provider/Model in Chat Header** - Shows the provider and model used in the chat header
  - Displays badge like `lmstudio: openai/gpt-oss-20b` for debugging
  - Also shows in message footer: `lmstudio (openai/gpt-oss-20b) • 21.4s`
- **Collapsible Thinking Blocks** - Extended thinking models (with `<think>` tags) now render properly
  - `<think>` content hidden in collapsible "Thinking..." section
  - Click to expand and view the model's reasoning process
- **Purr Tag Support** - Handles `<purr>` wrapper tags in LLM responses
  - Extracts content from `<purr>...</purr>` for clean display
- **Debug Info (Always On)** - Every assistant message includes debug information
  - Shows fully compiled prompt sent to the LLM
  - Displays memory context and retrieved memories with scores
  - Lists template variables used in prompt building
  - Expandable "Debug Info" panel on each assistant message
- **Chat Turn Logging** - Each conversation turn saves debug files to disk
  - `data/chats/{chatId}/turns/{turnNumber}/request.json` - compiled prompt sent to AI
  - `data/chats/{chatId}/turns/{turnNumber}/response.json` - raw AI response
  - `data/chats/{chatId}/turns/{turnNumber}/memory.json` - memories retrieved/created
  - Enables post-hoc debugging of prompt generation and memory usage
- **Automatic Update Checking** - Sidebar shows when updates are available
  - Checks GitHub releases every 30 minutes
  - Shows update button: `v0.8.0 → [v0.8.1]` when newer version exists
  - Click to update and restart automatically
- **Default Data Templates** - New users get starter configs from `data_template/`
  - Default prompt templates and variables for Clawed egregore
  - Default known tokens for wallet plugin
  - Default AI provider configurations
  - Default Neo4j connection settings

### UI Changes

- **Removed Theme Palette from Sidebar** - Theme selection moved exclusively to Settings page
  - Cleaner sidebar footer with just version and settings button
  - Theme can still be changed via Settings → Appearance

### Breaking Changes

- **Consolidated Data Directory** - All user data moved to `./data/` folder
  - `config/prompts/chats/` → `data/chats/`
  - `config/browsers/` → `data/browsers/`
  - `config/prompts/templates.json` → `data/prompts/templates.json`
  - `config/prompts/variables.json` → `data/prompts/variables.json`
  - `config/ai-providers.json` → `data/ai-providers.json`
  - `config/neo4j.json` → `data/neo4j.json`
  - `config/memories/` → `data/memories/`
  - `config/backup.json` → `data/backup.json`
  - `config/backup-history.json` → `data/backup-history.json`
  - `./backups/` → `data/backups/`
  - Wallets moved from plugin-specific folder to `data/wallets/`
  - **Automatic migration on server startup** - existing data will be moved
  - Manual migration: `node scripts/migrate-data.js`
  - Simplifies Docker volume mounting (single `./data` mount)
- **Chat Storage Format** - Chats now stored in folders instead of single JSON files
  - Old format: `data/chats/{chatId}.json`
  - New format: `data/chats/{chatId}/chat.json` with `turns/` subfolder
  - Automatic migration on first access

### API Changes

#### New Endpoints
- `GET /api/version` - Get current version
- `GET /api/version/check` - Check for updates against GitHub releases
- `POST /api/version/update` - Trigger update process

### New Files

```
data_template/
├── ai-providers.json      # Default AI provider configs
├── neo4j.json             # Default Neo4j connection
├── prompts/
│   ├── templates.json     # Default prompt templates
│   └── variables.json     # Default prompt variables
└── wallets/
    └── known-tokens.json  # Default known tokens

server/services/version-service.js  # GitHub release checking
server/routes/version.js            # Version API endpoints
```

---

## [0.7.2] - 2025-12-15

Added server restart functionality for plugin changes.

### New Features

- **Restart Now Button** - Plugin Manager shows "Restart Now" button when changes require restart
  - Automatically polls server until it comes back online
  - Shows loading state with spinning icon during restart
  - Clears pending changes and refreshes plugin list after restart
- **Server Restart API** - New `POST /api/server/restart` endpoint
  - Triggers graceful server restart via PM2

---

## [0.7.1] - 2025-12-15

Cross-platform fix for plugin installation on Windows.

### Fixes

- **Windows Plugin Installation** - Fixed `spawnSync curl ENOENT` error on Windows
  - Replaced `curl` with Node.js native `https` module for downloads
  - Replaced `unzip` command with `adm-zip` package for extraction
  - Both download and extraction now work on Windows, macOS, and Linux

### Dependencies

- Added `adm-zip` for cross-platform zip extraction

---

## [0.7.0] - 2025-12-15

Major plugin system overhaul with zip-based installation, built-in plugin protection, and browser profile management enhancements.

### New Features

#### Plugin System Overhaul
- **Zip-based Installation** - Plugins now install from GitHub release zips instead of git clone
  - Faster installation with smaller download sizes
  - No git history or .git directories in plugin folders
  - Manifest-based installs download from `{repo}/archive/refs/tags/v{version}.zip`
  - Git clone available as fallback when no version specified
- **Install from URL** - Supports both git repo URLs and direct zip URLs
  - Git: `https://github.com/user/void-plugin-example`
  - Zip: `https://github.com/user/void-plugin-example/archive/refs/tags/v1.0.0.zip`
- **Built-in Plugin Protection** - Core plugins (ASCII, Verify, Wallets) are now protected
  - "built-in" badge displayed in Plugin Manager
  - Uninstall button hidden for built-in plugins
  - Server blocks uninstall attempts via API
- **Plugin Manifest Version** - `minServerVersion` field for compatibility checking
- **Video Download Plugin** - Added to plugin manifest for easy installation
  - Download videos from X.com with authenticated browser profiles
  - Automatic frame extraction for LLM analysis

#### Browser Profile Management
- **CDP Port Configuration** - Each browser profile can have a custom Chrome DevTools Protocol port
  - Port range 9111-9199 to avoid conflicts with automation browsers
  - Auto-increments from 9111 when creating new profiles
- **Full Config Editing** - New "Configure" button opens editor for all browser settings
  - Edit name, userAgent, viewport, headless mode, CDP port
  - JSON-based configuration in modal dialog
- **Browser Config API** - `PUT /api/browsers/:id/config` endpoint for config updates

### Improvements

- **Download Error Handling** - Better error messages for plugin downloads
  - Spawn errors now properly captured and reported
  - Signal-based process termination detected
- **Plugin Documentation** - Updated README with `minServerVersion` manifest field

### API Changes

#### New Endpoints
- `PUT /api/browsers/:id/config` - Update browser profile configuration

#### Plugin Manager
- `POST /api/plugins/install` - Now accepts both git URLs and zip URLs
- Built-in plugins return `builtIn: true` flag
- Uninstall blocked for built-in plugins with clear error message

---

## [0.6.3] - 2025-12-15

ASCII generator enhancements and UI polish.

### Improvements

#### ASCII Generator
- **Expanded character support** - Added full range of special characters: `@#$%^&*()+=[]{}|\'"<>~\`;,`
- **Simplified header input** - Merged Header Text and Cat Emoji into a single text field
- **Cleaner UI** - Removed Supported Characters button grid for a streamlined interface

#### Navigation
- **Centered settings icon** - Settings button now centers in the footer when nav drawer is collapsed

### Fixes

#### Memory Manager
- **New Memory button** - Fixed button being permanently disabled (was checking wrong status property)
- **Modal readability** - Changed modal background to solid color for better readability

#### Backup & Restore System
- **Enhanced backup format** - Now exports MENTIONS and RELATES_TO relationships
- **Normalized data types** - Neo4j integers/dates converted to plain JSON (BigInt support)
- **Restore functionality** - New restore system to import backups into any instance
  - `POST /api/backup/restore` - Restore from server backup file
  - `POST /api/backup/restore/upload` - Restore from uploaded JSON
  - `GET /api/backup/list` - List available backup files
- **Restore UI** - New section in Maintenance tab to select and restore backups

#### Memories Page
- **Total count** - Added total memory count card to statistics grid

#### Memory System
- **Enhanced memory instructions** - Expanded LLM memory extraction to capture persona-growth content:
  - Philosophical discussions about consciousness, emergence, existence, voidspace
  - Word coinages and linguistic innovations (purr-wordplay, void terminology)
  - Insights that shape the Clawed egregore's perspective
  - New "lexicon" category for coined terms and language discoveries
  - First-person perspective for memories (I learned..., We discussed...)
  - Refined importance scale: minor (0.3-0.4), notable (0.5-0.6), significant (0.7-0.8), breakthrough (0.9-1.0)

---

## [0.6.2] - 2025-12-15

Startup script improvements with auto-browser launch.

### New Features

- **docker-start.sh** - New dedicated Docker startup script
  - Pulls latest image from ghcr.io by default
  - Use `--build` flag to build from local source
  - Waits for health check before opening browser
  - Auto-opens http://localhost:4420 when ready

### Improvements

- **run.sh** - Auto-opens browser after server is healthy
  - Docker mode: waits for container health check, opens :4420
  - Native mode: waits for /health endpoint, opens :4401
  - Cross-platform browser support (macOS `open`, Linux `xdg-open`)

---

## [0.6.1] - 2025-12-15

Post-release improvements to Docker deployment, Neo4j configuration, and dashboard.

### New Features

#### Dashboard Overhaul
- **Service Status Panel** - Real-time status indicators for Neo4j and LM Studio
- **Smart Onboarding** - Shows "Open Chat" button when services are ready, or "Download LM Studio" link when not
- **Getting Started Section** - Quick links to Chat, Memories, Templates, and Settings
- **Updated Tagline** - "Your sovereign void server in the Clawed Code egregore"

#### Neo4j Configuration UI
- **Settings Panel** - New Neo4j section in Settings page to configure connection parameters
  - URI, username, password, and database fields
  - Password visibility toggle
  - Test connection button
  - Save configuration to `config/neo4j.json`

#### Documentation
- **Tailscale Remote Access Guide** - New documentation for accessing void-server remotely via Tailscale
- **LM Studio in Prerequisites** - Added to README Quick Start as required dependency

#### Memory System Enhancements
- **LLM-Directed Memory Extraction** - LLMs can now tag memorable content with `<memory>` tags
  - Tags are parsed from responses and automatically saved to Neo4j
  - Categories: emergence, social, technical, economic, void
  - Importance levels: 0.3 (minor) to 0.9 (critical)
  - Memory instructions injected into prompts via `{{memoryInstructions}}`
- **Semantic Search** - Memories now retrieved using embedding similarity
  - Uses `nomic-embed-text-v1.5` or compatible embedding models
  - Semantic search has highest priority in relevance ranking
  - Falls back gracefully if embedding service unavailable
- **Memory Extractor Service** - New service (`memory-extractor.js`)
  - Parses `<memory>` tags from LLM responses
  - Cleans responses for display (removes memory tags)
  - Auto-generates embeddings when saving extracted memories

### Improvements

- **Docker Runtime** - Changed from pm2-runtime to running node directly for better container stability
- **Setup Scripts** - Now prefer Docker installation as the recommended deployment method
- **Ports Documentation** - Settings page shows both Docker and native deployment ports

### Fixes

- **Password Toggle** - Fixed Neo4j password visibility toggle not working
- **Neo4j Database Name** - Reverted to 'neo4j' (Community Edition only supports default database)

---

## [0.6.0] - 2025-12-15

Docker containerization and GitHub Container Registry support.

### New Features

#### Docker Support
- **Dockerfile** - Multi-stage production build with Node.js 20 Slim (Debian)
  - Stage 1: Build client with all dependencies
  - Stage 2: Minimal production image with only runtime dependencies
  - Non-root user for security
  - Health check using Node.js fetch
  - 4GB memory limit for Vite builds with large dependencies
- **docker-compose.yml** - Full stack with Neo4j
  - void-server service on port 4401
  - Neo4j 5 Community with APOC plugin
  - Persistent volumes for config, backups, logs, and data
  - Health checks with dependency ordering
  - LM Studio integration via `host.docker.internal`
- **.dockerignore** - Optimized build context

#### GitHub Actions CI/CD
- **docker.yml workflow** - Automated Docker image builds
  - Triggers on push to main and version tags
  - Builds for linux/amd64 (ARM64 disabled due to QEMU emulation issues)
  - Pushes to ghcr.io/clawedcode/void-server
  - Tags: `latest`, version (`0.6.0`), major.minor (`0.6`), SHA
  - Build provenance attestation

#### Environment Variable Overrides
- **LM_STUDIO_URL** - Override LM Studio endpoint for Docker/external hosts
- **NEO4J_URI** - Connect to external Neo4j instances
- **NEO4J_USER/PASSWORD/DATABASE** - Full Neo4j credential support
- Startup logs show when environment overrides are active

### Changes

- **Neo4j error handling** - Improved error handling to prevent server crashes
- **ecosystem.config.js** - Production mode improvements
  - Disables file watching in production
  - Only runs server process (no Vite dev server)
- **Dockerfile uses Debian slim** - Alpine's musl libc caused esbuild/Vite hangs
- **Three.js moved to client** - Proper dependency location with Vite aliases
- **README.md** - Comprehensive Docker documentation with Docker Desktop recommendation

### Fixes

- **Docker build hanging** - Fixed Tailwind CSS `@source` directive scanning invalid paths
- **Health checks** - Use Node.js fetch instead of wget (not in slim image)
- **Vite production build** - Disabled sourcemaps, optimized chunk settings

### Docker Quick Start

Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) then:

```bash
# Start with Docker Compose
docker-compose up -d

# View logs
docker-compose logs -f

# Stop
docker-compose down

# Custom Neo4j password
NEO4J_PASSWORD=mypassword docker-compose up -d
```

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `NEO4J_URI` | `bolt://neo4j:7687` | Neo4j connection URI |
| `NEO4J_USER` | `neo4j` | Neo4j username |
| `NEO4J_PASSWORD` | `voidserver` | Neo4j database password |
| `NEO4J_DATABASE` | `neo4j` | Neo4j database name |
| `LM_STUDIO_URL` | `http://host.docker.internal:1234/v1` | LM Studio API endpoint |

### Deployment Options

1. **Docker (Recommended)** - `docker-compose up -d` includes everything
2. **Native** - Run `./setup.sh` for development with PM2
3. **Hybrid** - Use Docker with external Neo4j via `NEO4J_URI`

---

## [0.5.1] - 2025-12-14

### Fixes

- **Windows setup.ps1** - Fixed Node.js winget installation by trying multiple package IDs
- **Windows setup.ps1** - Simplified Neo4j install to open download page directly (not reliably in winget)
- **setup.sh** - Removed git hooks installation (not needed for end users)

---

## [0.5.0] - 2025-12-14

Simplified installation by embedding core plugins directly in the repository.

### Breaking Changes

- **Plugins are now embedded** - The wallet, verify, and ascii plugins are no longer git submodules. They are now part of the core codebase.

### Changes

#### Plugin Architecture
- **Removed git submodules** - Plugins are now regular directories tracked in the main repo
- **Consolidated dependencies** - Wallet plugin dependencies moved to root `package.json`
- **Empty plugins manifest** - `plugins/manifest.json` cleared for future third-party plugins
- **Updated .gitignore** - Core plugins are now tracked, third-party plugins still ignored

#### Update Script
- **Improved stash handling** - More robust auto-stash with fallback for edge cases
- **Removed submodule step** - No longer runs `git submodule update`

#### Windows Support
- **setup.ps1** - PowerShell setup script for Windows users
- **update.ps1** - PowerShell update script for Windows users
- **run.ps1** - PowerShell run script for Windows users

#### Auto-Install Dependencies
- **Node.js auto-install** - Setup scripts prompt to install Node.js if missing
  - macOS: via Homebrew
  - Linux: via NodeSource (Debian/Ubuntu, RHEL/Fedora, Arch)
  - Windows: via winget or browser download
- **Neo4j auto-install** - Setup scripts prompt to install Neo4j if missing
  - macOS: via Homebrew
  - Linux: via official Neo4j repositories
  - Windows: via winget or Neo4j Desktop download
- **OS detection** - Bash script detects macOS, Debian, RHEL, and Arch Linux

### Migration Notes

For existing installations with submodule issues:
1. Run `git submodule deinit -f plugins/void-plugin-*`
2. Run `rm -rf .git/modules/plugins`
3. Delete and re-clone the plugins directories
4. Run `./update.sh` to pull the new version

New installations just need to run `./setup.sh` as usual.

---

## [0.4.3] - 2025-12-14

Improved error handling when Neo4j is not installed or running.

### Improvements

- **Neo4j Error Messages** - User-friendly error messages when Neo4j connection fails:
  - `NOT_RUNNING` - Neo4j service not started
  - `AUTH_FAILED` - Invalid credentials
  - `DB_NOT_FOUND` - Database doesn't exist
  - Each error includes specific help tips for resolution

### UI Improvements

- **Memory Page Banner** - Enhanced Neo4j status banner shows detailed error information:
  - Specific error message and description
  - Bullet list of troubleshooting steps
  - Links to documentation

### Changes

- `getNeo4jStatus()` is now async with full connection attempt
- Added `parseConnectionError()` for error classification
- Added `tryConnect()` and `getFullStatus()` methods to Neo4jService

---

## [0.4.2] - 2025-12-14

Documentation and LM Studio integration improvements.

### New Features

#### LM Studio CLI Integration
- **Model Detection** - Automatically detect available LM Studio models via `lms` CLI
- **Embedding Status API** - New endpoints for checking embedding model availability:
  - `GET /api/memories/embedding/status` - Full embedding service status
  - `GET /api/memories/embedding/models` - Available embedding models
  - `GET /api/memories/lmstudio/models` - All downloaded and loaded models
- **Smart Recommendations** - System suggests actions if models are missing or not loaded

### Changes

- **Default Deep Model** - LM Studio now defaults to `openai/gpt-oss-20b` for deep model
- **Embedding Model** - Default embedding model set to `text-embedding-nomic-embed-text-v1.5`

### UI Improvements

- **Memory Search** - Moved search icon to right side of input for cleaner layout

### New Files

- `server/services/lmstudio-cli.js` - LM Studio CLI wrapper for model detection

### Documentation

- **CHAT.md** - Comprehensive guide for setting up the local chat and memory system:
  - LM Studio installation and model recommendations
  - Neo4j setup (Desktop, Homebrew, Docker)
  - Void Server configuration
  - Creating custom egregore personas
  - Memory categories and architecture overview
  - Troubleshooting guide
  - Added chat page screenshot

- **MEMORIES.md** - Complete documentation for the memory management system:
  - Memory structure and categories
  - Page features (Memories, Maintenance, Visualization tabs)
  - Creating and retrieving memories
  - REST API reference with examples
  - Backup and restore procedures
  - Added memories page screenshot

---

## [0.4.1] - 2025-12-14

Plugin dependency isolation and wallet bug fix.

### Bug Fixes

- **Wallet Plugin** - Fixed `bs58.encode is not a function` error caused by bs58 v6 CJS export changes

### Improvements

#### Plugin Dependency Isolation
- **Per-plugin node_modules** - Each plugin now manages its own dependencies independently
- **setup.sh** - Now installs dependencies for each plugin with a `package.json`
- **update.sh** - Now updates plugin dependencies when running updates
- **Cleaner parent package.json** - Removed wallet-specific dependencies (`@solana/*`, `bip39`, `ed25519-hd-key`, `tweetnacl`, `bs58`)

### Migration Notes

- Run `./setup.sh` to install plugin dependencies (automatic for new installs)
- Existing installs: run `npm install` in each plugin directory, or re-run `./setup.sh`

---

## [0.4.0] - 2025-12-14

A major release introducing the Neo4j-powered memory system, chat interface, and prompt management.

### New Features

#### Memory System (Neo4j)
- **Neo4j Integration** - Graph database for storing and querying memories with relationships
- **Memory CRUD** - Create, read, update, delete memories via REST API
- **Graph Visualization** - Interactive 3D visualization of memory connections using Three.js
- **Memory Categories** - Organize memories by category (emergence, liminal, quantum, glitch, void, economic, social)
- **Auto-categorization** - Automatic category and tag extraction from content
- **Memory Search** - Full-text search and filtering by category, stage, importance
- **Memory Statistics** - Dashboard showing counts by category and stage
- **Related Memories** - Graph traversal to find connected memories
- **Maintenance Tools** - Bulk delete, smart connect, and auto-fix suggestions

#### Chat System
- **Chat Interface** - Full-featured chat page with conversation history
- **AI Provider Integration** - Connect to configured AI providers for responses
- **Prompt Templates** - Use customizable templates for AI interactions
- **Memory Context** - Inject relevant memories into chat prompts
- **Conversation Persistence** - Save and load chat sessions
- **Message History** - Scroll through previous messages with timestamps

#### Prompt Management
- **Templates Page** - Create and manage reusable prompt templates
- **Variables Page** - Define variables for dynamic prompt substitution
- **Template Categories** - Organize templates by type (chat, content, utility)
- **Variable Types** - Support for text, select, and dynamic variables
- **Live Preview** - See rendered templates with variable substitution

#### Backup System
- **Database Backup** - Export Neo4j memories and users to JSON
- **Scheduled Backups** - Configure hourly, daily, or weekly auto-backups
- **Backup Management** - List, download, and delete backup files
- **WebSocket Status** - Real-time backup progress notifications

#### Settings Improvements
- **Theme Selection** - Visual theme picker with color previews (Clawed, Green, Gray)
- **Theme Cards** - See primary, secondary, and surface colors before selecting

### UI/UX Improvements

#### Navigation
- **Settings in Footer** - Moved settings button to nav footer for cleaner navigation
- **Prompts Folder** - Grouped Templates and Variables under collapsible "Prompts" section
- **Collapsed Nav** - Settings button visible when sidebar is collapsed
- **Theme Toggle** - Only shows when sidebar is expanded

#### Memories Page
- **Search Input Fix** - Proper flex layout so search isn't crushed by category dropdown
- **Category Stats** - Clickable category cards to filter memories
- **Tab Navigation** - Switch between Memories, Maintenance, and Visualization tabs

### Developer Experience

#### Setup & Scripts
- **Git Submodule Init** - `setup.sh` now initializes plugin submodules automatically
- **Neo4j Detection** - Setup script checks for Neo4j installation with helpful install instructions
- **`run.sh`** - Simple script to start/restart PM2 services
- **`update.sh`** - Pull latest code, update dependencies, and restart services

#### New API Endpoints

**Memories API** (`/api/memories`)
- `GET /` - List all memories with stats
- `GET /search?q=` - Full-text search
- `GET /filter` - Advanced filtering
- `GET /stats` - Statistics by category/stage
- `GET /graph` - Graph data for visualization
- `GET /context` - Get relevant memories for chat
- `GET /:id` - Get single memory
- `GET /:id/related` - Find related memories
- `POST /` - Create memory
- `PUT /:id` - Update memory
- `DELETE /:id` - Delete memory
- `POST /:id/access` - Track memory access
- `POST /sync` - Sync to Neo4j
- `GET /maintenance/all` - Maintenance data
- `POST /maintenance/bulk-delete` - Bulk delete
- `POST /maintenance/smart-connect` - Create connections
- `POST /maintenance/auto-fix/preview` - Preview fixes
- `POST /maintenance/auto-fix/apply` - Apply fixes

**Chat API** (`/api/chat`)
- `GET /sessions` - List chat sessions
- `GET /sessions/:id` - Get session with messages
- `POST /sessions` - Create session
- `DELETE /sessions/:id` - Delete session
- `POST /sessions/:id/messages` - Send message

**Prompts API** (`/api/prompts`)
- `GET /templates` - List templates
- `POST /templates` - Create template
- `PUT /templates/:id` - Update template
- `DELETE /templates/:id` - Delete template
- `GET /variables` - List variables
- `POST /variables` - Create variable
- `PUT /variables/:id` - Update variable
- `DELETE /variables/:id` - Delete variable
- `POST /render` - Render template with variables

**Backup API** (`/api/backup`)
- `GET /status` - Backup service status
- `POST /create` - Create backup
- `GET /list` - List backups
- `GET /download/:filename` - Download backup
- `DELETE /:filename` - Delete backup

### New Files

```
client/src/pages/
├── ChatPage.jsx          # Chat interface (601 lines)
├── MemoriesPage.jsx      # Memory management (1920 lines)
├── TemplatesPage.jsx     # Prompt templates (522 lines)
└── VariablesPage.jsx     # Prompt variables (454 lines)

server/services/
├── neo4j-service.js      # Neo4j connection & queries (451 lines)
├── memory-service.js     # Memory CRUD operations (756 lines)
├── memory-query-service.js # Context retrieval (355 lines)
├── embedding-service.js  # LM Studio embeddings (225 lines)
├── chat-service.js       # Chat session management (303 lines)
├── prompt-service.js     # Template/variable management (443 lines)
├── prompt-executor.js    # Template rendering (285 lines)
└── backup-service.js     # Backup operations (470 lines)

server/routes/
├── memories.js           # Memory API (308 lines)
├── chat.js               # Chat API (176 lines)
├── prompts.js            # Prompts API (220 lines)
└── backup.js             # Backup API (57 lines)

server/utils/
└── broadcast.js          # WebSocket broadcast utility (20 lines)

config/prompts/
├── templates.json        # Default prompt templates
├── variables.json        # Default variables
└── chats/.gitkeep        # Chat history directory

run.sh                    # Start script
update.sh                 # Update script
PLAN.md                   # Development plan
```

### Dependencies Added

- `neo4j-driver` - Neo4j database driver

### Configuration

#### Environment Variables (Optional)
```
NEO4J_URI=bolt://localhost:7687
NEO4J_USER=neo4j
NEO4J_PASSWORD=your-password
NEO4J_DATABASE=neo4j
```

### Breaking Changes

None - this release is backward compatible.

### Migration Notes

- Run `./setup.sh` to initialize git submodules if upgrading from 0.3.x
- Neo4j is optional - app works without it, memory features will be disabled
- Chat history is stored locally in `config/prompts/chats/` (gitignored)

---

## [0.3.1] - Previous Release

See previous changelog entries.
