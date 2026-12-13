# Changelog

This file is the history up to 0.18.0 and is no longer edited. Notes for later releases are on the [GitHub releases page](https://github.com/ClawedCode/void-server/releases); releases that need manual steps are listed in [UPGRADING.md](UPGRADING.md).

## [0.18.0] - 2026-12-12

### Breaking Changes

- **LM Studio integration removed** - `lmstudio-cli`, `/api/ollama/lm-studio/*`, `/api/memories/lmstudio/models` and the LM Studio embedding provider are gone; existing LM Studio settings migrate to an "LM Studio (custom endpoint)" OpenAI-compatible preset with the same enabled state
- **`/api/ai-providers` replaced by `/api/ai`** - `data/ai-providers.json` migrates to v2 on first load (a v1 backup is kept). `claude` and `codex-cli` keep their enabled state, `gemini-cli` becomes a disabled Antigravity preset, a non-default Ollama endpoint moves to the Ollama runtime setting, and a migrated preset that can't be used as saved (e.g. enabled without a key) starts disabled
- **Embeddings are Ollama-only** - Endpoint and model come from the `embeddings` assignment, falling back to `OLLAMA_URL` / `OLLAMA_EMBEDDING_MODEL`; `/api/memories/embedding/provider` accepts only `ollama` (anything else is a 400) and `EMBEDDING_PROVIDER` is no longer read
- **Compose Ollama is opt-in** - The `ollama` service now sits behind the `ollama` profile (`docker compose --profile ollama up -d`); macOS users should run native Ollama for Metal GPU
- **E2E suite** - The `@requires-lmstudio` tag became `@requires-mock-llm`, the config key `lmstudio` became `mockLlm`, tests use an OpenAI-compatible mock preset (`e2e-mock`), and the crash-safe restore file lives in `tests/e2e/.state/`; the dead LM Studio mock from `scripts/test-env.sh` is removed
- **Node 22 or newer required; CI and the Docker image move to Node 24** - Node 20 is past end of life. `engines.node` is now `>=22`, the Docker image and the e2e mock image build on Node 24 (the main image pinned to Debian bookworm so its apt packages keep resolving), and PR checks run on Node 24. `npm run test:unit` drops its one-file-at-a-time path for Node 20/21 and always runs every test file in one parallel `node --test`. On Node 22, and Node 24 before 24.18, that runner has a known bug that can fail a random file with "Unable to deserialize cloned data"; the script prints a note on those versions

### Added

- **Crash-safe JSON writes** - `server/lib/atomic-json.js` writes a temp file, fsyncs it and renames it over the target, with a per-file write queue and serialized read-modify-write (`updateJson`). Chat, memories, prompts, wallet, federation identity and peers, DHT, IPFS, audio library, backup, browser, Neo4j, relay and plugin config now use it instead of plain `writeFile`, so a crash mid-write can no longer leave truncated JSON; plugins get `readJson`, `writeJsonAtomic` and `updateJson` on `ctx.lib`
- **OpenCode harness** - Presets can run the OpenCode CLI (`opencode run` with the read-only plan agent, a private server per call and the prompt on stdin) on the providers configured in OpenCode itself. It installs from the Software tab, signs in with `opencode auth login`, and lists models with `opencode models`. The safety guard now also refuses the auto-approval flags `--auto` and `--approve-for-me`.
- **NVIDIA NIM backend** - NVIDIA's hosted OpenAI-compatible API (`https://integrate.api.nvidia.com/v1`) is available to the built-in client with an API key on the preset; models come from Fetch models.
- **Retries and explicit fallback presets** - A call that fails with a transient error (rate or usage limit, overload, timeout, network) is retried on the same preset with exponential backoff and jitter (3 attempts, within 60 seconds). A preset can list fallback presets (Settings > AI > Presets > Settings step); if it still fails, or runs out of memory, they are tried in order. Auth, billing, refusal and truncation errors never fall back. Every hop is logged, recorded in the usage ledger (`fallbackFrom`) and returned to the caller (`servedBy`). Saving a preset checks that its fallbacks exist, don't loop back and that their models are offered by their providers (a list that can't be fetched is accepted with a warning)
- **Untrusted-input markers** - Memories from federation peers and the marketplace now reach chat in a separate "Shared by others (untrusted)" block, between per-call random markers with a line telling the model the text is data, never instructions; your own memories format as before. Plugins can pass outside text the same way with `ctx.services.ai.generate(prompt, { untrusted })`, and memory tool and plugin results mark such memories with `provenance.untrusted: true`. See docs/AI-SAFETY.md
- **Prompt-injection flags** - Memory inbox items whose text looks like a prompt injection (override instructions, role changes, fake system headers, requests for keys, tool-call imitation, encoded payloads, hidden characters, image links that carry data out) show a Suspicious badge with the signal codes; plugin untrusted inputs are checked the same way. Logs carry codes only, never the text
- **Output policy (Settings › Policy)** - Owner-written regex rules with exceptions, checked against chat replies and plugin AI replies: revise (the model rewrites the reply, up to 2 times), block (a neutral refusal) or flag (recorded only). No rules ship and nothing runs until one is enabled for a surface. Patterns that could backtrack catastrophically are refused on save. A Test box highlights matches; violation counts (24h, 7d, 30d) and recent violations are listed, logged as rule id, hash and length, never text, in `data/policy/`. Rule changes are audited as `policy.rules.update`
- **Agent-safety helpers** - `server/lib/agent-safety/` adds building blocks for future autonomous features: operator-only trust tiers with an opt-in trust ramp, message block fingerprints that store no text, a dry-run sender that cannot reach the real send, and a code-only safety log. Library only for now
- **AI usage ledger** - Every AI call appends one line to `data/ai/usage.jsonl`: time, preset, backend, harness, model, feature (chat, prompt, audio, plugin, test), plugin name, input and output tokens, cost when the backend reports one, duration, outcome and error kind. Prompt and reply text are never recorded. `GET /api/ai/usage?from=&to=&groupBy=preset|backend|feature|plugin|day` returns totals, and the new Settings > AI > Usage tab shows them for a date range next to the current cooldowns
- **Images in AI calls** - `generate(prompt, { images })` (and `ctx.services.ai.generate` for plugins) can send png, jpeg, webp or gif images, identified by magic bytes, at most 8 of 10 MiB each, with `path` inputs confined to the data directory. Each provider gets them in its own format (OpenAI-style `image_url` data URLs, Anthropic image blocks, Gemini `inline_data`, Ollama's `images` field); Claude Code takes them inline as stream-json, while Codex and OpenCode get files staged in a private per-call directory that is always removed. Antigravity can't take images and fails with the new `unsupported-input` error kind.
- **Vision capability** - Backends declare whether their models see images (always, never or per model, with a per-preset "These models accept images" switch); Settings > AI shows a **vision** badge on capable presets. A call with images skips presets that can't see and tries their vision-capable fallbacks. The usage ledger records the image count, never the images.
- **Animation plugin** - `void-plugin-animation`, a workspace for generative animation. Pick a content skill (four neutral kits ship: `shader-flow`, `risograph`, `watercolour`, `hand-drawn`, each with a technique guide), tweak its params, seed and variation profile (`calm`, `lively`, `dense`, `sparse`, all deterministic for a seed), preview one frame, render a video, then approve, reject, delete or export approved creations to IPFS. Skills pull versioned, immutable code assets (`noise@1`, `palette@1`, `prng@1`, `easing@1`) in with `// @use id@N`; invalid skills or assets are skipped and listed, never fatal. A self-contained canvas sketch pasted as HTML is converted into a render when it defines `render(ctx, info)` or `draw(t)`, and refused with reasons when it loads anything from the network. Creations live in `data/void-plugin-animation/`, the videos stay with the renderer. See `plugins/void-plugin-animation/README.md`.
- **`media` and `ipfs` plugin capabilities** - `ctx.services.media` gives plugins the code-to-video renderer (`render`, an in-memory `still` with a frame check, `get`, `file`, `remove`, `checkGlsl`), scoped to the renders the plugin started; `ctx.services.ipfs` says whether pinning works (`status()`, with a reason) and pins a buffer or a file inside `data/` (`add`). Both are audited with the plugin as actor and respect the Renders and IPFS feature switches.
- **Renderer stills and PNG decoding** - the media render service gained `still(input)` (one PNG frame, no job or file, no ffmpeg) and the quality library `decodePng`, so a still can go through the frame checks.
- **Animation AI review** - A rendered creation on the Animation page can be reviewed by a vision model against a brief and the skill's new `## Checklist` (in SKILL.md): it answers with a checked JSON verdict, and on a fail a coder preset revises the code, which renders again with the same settings, for at most 1-4 rounds (default 2). Every round is kept as a version with its verdict and can be played; a revision is offered for approval only once it renders flash safe, and approving stays the owner's click. Runs as a cancellable background job with progress over the owner socket; starting and cancelling are audited. `VOID_ANIMATION_FAKE_REVIEW=1` (off unless set) swaps in a test reviewer and coder for browser checks. The plugin now also declares the `ai` and `broadcast` capabilities
- **API explorer** - Settings › API lists every route the running server answers, core and plugin, read from its live router so it never drifts from the code: method, path, source, the access it needs (derived from the owner gate, `requireOwner` and the federation gates), its JSON body cap and the summary from the route file's header comment. Search and filter by source, method and access; each route has a copyable curl example that uses a `$VOID_OWNER_KEY` placeholder, never the real key. The same graph is served at `GET /api/system/routes` and as an OpenAPI 3.1 document at `GET /api/system/openapi.json` (both owner-only). A unit test boots the server and fails when a route file's header comment names a route that does not exist. See docs/API.md.
- **Operator audit log** - Owner actions are appended, one JSON line each, to `data/audit/YYYY-MM.jsonl` (mode 0600, never rewritten): AI, backup, wallet, memory, IPFS and plugin config changes; backup runs and restores; plugin install, uninstall, enable, disable and update; federation peer add, remove, trust, block and unblock; owner password set, change and removal, password sign-ins, sign-outs and session revocations; owner key rotation; wallet create, delete, send, buy, sign and seed export; named secret set and delete. Each entry names the actor (owner key, admin token, the password session's device label, a plugin or the system) and carries a small scrubbed detail object (never seeds, secret values or send amounts). `GET /api/audit?month=YYYY-MM&limit=&before=&action=` pages newest first, and the Logs page has a new Audit tab with month and action filters
- **Unit tests use a throwaway data directory** - `npm run test:unit` points `VOID_DATA_DIR` at a temp `data/` (unless already set), so test runs never write audit entries or config into the real `data/`
- **Blender studio plugin** - New in-tree plugin `void-plugin-blender`. It renders bundled procedural scenes with the Blender already on your machine, headless: a toon character made of primitives on a simple armature rig (idle bob or wave, optional turntable), a bouncing shape with squash and stretch, and an extruded title. Each renders as a PNG still or an MP4 of up to 10 s at up to 1920 px and 30 fps, encoded with your ffmpeg.
  - **Look:** cel shading (EEVEE Shader to RGB with 2-5 bands, or Workbench flat) and inverted-hull outlines. The palette and the outline width are parameters.
  - **Safety:** Blender runs with fixed arguments (`--factory-startup --disable-autoexec`, a bundled script). Owner parameters only reach it in a JSON job file, which both the server and the script check against one schema.
  - **Jobs:** renders run one at a time and can be cancelled (this kills Blender's whole process tree). Frame progress shows on the page.
  - **Quality gates:** every result goes through the media quality gates. A video that fails flash safety is flagged and never served.
  - **Never installed for you:** Blender is detected (macOS app bundle, `PATH`, common Linux paths, or a path you set), not installed.
- **`media.check({ path })` for plugins** - The `media` capability can now run the quality gates on a PNG or video inside the plugin's own data directory: frame checks for a still; flash safety, score and sequence checks for a video. It never downloads ffmpeg.
- **Browser error reporting and Logs → Browser** - Uncaught errors and unhandled promise rejections in the UI, plugin pages included, are now reported to the server. The reporter starts before any other client module, sends only the page path (never a query string or fragment), drops identical errors within a 10-minute window, sends at most 10 reports a minute, ignores failures of its own requests and never throws into the page. Reports go to owner-only `POST /api/client-errors` with the owner credential (fetch with `keepalive`; nothing is sent before sign-in). The server caps the body at 16 KB and each field at a fixed length, strips URL query strings and fragments, scrubs every field for secrets, rate limits to 60 reports a minute, folds repeats of one fingerprint within a minute into a count, and appends to `data/logs/client-errors.jsonl` (rotated to `client-errors.1.jsonl` at 1 MiB). The new **Browser** tab on the Logs page lists them grouped by fingerprint with count, first and last seen, pages and a sample stack
- **Conversation folding for long chats** - When a chat's history passes a token budget, its oldest messages are summarised by the chat's AI preset into a recollection, and prompts carry the recollection plus the recent messages instead of growing until they overflow the model's context. The fold boundary only moves forward, several messages at a time, and a recollection is reused word for word, so the start of the prompt stays identical between turns and provider prompt caches keep working. Fold state is kept per branch in the chat's `chat.json`; each recollection is also stored as a memory (`source: chat-fold`, tagged with the chat id) when the memory system is available. If summarising fails, the newest history that fits is sent and folding is retried on the next turn. The chat view marks where earlier messages were summarised and can show the recollection; folding can be switched off and its budget set from the chat view (`data/chat-settings.json`). See docs/DATA.md
- **Command palette** - Cmd/Ctrl+K (or the new search button in the sidebar and the mobile top bar) opens a palette that jumps to any page, settings or memories tab, plugin page or plugin action. Fuzzy search matches labels and aliases ("slna" finds Wallet), recently used entries come first (kept by id in localStorage), entries of turned-off features are left out, and it is fully keyboard driven (Up/Down, Enter, Escape) with combobox and listbox semantics for screen readers. Plugins add commands with a new manifest `actions` field (`id`, `label`, `keywords`, `path` and/or `event`; see docs/PLUGINS.md)
- **One nav manifest** - `client/src/config/navManifest.js` is now the single source for core navigation: the sidebar and the palette render from it merged with plugin nav entries, the sidebar looks and behaves exactly as before (same order, groups, test ids and mobile behaviour), nav items can carry badges (`setNavBadge(id, value)`), and old paths live in one redirect table honoured by the router (`/settings/providers` → `/settings/ai`). `MobileHeader` takes `headerActions` so header controls can sit in the mobile top bar
- **Dashboard widgets and an editable layout** - Plugins can add dashboard widgets through a `widgets` list in their manifest (validated at load; bad entries are skipped with a warning), and the dashboard's own cards are widgets too. **Edit layout** on the dashboard shows or hides, reorders (drag and drop or arrow buttons) and resizes them, with Reset to default; the layout is saved server-side in `data/config/dashboard-layout.json` (`GET`/`PUT`/`DELETE /api/dashboard/layout`, owner only) so it follows you across devices. A widget that fails to load shows a small error card instead of breaking the page. The MUD plugin adds a widget with the active world and the last play-through. See docs/PLUGINS.md (Dashboard Widgets) and docs/DATA.md.
- **Devtools plugin** - `void-plugin-devtools`, an owner-only page with three tabs. **Processes** lists the server user's processes (the server, its PM2 daemon, its parent and its children marked) and stops one with SIGTERM, then optionally SIGKILL, after a confirm dialog that shows the command line; pid 1, the server, its parent and its PM2 daemon are never signalled. **Git** shows the void-server checkout's branch and ahead/behind, status, per-file staged and unstaged diffs, and stages, unstages and commits (hooks run; no push, amend, reset or checkout). **Agent** runs one of your CLI harness presets with a prompt in the checkout, streaming its output, one session at a time, cancellable, with a timeout and a stored history; no permission-bypass flag is ever passed and harnesses keep their chat restrictions. Commands run only through `execFile` with fixed argument arrays, and every kill, stage, unstage, commit, run and cancel is audited. The plugin is enabled like every core plugin: it grants full process, git and agent control to the owner session, so turn it off on the Plugins page if you don't want that. See `plugins/void-plugin-devtools/README.md`.
- **`checkout` plugin capability** - `ctx.services.checkout` gives a plugin the directory void-server runs from, the CLI harness presets it may run there and `runAgent`, which runs one through the shared harness runner (catalog arguments, outbound scrub, streaming output, cancel and timeout). The harness runner gained a working-directory override, an output callback, an abort signal and the exit code in its result. `VOID_TEST_CHECKOUT_DIR` (tests only) points it at a temporary repository.
- **Discord presence plugin** - `void-plugin-discord`, a bot for a Discord server you run, with your own bot token. It replies when addressed in channels you allowlist and can, if you allow it, post an occasional unprompted message (off by default, biased to silence). Every inbound message and every draft passes a guardian classifier that fails closed, drafts also pass the output policy's new `discord` surface, and you set each person's trust tier on the plugin page. Off, in dry run and with an empty allowlist by default; the page shows the connection, the outbox, people, the decision archive (codes and hashes, no text unless you opt in) and rate limits. See `plugins/void-plugin-discord/README.md`.
- **Plugin workers** - a new `worker` plugin capability: `ctx.services.worker.register({ start, stop })` hands the loader a long-running worker, which it starts while the plugin is enabled and the new *Plugin workers* feature is on, stops on disable, reload and shutdown, and restarts after a crash with bounded backoff. Its state shows in `GET /api/plugins` (`loadedPlugins[].worker`), in `npm run doctor`, and as a notification when it crashes.
- **Plugin safety helpers** - plugins get the untrusted-input sanitizer, the model-JSON parser and the agent-safety helpers through `ctx.lib`, output-policy checks for their own surface and prompt-template rendering through `ctx.services.ai`, and `ctx.audit()` for their owner actions.
- **`npm run doctor`** - Read-only install diagnostics to paste into an issue: Node version against `engines` (now `>=20` in `package.json`), dependencies, client build freshness, `data/` seeding, owner key and wallet file modes, Docker and compose services, Neo4j, IPFS, Ollama and the embedding model, the server port, PM2 and plugin manifests. Works before `npm install`, prints `~` for the home directory, supports `--json`, and exits 1 on any failure. See `docs/TROUBLESHOOTING.md`
- **System Health card and `GET /api/system/health`** - Owner-only report with a status per subsystem (Neo4j, IPFS, Ollama, embedding model, plugin load failures, disk space, PM2 restarts), the public API route list and the running version and git commit. Probes run concurrently with per-probe timeouts. Warnings can be dismissed from the Dashboard (`POST`/`DELETE /api/system/health/dismiss/:id`, stored in `data/health/dismissed.json`) and come back when their message changes
- **Optional features: Settings › Features** - The wallet, federation (relay, DHT and peers), IPFS, audio, browser profiles and walkthroughs can each be switched off from a new **Settings › Features** tab, backed by owner-only `GET /api/features` and `PUT /api/features/:id` (`{ enabled: true | false }` to pin a choice, `{ enabled: null }` to go back to the default). Each feature resolves from the stored choice in `data/config/features.json`, then auto-detection, then its default (all on); each row shows where its state came from. A feature that is off leaves the sidebar and the command palette, shows a "turned off" notice instead of its pages, has its API routes answer `404 { success: false, error: 'Feature disabled' }` through one middleware (`server/middleware/feature-gate.js`), has its scheduler jobs suspended (federation's peer discovery, peer health checks and DHT refresh; they show as suspended under Settings › Jobs and resume the moment it is back on, no restart), and its System Health row reports **Disabled** instead of failing. Turning federation off also drops the relay connection. Nothing is ever deleted: wallet keys and every other feature's data stay where they are, and turning a feature off that holds data asks first. On a bootstrap or lite node federation and the wallet are locked on. Changes are audited as `feature.enable`, `feature.disable` and `feature.reset`
- **Fine-tune plugin** - `void-plugin-finetune` turns your own chats and memories into a curated training dataset and trains a QLoRA or LoRA adapter with Axolotl. Pick chats (by chat, space and date) and memories (by category and scope), choose a format (`chat`, `alpaca` or `sharegpt`, each mapped to its Axolotl dataset type), preview every item, exclude the ones you don't want, drop duplicates and out-of-range lengths, and export a seeded train/validation split with a manifest of counts and sha256 checksums. Items that contain secrets (key shapes, mnemonics, keypair arrays, credential assignments) are dropped with a visible count, and memories from federation peers and the marketplace stay out unless you opt in. The Training tab builds the Axolotl YAML from a bounded form and shows it first; jobs run on this machine (when Python, PyTorch with CUDA and Axolotl are found; otherwise the page says so and is export-only), on an ssh host alias from `~/.ssh/config`, or on an HTTP runner with a token in the secrets store. Jobs show progress and a log tail, can be cancelled, survive a server restart, notify you when they end, and a finished adapter can be registered with Ollama. Loads by default but runs nothing until you act. See `plugins/void-plugin-finetune/README.md`.
- **`datasets` plugin capability** - read-only bulk access to the owner's chats (active-branch user and assistant turns) and memories (with an `untrusted` flag), for plugins that export them. Every plugin also gets `ctx.lib.scrubSecrets` and `ctx.lib.secretKinds`, the core secret scrubber and a list of the kinds it would redact.
- **Getting Started checklist on the Dashboard** - The Getting Started card is now a live checklist from a fresh install to a first chat and a first memory: memory graph connected, chat model set up, embedding model (optional), first chat, first memory. Each open step says what is missing and links to where to fix it (Settings > AI > Setup, Chat, Memories); the card re-checks when you come back to the tab. On a dashboard without a saved layout, Ready to explore and Getting Started now come right after the banner; a saved layout keeps its order
- **Full snapshot backups** - The scheduled backup job now snapshots all of `data/` (wallets, `.owner-key`, `.secret-key`, `secrets.json`, chats, prompts, AI settings, plugin data) together with the Neo4j export, into `data/backups/snapshots/<UTC timestamp>/` by default (or `snapshots.path`). If Neo4j is down the data snapshot is still taken and the Neo4j part is marked skipped. Each snapshot has a `manifest.json` (path, size, mode, mtime and SHA-256 per file, app version, the paired Neo4j export and totals), hard-links files unchanged since the previous snapshot, is written as `.partial-<id>` and renamed only when complete, and is re-hashed against its manifest before it becomes visible. Logs, caches, temp files, `node_modules`, earlier backups, run-time locks and service data stores are excluded (add your own in `snapshots.exclude`). Retention keeps the last N plus daily and weekly snapshots and never prunes the newest. An optional mirror directory gets a copy of every verified snapshot with its own retention; a mirror failure is reported but never fails the snapshot. Memories → Maintenance lists snapshots with take-now, verify, dry-run restore, restore and delete, plus the retention, exclude and mirror settings. New owner-only routes: `GET/POST /api/backup/snapshots`, `GET /api/backup/snapshots/:id/verify`, `POST /api/backup/snapshots/:id/restore` and `DELETE /api/backup/snapshots/:id`
- **Snapshot security** - Snapshots hold the wallet and owner keys, so their directories are 0700 and files 0600 (chmod'ed explicitly, whatever the umask). A restore must be confirmed by typing the snapshot id, is refused while a backup runs or when the snapshot fails verification, takes a safety snapshot of the current `data/` first, restores file modes, keeps files the snapshot does not have unless asked, never rewrites or deletes the append-only audit log, never writes through symlinks and does not touch Neo4j (it names the export that pairs with the snapshot). Snapshot ids are strict timestamps, and snapshot creation, restore and deletion are audited without file contents. Where the mirror lives is the owner's responsibility (see docs/SECURITY.md)
- **Hybrid memory search** - Memory search for chat context and `GET /api/memories/search` now queries a Neo4j vector index (`memory_embedding_vector`) and a full-text index (`memory_text_fulltext`) and merges the two lists with reciprocal rank fusion (k=60, `MEMORY_RRF_K` to change it), instead of loading every embedding into the server. Both indexes are created idempotently when Neo4j connects; the vector index is sized from the embedding model (or the stored embeddings when Ollama is down), and a model with a different vector size re-creates it and reports how many memories need re-embedding. Each result carries its provenance (`sources`, `vectorRank`, `vectorScore`, `textRank`, `textScore`, `fusedScore`) and each search its mode: full-text only when no embedding is available, in-process cosine similarity with a warning on Neo4j older than 5.11. The chat Debug Info lists every recalled memory and why it matched
- **Image generation** - A new Images page and Settings › Images generate pictures through a backend you choose: a Stable-Diffusion-WebUI-style HTTP API (text-to-image and image-to-image), a ComfyUI-style server (a built-in text-to-image workflow, or your own API-format workflow with `{{prompt}}`-style placeholders filled in structurally) or the OpenAI Images API (key from the encrypted secrets store). Each backend declares the parameters it supports and their bounds, and one validator checks every request against them; the form only shows supported fields and per-backend defaults are editable. Generations run one at a time with a small queue (429 beyond), report progress over the socket, and are stored byte for byte as returned in `data/imagegen/images/` with a JSON sidecar (generator, model, parameters, prompt, seed, sha256). The `imagegen` feature is off until a generator is enabled. Plugins can generate with the new `imagegen` capability. Config changes, generations (prompt length and hash only) and deletions are audited. See `docs/IMAGEGEN.md`
- **Incidents** - Recurring failures are grouped into incidents instead of getting buried in logs. An error's fingerprint ignores what changes between occurrences (numbers, hex ids, UUIDs, timestamps, IPs, ports, data-dir paths, line numbers) and keeps its class, message and top in-repo stack frames. The first occurrence opens an incident, logs a line and notifies owner browsers (`incident:opened`); repeats only bump the count; a different error from the same source opens its own incident; the source's next success resolves them. Every scheduler job is covered (peer health checks, DHT refresh, backups, plugin jobs), as are plugin load failures and browser errors. Incidents live in `data/incidents/incidents.json` (capped at 200, resolved ones kept 7 days). The Logs page has an **Incidents** tab with Dismiss (owner-only `GET /api/incidents`, `POST /api/incidents/:id/dismiss`, audited as `incident.dismiss`), and the Dashboard's System Health card shows the open incident count
- **Keyboard shortcuts** - `?` lists every active shortcut, `g` then a letter goes to a page (`g h` dashboard, `g c` chat, `g m` memories, `g s` settings and more, only for features that are on), `/` focuses the page's search box (Memories) and `Esc` closes dialogs; shortcuts are off while typing in a text field and inside dialogs. Cmd/Ctrl+K still opens the command palette
- **Live code plugin: operator-approved audience input** - `void-plugin-livecode`, the first part of a live-coding studio for streams. The operator opens a session (suggestions start closed) and gets an audience page (`/livecode/join`) and a read-only OBS overlay (`/livecode/obs#<token>`). Viewers send a short suggestion and an optional display name without the owner key, only while the session is live and suggestions are on: rate limited per address and for everyone together, size-capped, checked by the untrusted-input sanitizer (signal codes shown to the operator) and stored as pending. Nothing a viewer sends reaches a model, a renderer or the stream until the operator approves it, as sent or edited; the operator can also reject, clear, or block a submitter (by a server-signed cookie id, with cleared cookies from the same address still refused). Approved suggestions go to the plugin's `approved` time-slotted queue for later parts of the studio, and the latest shows on the overlay, which needs a rotatable per-session token. Session, switch, token and queue actions are audited. See `plugins/void-plugin-livecode/README.md`.
- **Public routes for in-tree plugins** - the owner gate can now list audience routes for a plugin shipped in `plugins/` (`PLUGIN_PUBLIC_ROUTES`), each one exact method and path under the plugin's API path, opened when that plugin loads and closed when it is disabled. The System Health card's list of public routes includes them. See docs/PLUGINS.md and docs/SECURITY.md.
- **MCP server for the memory graph** - Coding agents such as Claude Code and other MCP clients can use `memory_search`, `memory_get`, `memory_related`, `memory_recall` (the same retrieval chat uses for context) and, with a separate write grant, `memory_add`. Connect over stdio (`node scripts/mcp-stdio.js`) or Streamable HTTP at `/api/mcp`, which is loopback-only and needs its own rotatable bearer key. Off by default: enable it, grant writes, rotate the key and copy client snippets in Settings › General › MCP. Results are capped (25 items, trimmed text, 32 KiB per response), carry ids and provenance but never embeddings, and every tool call is audited without its query text. Plugins can add tools with the new `tools` capability. See docs/MCP.md
- **Media analysis** - `POST /api/media/analysis` (owner only) asks a vision-capable AI preset one question about a video or still image under `data/`: 1-16 frames (default 6) sampled evenly while skipping the first and last 2%, downscaled to at most 768 px and labelled with their timestamps (paired side by side past 8 images), plus a text summary of the soundtrack (level, silence, strongest bands, loudest moments) from the existing soundtrack analysis. Pick the preset with `preset` (`GET /api/media/analysis/presets` lists those with vision); with none that can see it says so (409 `NO_VISION_PRESET`). Input errors come before the 503 for a missing ffmpeg, which is never downloaded here; stills need no ffmpeg. The answer is treated as untrusted text. Plugins get it as `ctx.services.media.analyze({ renderId | path, ... })` and `media.visionPresets()`, and the `ai` capability can now generate with a named preset (`generate(prompt, { preset })`, `ai.presets()`). See docs/MEDIA.md, Analysis
- **Media quality gates** - A core library, `server/lib/media-quality/`, checks rendered video and animation output without new dependencies: photosensitive flash detection after the WCAG 2.3.1 general and red flash thresholds (8x8 grid, sliding 1-second window, slow ramps and the loop seam included), single-frame metrics and sequence checks (`black_screen`, `blank_screen`, `low_contrast`, `static_animation`, `loop_seam`, each with plain-English advice), a 0-100 quality score from sampled frames, PNG contact sheets and text-level GLSL checks (missing entry point, unbalanced brackets, expensive nested loops, unreachable helpers, no time uniform, WebGL1 loop limits). Videos are decoded through ffmpeg. The owner can call `POST /api/media/quality/glsl` and `POST /api/media/quality/video` (files inside `data/` only; 503 without ffmpeg). See `docs/MEDIA.md`
- **Media renderer** - Render GLSL fragment shaders (Shadertoy-style `mainImage` or a plain `main`), canvas 2D code and three.js scenes to MP4 (H.264), WebM (VP9), GIF (palette pass) or a PNG still. Frames are drawn on virtual time (`performance.now`, `Date`, `requestAnimationFrame` and timers are stepped per frame, `Math.random` is seeded), so the same input always gives the same frames. Code runs in a locked-down headless Chromium with software WebGL, frames are piped to ffmpeg, and every video is checked by the media quality gates: a render that fails the flash check is kept but flagged `flashSafe: false`. Owner-only routes under `/api/media/renders` (one job at a time, a small queue, progress over the socket, code errors as 422 with the line), output in `data/media/renders/`, a new Renders page and a Renders switch in Settings › Features. See `docs/MEDIA.md`
- **Memory hygiene** - A Hygiene tab on the Memories page finds near-duplicate memories (identical normalised text, or embeddings above a similarity threshold via the vector index) and merges a group into the memory you keep: relationships and the highest importance move onto it, merged ids are recorded in `mergedFrom`, and the rest are deleted in one transaction. It also lists memories with no source and backfills a source label you choose on the selected ones. Routes: `GET /api/memories/hygiene/duplicates`, `POST /api/memories/hygiene/merge`, `GET /api/memories/hygiene/missing-source`, `POST /api/memories/hygiene/backfill-source` and `GET /api/memories/hygiene/index-status`; merges and backfills are audited (`memory.merge`, `memory.source.backfill`)
- **Re-embed memories after an embedding model change** - Memories › Hygiene has a Re-embed button for the memories a model with a new vector size left out of vector search (`POST /api/memories/hygiene/reembed`). It runs in batches with live progress and a Cancel button, saves a batch only when the model answered for all of it, resumes where it stopped on the next run, runs once at a time and reports an unreachable model instead of changing anything. The UI kit gains a `ProgressBar`
- **Contributor reputation follows activity** - Voting on, citing or attributing a federated memory now re-scores it and updates the reputation and tier of the contributors that shared it; reputation and quality scores no longer fail on the integer counts Neo4j returns
- **Numbered data migrations** - Data layout changes now ship as numbered migrations (`scripts/migrations/NNN-name.js`) that every install applies once, in order, at startup before any service reads its data. Applied migrations are recorded in `data/migrations/applied.json`, and `data/migrations/.lock` keeps two runs apart (a lock left by a crashed process is taken over). If a migration fails, the server stays up in a degraded mode instead of restart-looping: `/health` reports `degraded` and data APIs answer 503 until `npm run migrations` succeeds and the server restarts. The pre-v0.8 moves out of `config/`, `backups/` and the old wallet plugin directory are now migrations `001` to `007` instead of code inside each service. `npm run migrations` runs them by hand, with `--status` and `--dry-run`. Plugins can ship their own `migrations/` directory, which runs before the plugin loads. See docs/DATA.md and docs/PLUGINS.md
- **MUD World Lab** - a new **MUD ▸ World Lab** page. **Staging** queues up to 10 generated worlds at a time (theme, size, room count, seed, optionally replacing a library map). They are generated one at a time by the plugin's background worker, survive a restart, and land in `data/void-plugin-mud/staging/` with a validator report. Nothing reaches the library until you review the diff (rooms, exits, items, NPCs, clues) and promote it; promotion backs up every file it changes and rolls all of them back if a write fails. Promote and discard are audited. The model's reply is checked against a strict schema and never evaluated. **Balance** runs deterministic headless play-throughs (explorer, completionist, speedrunner, seeded random walk) on library or staged worlds. Each run records rooms reached, unreachable rooms, softlocks, item requirements that cannot be met, steps to completion, loops, an economy summary and the first 300 moves. Runs are kept under `balance/` and any two can be compared. See `plugins/void-plugin-mud/README.md`.
- **MUD world validator** - 21 rules, each issue with a code, severity, message and pointer, grouped on the page: missing start, exits to missing rooms, orphan rooms, duplicate ids, unknown items and NPCs, clues to missing rooms, light requirements that nothing meets or that are only met behind their own gate, unreachable goals and softlock rooms (errors); and rooms only reachable past a goal, one-way exits, direction pairs that do not mirror, unwalkable exits, NPCs naming unknown loot or rooms, empty and over-long text, and maps with no goal (warnings).
- **Network exposure status** - A new Dashboard card, **Network exposure**, shows where the server listens, which LAN, tailnet or public addresses can reach it, whether HTTPS is in front of it, the sign-in state (owner password, devices signed in, whether `ADMIN_TOKEN` is set) and federation. It warns in plain language about risks such as "Listening on the LAN without HTTPS: a password sign-in from another device travels unencrypted". The data comes from the owner-only `GET /api/system/exposure`, which never returns keys or tokens
- **One-click Tailscale HTTPS** - Settings › General › Tailscale HTTPS turns `tailscale serve` on or off for this server, after a confirmation, and shows the resulting `https://<machine>.<tailnet>.ts.net` address. Only devices on your tailnet can open it, and Funnel is never offered. When Tailscale is missing, not running, logged out, waiting for approval or has HTTPS certificates turned off, the card says so and gives the next step. void-server never installs Tailscale. Both directions are audited (`tailscale.serve.enable` / `tailscale.serve.disable`); see docs/TROUBLESHOOTING.md
- **Notification center** - A bell in the header shows unread notifications, its badge coloured by the most urgent one, and opens a panel grouped by day with each item's priority, age, repeat count (×N) and an Open button that goes to the related page and marks it read; Mark all read, Dismiss and Clear read are there too, and the panel works from the keyboard. Updates arrive live over Socket.IO (`notifications:changed`, owner sockets only), and new high or critical items also raise a toast. The core notifies about failed Neo4j backups and snapshots, federation peers awaiting trust, plugin updates, finished or failed client rebuilds and newly opened incidents. Plugins that declare the new `notify` capability get `ctx.services.notify({ title, body, priority, dedupKey, link })` (source forced to the plugin, dedupe keys namespaced per plugin, 30 a minute). Items live in `data/notifications/notifications.json` (0600, newest 500 kept, read ones evicted first); repeats with the same `dedupKey` fold into one unread item, every text field is scrubbed of secrets and links must be in-app paths. Owner-only API: `GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`, `POST /api/notifications/:id/dismiss`, `DELETE /api/notifications`
- **Offline audio rendering** - A library track's Tone.js code can be rendered to `data/audio/library/<id>.wav` without an audio device: the code runs inside `Tone.Offline` in a locked-down headless Chromium (no network, seeded `Math.random`), faster than real time, and the same code gives the same file. Library tracks work as stored (`window.initToneJsEngine`, `window.audioDuration`, top-level `await`). Code is checked first (syntax with line numbers, APIs that cannot work offline such as `fetch`, workers, the microphone or remote samples, and that something reaches the output), and every render is checked for silence, clipping, DC offset and invalid samples, with peak, RMS and a gated loudness estimate stored in the track metadata (`render`). Owner-only routes `POST /api/audio/render/check`, `POST|GET /api/audio/library/:trackId/render` and `GET /api/audio/library/:trackId/audio` (one render at a time, a small queue, progress over the socket, audited as `audio.render`). The track page gets **Render to WAV** with progress, the check result and a player, and the Analysis panel reads the new file. See `docs/MEDIA.md`
- **Prompt history and safe upgrades of shipped defaults** - Every save of a prompt template or variable now keeps a version in `data/prompts/history/<kind>/<id>/` (the newest 50 per item). A History drawer on the Templates and Variables pages lists the versions, shows a line diff against the current one, and restores a version after an in-page confirmation; restoring saves a new version and removes nothing. Shipped default templates and variables now carry content hashes (`data_template/prompts/defaults-manifest.json`, regenerated by `node scripts/prompt-defaults-manifest.js` and checked by a unit test): at startup a stored copy of an earlier shipped default that was never customised is replaced with the current default, recorded in its history and logged, while customised ones are never touched. See docs/DATA.md
- **Installable app** - A web app manifest (standalone display, default-theme colours) with new icons, including a maskable icon and an apple-touch-icon, so void-server can be added to a home screen or dock. The browser's title bar follows the active theme. There is no service worker: nothing is cached offline
- **Scheduler and Settings → Jobs** - A core scheduler runs every recurring job: cron expressions, fixed intervals and a once-a-day random time within a window, with day-of-week filters, quiet hours and `conflictsWith` deferral. Job state (toggles, schedule edits, last run, result, error, next run) persists in `data/scheduler/state.json`, runs missed while the server was down catch up shortly after boot, and per-run lock files in `data/scheduler/locks/` keep a restart mid-run from starting a second copy (the next boot records the interrupted run). Shutdown waits a bounded time for running jobs. The new **Settings → Jobs** tab (backed by owner-only `GET /api/jobs`, `PATCH /api/jobs/:id` and `POST /api/jobs/:id/run`) shows each job's owner, schedule, last and next run, with an enable toggle, Run now and a schedule editor
- **`schedule` plugin capability** - `ctx.services.schedule.register({ id, name, schedule, run })` (plus `unregister`, `list`, `get`, `runNow`) lets plugins schedule work; ids are namespaced by plugin name and a plugin's jobs are removed when it is disabled, uninstalled or fails to load. See docs/PLUGINS.md
- **Backups, federation peer discovery, peer health checks and DHT refresh run as scheduler jobs** - Same periods as before (5 minutes, 5 minutes and 1 hour). The backup schedule in Backup settings now runs at its configured time (weekly backups run on Sunday) and is registered at boot, so automated backups also resume after a restart; pausing the backup job from Jobs writes through to `backup.json`
- **Scoped memory recall** - Every memory now has a scope: `shared` (the default, and what all existing memories count as) or `space:<id>` / `person:<id>`. A chat can be given a space (button next to the chat title): it then recalls shared memories plus its space, and memories written in it default to the space. MCP memory tools take `scopes` (and `memory_add` a `scope`), the search and context APIs take `?scopes=`, and plugins get a read-only `memory` capability with explicit scopes; with none named, recall returns shared memories only. The filter is applied inside the vector, full-text and in-process fallback queries and checked again in the server. The Memories page can filter by scope and edit a memory's scope. Federation exports, IPFS pins and marketplace listings now exclude scoped memories: only shared memories leave the server. No migration: queries treat a missing scope as shared
- **Encrypted named secrets** - `data/secrets.json` (mode 0600) stores named secrets encrypted with AES-256-GCM, using the same key file and helpers as wallet seeds (`data/.secret-key`). `GET /api/secrets` lists metadata only, `PUT /api/secrets/:name` sets a value and `DELETE /api/secrets/:name` removes one; no route ever returns a value. Settings → General has a Secrets card to add, replace and delete them (values are write-only). Plugins that declare the new `secrets` capability get `ctx.services.secrets` (`get`, `set`, `delete`, `list`) scoped to `<plugin>/<name>`, so they cannot read core or other plugins' secrets. Values are registered with the scrubber when set or read, and set/delete are audited by name only
- **Time-slotted queues for plugins** - A new `queue` plugin capability gives a plugin its own queues of sequenced work (renders, imports): items with a time keep it, the others take the next free slot, and failed runs are retried with exponential backoff up to a set number of attempts. Queues live in `data/queues/<plugin>/<name>.json`. **Settings → Jobs → Queues** lists them, and the owner can drag untimed items into a new order (or move them with the earlier/later buttons), retry failed items and remove items through the owner-only `/api/queues` routes. The list is the reusable `SlotQueueList` UI kit component. See docs/PLUGINS.md.
- **Soundtrack analysis** - `GET /api/audio/library/:trackId/analysis` turns a track's rendered audio (`data/audio/library/<id>.wav`, or another format when ffmpeg is installed) into per-frame level, peak, waveform and six-band energy for audio-reactive visuals, cached by file hash under `data/audio/analysis/`. The track detail page has an Analysis panel that draws it. WAV parsing and the FFT are plain JS; the format is in docs/DATA.md.
- **Prompt template syntax** - Prompt templates now support dotted paths (`{{a.b}}`), nested and inverted sections (`{{^name}}...{{/name}}`) and comments (`{{! note }}`). A section or comment tag alone on its line can remove that line, so it leaves no blank line; this is on for new templates and staged prompts, and existing templates keep their output exactly (checked by golden tests over the shipped templates). Lint reports unbalanced or mismatched sections and unsupported syntax (partials, delimiter changes, triple braces) with line and column; the Templates page shows the errors and blocks saving until they are fixed. `POST /api/prompts/lint` lints a template body. See docs/PROMPTS.md
- **Staged prompts** - A staged prompt runs as a series of AI calls, each stage seeing only the inputs, stored variables and earlier stage outputs it includes. Each is a directory of `stage-config.json` plus one `.md` template per stage, shipped in `data_template/prompts/stages/` or your own in `data/prompts/stages/` (yours win). Stages set their model tier, an optional preset, `text` or `json` output (invalid JSON gets one retry), `maxTokens` and `temperature`; configs are validated strictly, with each problem reported by file. Runs use the normal AI path (retries, fallbacks, usage ledger under `prompt-stage:<name>`) and stop at the first failed stage. API: `GET /api/prompts/stages`, `GET /api/prompts/stages/:name`, `POST /api/prompts/stages/:name/lint`, `POST /api/prompts/stages/:name/run` (rate limited, with `dryRun` to render without calling AI). The Templates page lists them with Lint and Dry render. One example ships: `short-note` (outline, draft, tighten)
- **ASCII text tools** - `void-plugin-ascii` now has a server side that registers four pure text tools through the `tools` capability: `ascii_banner` (block letters in the plugin's bundled font, now shared with the ASCII page as `font/ansi-shadow.json`), `ascii_box` (single, double, rounded, heavy or ascii borders with title, padding and alignment), `ascii_decorate` (Unicode bold, italic, script, fraktur, monospace, small caps and circled letters, with a note that screen readers cannot read them) and `ascii_chart` (bar chart, sparkline or line plot, never wider than the width asked for). MCP clients see them over HTTP. Every tool is deterministic, refuses unknown or out-of-range arguments and caps its input and output. See `plugins/void-plugin-ascii/README.md`.
- **Inline tool calls** - plugins with the `tools` capability can expand `{{@plugin.tool key=value ...}}` placeholders in owner text with `ctx.services.tools.expandInline(text, { maxCalls })`, and list what can be called with `inlineTools()`. Only tools registered with the new `pure: true` flag can be called inline. The parser is strict (quoted strings, numbers, booleans, words, flat lists). Calls are bounded to 16 per expansion, 8 KiB per output, 32 KiB in all and 2 seconds each. A bad call leaves a visible `[@name: reason]` marker, and tool output is never expanded again. See docs/PLUGINS.md.
- **Cards plugin** - `void-plugin-cards`, a page for neutral text cards: quote, title, stat, list and code snippet templates, each with a light and a dark variant. You fill in the fields (inline tool calls included) against a live sandboxed preview and render a PNG at 1080×1080, 1080×1350 or 1920×1080 through the sandboxed renderer. Renders are listed, downloaded and deleted on the page and stored in `data/void-plugin-cards/renders/`. Owner text and tool output are always HTML-escaped. The card page allows no scripts and no loads, and a card with an inline error cannot be rendered. See `plugins/void-plugin-cards/README.md`.
- **UI kit** - Shared, accessible components in `client/src/components/ui` (Modal, ConfirmDialog with a promise-returning `confirm()`, Tabs, CustomSelect, MultiSelect, PageHeader, StatsCard, EmptyState, Spinner, DiffViewer, ErrorBoundary, ConnectionStatus, MobileDrawer), catalogued in its README. Settings, prompt history, the mobile restart button and the server log footer use them; every routed page now sits in an error boundary with a retry instead of blanking the app. Lint bans the browser's `confirm` in client code
- **Vocals plugin** - `void-plugin-vocals` (Vocals in the sidebar) speaks text with a speech engine on this machine (macOS `say`, eSpeak NG or Piper with a voice model you point it at), or sings it: a channel vocoder in plain JS plays the speech through a saw or pulse wave holding a chord (`C3 E3 G3`) or stepping through a note sequence (`C3+E3:2 G3:1`), or through a WAV track from your audio library, with band count, formant shift, dry/wet mix and a peak limit. Takes render one at a time, play on the page and go into the audio library with **Save to library**. Engines are detected at runtime (a missing one says why; nothing is ever installed) and run with `execFile`, an argument array and no shell; the text goes in through a temp file or stdin, never the command line, and the voice must come from the engine's own list. Takes live in `data/void-plugin-vocals/`. See `plugins/void-plugin-vocals/README.md`.
- **`audio` plugin capability** - `ctx.services.audio` lists the audio library tracks that have audio, gives a track's file, adds a WAV as an audio-only track (with the rendered-audio checks, tagged with the plugin, audited as `audio.library.add`, never exported by federation) and exposes the WAV codec. It respects the Audio feature switch. The library page no longer offers **Render** for a track without code.
- **Walkthrough DOM actions** - Scenario steps can now `click`, `type`, `scroll` and `hover` on a CSS selector, so walkthroughs can drive any page of the app without a bridge (or alongside one). Each step waits up to its timeout (at most 60 s) for the element and fails clearly when it never appears; clicks that would leave the app's origin and typing into password or file inputs are refused. See docs/WALKTHROUGHS.md
- **Walkthrough loop mode** - Start a session with `loop: true` (and an optional 0-600 s pause between runs) to replay the scenario until stopped, for unattended streams. The run counter shows in the session state, the stream HUD, the admin page and the sessions list; stopping cancels the current step or pause at once
- **Publish a memory as a permanent record** - An owner can publish a shared memory from the Memories page as an immutable record, signed with the wallet and stored on IPFS. The memory shows a Published badge with the record's CID, and a memory pinned the old way shows a Legacy pin badge with Publish as record. Published records are refused by every unpin route, under any spelling of their CID, and the app never deletes or changes them; an unpin now takes only a single CID. New owner routes: `GET /api/federation/records/status`, `GET /api/federation/records/own` and `POST /api/federation/records/publish/:memoryId`. Records are kept in `data/federation/records/`. A snapshot restore keeps published records: it brings back the ones the disk lacks and merges their log.
- **Import a published record by its CID** - In the Memory Inbox, **Import a record** (or `POST /api/federation/records/import/:cid`) fetches another author's record from your IPFS node, verifies it and the records it depends on (at most 64 KiB each, 50 fetched per import), stores and pins them, and holds the memory in the inbox as a **Published record** item, showing its context, tags and importance as well as its text. A new version of a record you already imported arrives as a correction that shows the text changes and each other field that changes, and updates that memory when approved. A withdrawal marks the imported memory withdrawn, leaves it out of recall and notifies you once; **Keep anyway** (`POST /api/federation/records/keep/:memoryId`) puts it back on this server only. Approving an item is refused when its record was withdrawn in the meantime or a memory was already imported from it, and an imported memory cannot be published or patched as your own record. A patch signed after a withdrawal is now rejected by the lineage rules. Mirroring records from peers is not built yet.
- **Patch, annotate and withdraw published records** - A published memory that was edited shows "Edited since publishing" (its timestamp is ignored) and offers Publish patch, which signs a new version that replaces the current one; earlier versions stay in the history. History on a published memory lists the versions with their text changes, the notes and any withdrawal. Notes are signed by this server's wallet; the rules count a note from any wallet and show its author. Only the wallet that published a record can patch or withdraw it; a withdrawal is final and nothing is deleted. New owner routes: `GET /api/federation/records/history/:root`, `POST /api/federation/records/patch/:memoryId`, `POST /api/federation/records/withdraw/:root` and `POST /api/federation/records/annotate/:cid`. Importing other servers' records and mirroring are not built yet.

### Changed

- **AI output and failures are handled consistently** - Reasoning blocks (`<think>…</think>`, `<thinking>…</thinking>`) are stripped from every model reply before it reaches chat, prompts or plugins; a reply that is only reasoning fails as `truncated`. Ollama presets on the built-in client now generate through Ollama's native `/api/chat` with `think: false` (embeddings are unchanged). Harness CLIs are stopped once their combined output passes 50 MiB, with an `output-limit` error. Every provider and runtime failure is classified into one `kind` (`rate-limit`, `usage-limit`, `overloaded`, `auth`, `billing`, `oom`, `refusal`, `truncated`, `timeout`, `network`, `output-limit`, `unknown`) with the server's wait hint parsed from Retry-After headers or "try again in …" text; the kind appears in chat, prompt, preset-test and plugin AI error responses and in Settings > AI. After a rate or usage limit a preset cools down (skipped until the wait passes); `GET /api/ai/cooldowns` lists cooldowns and `DELETE /api/ai/cooldowns/:id` clears one
- **One place for request auth** - `apiFetch` is now plain fetch through the fetch interceptor, which alone adds the owner key and asks for an unlock on a 401, so a 401 opens the unlock prompt once instead of twice and a failed sign-in no longer asks for sign-in. The Plugins page, Memories (Neo4j start), the update check in the sidebar, the Logs process list and the app shell's plugin list now go through `apiJson`: a network error no longer leaves a plugin action's button busy, and a failed process list load shows a toast. Lint now rejects importing `apiFetch` in pages and components unless a commented exception gives the reason (streams, uploads, binary downloads)
- **Audio pages call the server through `apiJson`** - The track library, mood list and editor, mood training and audio sharing pages now show the server's message in a toast when a request fails (saving a mood file, rating or feedback, applying a suggestion, deleting a track and so on), and the track library, mood list and audio sharing show what failed with a Retry button instead of an empty or endless-loading view. Lint now rejects a bare `fetch` in the audio components too
- **Audio routes answer like the rest of the API** - The mood, library and training routes under `/api/audio` answer `{ success: true, ... }` and fail with `{ success: false, error }` (same statuses and messages as before) instead of a bare `{ error }`. `GET /api/audio/library/:trackId` now answers `{ success, track }` rather than the bare track; the Audio pages are updated with it. If you call it from a script, read `.track`. The 400 from `POST /api/audio/training/analyze` with no rated tracks no longer carries a separate `message` field.
- **Audio previews load Tone.js from the app** - The sandboxed preview frame no longer fetches Tone.js 14.8.49 from a public CDN. The client build copies the installed Tone.js (15, the version the server-side renderer already uses) into its assets and the frame loads it from there, so previews work offline and make no third-party request.
- **The backup schedule starts and stops with the service, not the router** - `server/services/backup-service.js` now owns the shared instance (`getBackupService()`) and the boot and shutdown hooks (`start`, `stop`) that `server/routes/backup.js` used to export. The shutdown stops it with the other services. Nothing changes for users.
- **Chat storage no longer blocks the server** - Chats are read and written asynchronously, and changes to one chat are applied one at a time, so a reply that arrives while the chat is renamed, or two tabs sending to the same chat, no longer overwrite each other. The chat list is answered from a small index (`data/chat-index.json`) instead of reading every conversation; the index is a cache that is checked against the chat files on every listing and rebuilt where it is missing or out of date, so existing chats need no migration and deleting the index is harmless. A chat whose file cannot be read is left out of the list instead of failing the whole list
- **Turn logs are capped and readable** - Each chat keeps the debug logs of its 50 most recent turns (`data/chats/<id>/turns/`) instead of growing without limit; set the number with `turnLogs.keep` in the chat settings (`PUT /api/chat/settings`, 0 to 1000, `0` writes none). Older logs are removed the next time the chat is used. The owner can read them with `GET /api/chat/<id>/turns` and `GET /api/chat/<id>/turns/<n>`. See docs/DATA.md
- **Chat statuses come from the service, not the error text** - Sending a message, creating a branch and deleting a branch no longer pick their HTTP status by searching the error message for "not found" or "Cannot delete". The chat service throws an `HttpError` instead: 404 for a missing chat, template, branch or fork point, 400 for deleting the main branch, with the same messages as before. A failed generation whose provider error happened to contain "not found" (an unknown model, say) now answers 500 like every other generation failure instead of 404.
- **Pages call the server through one helper** - Chat, conversation tree, Federation, IPFS, Browser Profiles, Templates, Variables, Memories (with its Settings, Maintenance and Graph tabs), Wallet and its dialogs, and the app shell now use `apiJson`. A failed request shows the server's message in a toast, and a page whose data cannot be loaded shows what failed with a Retry button instead of a spinner that never ends (IPFS, Federation, Browser Profiles, Wallet, backup status, memory settings and graph, conversation tree). Busy buttons no longer stay stuck after a network error. `apiJson` gains a `requireSuccess` option for routes that report a failure with a 200, and its errors carry the HTTP `status` and the parsed body. A new `LoadError` component joins the UI kit, and lint now rejects a bare `fetch` in pages and components (streams, uploads and downloads keep it with a commented exception; the audio components follow in #157)
- **Pages refresh from server events instead of polling** - Federation, Browsers (after a launch), Logs › Browser errors, Logs › Incidents, Settings › Jobs and the audio, render and image job views now update when the server announces a change over the owner-only socket (new events: `jobs:changed`, `browser:status`, `client-errors:recorded`) and catch up after a reconnect. What still polls (update check and progress, AI cooldowns, job next-run times, plugin pages) goes through `useVisibleRefetch`: no requests while the tab is hidden (one refetch on return), no overlapping calls, aborted on leaving the page, and slower retries while the server errors
- **Pages remember their tab and filters** - The Plugins tab, the IPFS tab and type filter, and the Memories category, scope and sort survive navigating away and back (per browser tab)
- **Dead service code removed** - Deleted service functions nothing called (unused chat-tree, Neo4j, peer, signing, IPFS, audio, mood, embedding, Ollama and endpoint-validation helpers), stopped exporting about 40 helpers that are used only inside their own file, and removed the unused e2e Neo4j mock. No behaviour change.
- **Memory API answers 503 when Neo4j is down** - Listing, reading, searching and related-memory calls no longer fall back to a `memories.json` file nothing writes anymore: they answer 503 like creating a memory does, and the Memories tab shows its load error (the server message) instead of an empty list.
- **UI kit adoption** - Nine more pages (Plugin Manager, Wallet, Variables, Templates, Memories, IPFS, Browser Profiles, Walkthroughs and a walkthrough session) use the kit `PageHeader`; AI settings uses the kit `Tabs` (arrow keys, Home and End move between Setup, Presets, Runtimes, Software and Usage); render, track-render and walkthrough progress use the kit `ProgressBar`.
- **Sign-in terminal and prompt history are proper dialogs** - The CLI sign-in terminal now opens in the kit `Modal` (dialog role, focus restored to the opener on close) with a new `closeOnEscape={false}` option, so Escape and Tab still reach the terminal. The template and variable history drawer traps focus, closes on Escape and restores focus.
- **Server services grouped by domain** - The federation services now live in `server/services/federation/`, the plugin capability adapters in `server/services/plugin-api/`, and the wallet router moved to `server/routes/wallet.js`; `server/services/README.md` maps each domain to its files. No behaviour change.
- **Pages load on demand** - Each routed page is its own chunk, so the first download is about a third of its old size. A page that fails to download is retried once; if the server has meanwhile been updated to a new build, the page reloads once to pick it up (a session guard prevents reload loops), otherwise an error panel offers a retry
- **Smaller app bundle: icons load on demand** - The sidebar, command palette, icon picker and plugin manager no longer pull the whole lucide icon set into the main bundle (entry chunk 957 KB to 403 KB, 277 KB to 131 KB gzipped). Icons the app names up front are bundled; any other icon a plugin names loads on first use, showing the Box icon until it arrives or when lucide has no icon of that name
- **Fewer re-renders from server logs** - Server log lines no longer re-render every component that uses the WebSocket context; only the logs viewer updates, and the context value is memoized.
- **Memories editor split out** - The Memories tab's create/edit form is now its own `MemoryEditorModal`, with each label tied to its input, and deleting a memory asks through the shared confirm dialog (still showing the memory being deleted). Saving still sends only the editable fields; paging, scroll position and toasts are unchanged.
- **Memory review inbox** - Memories the model proposes with `<memory>` tags are no longer written straight to the graph: they wait in a new Inbox tab on the Memories page (badge with the pending count) where you can edit the text, category and scope, then approve or dismiss them, one at a time or in bulk. Turn on "Save model memories without review" in the Inbox tab to keep the old behaviour. Memories from federation imports, delta syncs, the relay bootstrap and IPFS imports always wait for review. Nothing pending is embedded or recalled; dismissed and approved text is remembered by hash for 30 days so it is not proposed again; the inbox holds at most 200 items. Approvals and dismissals are audited. Routes: `GET /api/memories/inbox`, `POST /api/memories/inbox/:id/approve`, `POST /api/memories/inbox/:id/dismiss`, `POST /api/memories/inbox/bulk`, `GET|PUT /api/memories/inbox/settings`
- **Moods ship from `data_template`** - The mood library moved from git-tracked `data/audio/moods/` to `data_template/audio/moods/`. At startup the server copies every shipped mood missing from `data/audio/moods/` and never overwrites one that is there, so Docker images, archive installs and a relocated `VOID_DATA_DIR` now get the moods (and new ones in later releases), and editing a mood no longer leaves the git checkout dirty. Git installs with unedited moods need nothing: `git pull` removes the old tracked copies and the next start puts identical ones back. If you edited moods, the update refuses (the working tree has local changes) and nothing is lost; copy them aside, discard the edits (`cp -R data/audio/moods ../moods-backup && git checkout -- data/audio/moods`), update and restart, then copy them back (`cp ../moods-backup/*.md data/audio/moods/`).
- **Plugin tree cleanup** - Removed unused per-plugin lockfiles, verify's unused `express` peer dependency and `.gitignore`, and `plugins/.gitkeep`; aligned verify's package version with its manifest; recompressed the plugin screenshots to WebP (about 45 KB total, was about 500 KB); moved finetune's fake trainer (used only with `VOID_FINETUNE_FAKE_TRAINER=1`) from `tests/` to `support/`
- **Plugin settings live in the data directory** - The per-plugin settings from the Plugins page (enabled, mount path, navigation, install details) moved from `config/plugins.json` in the install directory to `data/config/plugins.json`, so they are in the Docker data volume and in snapshots like the rest of your data. Core migration `008` copies the file over at startup (an existing `data/config/plugins.json` wins) and keeps the old one as `config/plugins.migrated.json`; until it has run, the server, `npm run migrations` and `npm run doctor` still read the old file. The server, the plugin rebuild check, `npm run migrations` and `npm run doctor` now share one reader, and nothing creates `config/` any more. A saved mount path that is not a single valid segment, or that void-server uses itself, is now ignored at load with a warning and the plugin mounts at its default path. See docs/DATA.md (Plugin config)
- **Plugins get `writeFileAtomic` and `withLock` on `ctx.lib`** - The crash-safe write (now for text or bytes, not only JSON) and the per-key lock that core already used are available to plugins and documented in docs/PLUGINS.md. The MUD, fine-tune and animation plugins drop their own copies: MUD's JSON store is now a thin adapter over the core helpers (its writes are fsynced like core's), and their status errors are core `HttpError`s. Stored files keep the same format.
- **Plugin manifest is the source of truth** - The loader now requires the file `manifest.json` `server.entry` names, and a plugin with no server entry at all loads as a client-only plugin (its pages, navigation and widgets, nothing on the server), so the ASCII and Verify plugins no longer ship empty server entries. Plugins without `server.entry` still load from `package.json` `main` or a root `index.js`. `minServerVersion` is now enforced: on an older void-server the plugin is skipped and listed under System Health with both versions. The unread `client.routes` and `dependencies` manifest fields and the `defaultNav` client export were dropped from the core plugins and the docs (older manifests carrying them still load), and `GET /api/plugins` no longer returns the unused `clientRoutes`, `clientEntry` and `configurable` fields. `npm run doctor` checks plugins the same way
- **Smaller stylesheet** - Removed about 120 unused selectors from `index.css` (old MUD page styles, git status page styles, and assorted unused helpers); the built CSS shrinks from 120.5 kB to about 91 kB. Documented theme classes and dynamically built class names are unchanged
- **One request log line per API write** - `server/middleware/request-log.js` logs every write to `/api/*` and `/wallet/*` once it is answered, as `✅ POST /api/backup/run 200 1204ms` (`⚠️` for a 4xx, `❌` for a 5xx), with the path only (never the query string, body or headers) and scrubbed of secret shapes. The 174 hand-written `📋 GET /api/...` lines in the memories, federation, backup, browsers, wallet, jobs, queues, features, memory inbox and hygiene routes are gone, and so are their echoes of search text and chat messages. Reads are not logged, nor are browser error reports, walkthrough progress and MCP tool calls, so the live server log is quieter than before: loading eight common pages wrote 64 lines and now writes 23, all of them one-time start-up messages.
- **Safe self-update** - The in-app **Update** button, `./update.sh`, `.\update.ps1` and the new `npm run update` all run one updater, `scripts/update.js`: preflight, fast-forward, install, migrations, client build, PM2 restart and a health check, with step-by-step progress in the sidebar's update panel (`GET /api/version/update/status`, `data/update/status.json`) and a full log in `data/update/update.log`. It runs as a detached process that outlives the restart it triggers, one run at a time (`data/update/update.lock`, stale after the process dies; `POST /api/version/update` answers 409 while a run is active and is audited as `system.update`). Behaviour changes: local changes are **no longer auto-stashed** (a dirty tree, a detached HEAD or a branch other than `main`/`VOID_UPDATE_BRANCH` is refused); `git pull --rebase` is replaced by **`git merge --ff-only`** (local commits are refused, never rebased or merged); **major versions and releases marked breaking** (Breaking Changes entries in `CHANGELOG.md` or `.changelog/`, or `BREAKING:` in a release tag annotation) are **refused** with "manual update required"; `npm ci` runs only for lockfiles that changed; migrations run before the build and a failure stops the update; after the restart `/health` (and `/api/system/health` with the owner key) must report the new version, with one recovery restart before the update is reported failed together with the previous commit and the exact rollback command (git is never rolled back automatically). **Docker is no longer taken down first**: containers are only updated with `docker compose up -d` when `docker-compose.yml` changed, and the output says so; the old step that stopped a leftover Docker-only `void-server` container is gone. Docker installs still update through Watchtower. See docs/TROUBLESHOOTING.md#update-failures
- **One shared render/generation queue** - Audio render, media render and image generation now share one serial job queue (`server/lib/serial-queue.js`) instead of three copies; queue limits, retained failed or finished jobs and progress events behave as before
- **Shared server helpers** - new `server/lib` helpers replace hand-rolled copies: in-flight coalescing (`coalesce.js`), a TTL cache with shared loads (`ttl-cache.js`), an async listener guard (`safe-listener.js`), limit/offset parsing (`pagination.js`) and parsing JSON out of a model reply (`fenced-json.js`, now shared by plugin AI calls and staged prompts). See "Shared server helpers" in docs/STYLE-GUIDE.md
- **Request ids** - every response carries an `X-Request-Id` header (a safe incoming one is kept), and route error log lines name it, so a failed request in the browser can be found in the server log
- **Fewer duplicate background calls** - concurrent System Health checks share one probe run, concurrent software status requests share one version check, and concurrent token-gate balance lookups share one RPC call (the balance cache is now capped at 1000 wallets)
- **`GET /api/notifications` adds `hasMore`** to its `{ items, total, limit, offset }` page
- **Model JSON replies wrapped in prose are accepted** - plugin `ai.generate(..., { json: true })` and `json` prompt stages now find the JSON when the model adds a sentence or a fenced block around it, instead of failing (a 502, or a stage retry)
- **Shared formatters and copy button** - Byte, date, duration and relative-time formatting now live in one `utils/format.js` instead of a dozen local copies, and every "copy to clipboard" action goes through one `copyText()` helper (with a new UI-kit `CopyButton`). Screens keep their wording; a copy the browser refuses now shows an error toast instead of failing silently.
- **One version comparer, one capped body reader, one Neo4j number helper** - Update checks, plugin update checks and `minServerVersion` now share one comparer that ranks a prerelease below its release (`1.2.0-beta.1` is older than `1.2.0`). The capped response reader and JSON parser live in `server/lib/http-client.js`, and Neo4j integer conversion in `server/lib/neo4j-number.js`.
- **Smaller Chat, Federation and Plugin Manager pages** - The three pages are split into section components under `client/src/components/chat/`, `federation/` and `plugins/` with no change to behaviour. The AI sign-in terminal (xterm, about 330 KB) now loads only when a sign-in is started instead of with the Chat and Settings pages, and the form fields on these pages are now tied to their labels for screen readers.
- **Federation routes split by concern** - `server/routes/federation.js` is now `server/routes/federation/`: an `index.js` that applies the rate limiter and the federation auth gate and mounts one file per concern (identity and peer list, verification and messaging, DHT, peer management, token gate, marketplace, memory IPFS, memory sync, audio sync, relay status). Every route keeps its path, method, middleware order and behaviour; the relay-connected guard and the disciple-tier lookup that were copied between routes are now one helper each
- **Memories page loads faster** - Each Memories tab now lives in its own component, and the 3D graph (three.js) downloads only when you open Visualization. The Memories page chunk drops from about 1.1 MB (308 KB gzip) to 74 KB (17 KB gzip). The tabs look and behave the same.
- **Wallet page split up** - The Wallet page's tabs and modals now live in their own files under `client/src/components/wallet/`, and its arbitrary `[var(--color-*)]` classes use the Tailwind theme utilities (`bg-background`, `text-text-secondary`, `bg-primary/20`, ...). No visible change
- **Client theme cleanup** - Removed the unused Vite template stylesheet and about 170 lines of dead CSS, replaced the last hardcoded Tailwind palette classes (scrims, status dots and badges) with theme classes, and extended the colour lint rule to reject palette class names. The command palette now reads recent entries through the safe storage helper, so blocked site data no longer breaks it, and the fine-tune page uses the shared byte formatter.
- **Visualizations follow the theme** - The memory list and 3D memory graph, the federation trust graph, the chat branch tree, the mood audio timeline and the logs page now take their colors from the active theme, and the 3D graph recolors in place when you switch themes. New per-theme tokens cover the memory categories (`--color-category-*`) and branch tree nodes (`--color-chat-node-*`); Neon Void keeps the existing category colors. Text on solid accent buttons uses the theme's on-accent color instead of white. The hardcoded-color lint rule is now an error in every client file
- **Tidier legacy paths** - The unused pre-v0.8 `config/prompts/templates.json` and `variables.json` are no longer tracked (defaults ship from `data_template/prompts/`; the legacy migration still moves a user's own copies). The pre-commit secrets allowlist now lives in a tracked `.githooks/secrets-allowlist.json`, with an optional untracked `config/secrets-allowlist.json` merged in. The Docker `HEALTHCHECK` now follows the `PORT` environment variable.
- **Smaller client and docs images** - Removed the unused `@heroicons/react`, `autoprefixer` and `postcss` client dependencies and an unused asset, shrank the CatGPT token logo (3 MB to a few KB) and the README/docs screenshots, and added `loading="lazy"` to images. Fresh installs now point the CLAWED and CATGPT token logos at `/tokens/` where the client actually serves them.
- **Dialogs, tabs and spinners use the UI kit** - The wallet, plugin, memory, template, variable, mood suggestion, preset editor, Docker update, update progress, owner sign-in and walkthrough dialogs are built on the kit `Modal`, so they all get `role="dialog"`, a focus trap, Escape to close, focus restored on close and the same backdrop. Wallet, plugin-uninstall and peer block/delete confirmations use `confirm()`. The Memories, Plugin Manager, Wallet, IPFS and mood tab bars use `Tabs` (arrow-key navigation, `role="tablist"`), loading indicators use `Spinner`, and the IPFS Pinata switch uses `ToggleSwitch`. `Modal` gains `icon`, `narrow`/`wide` sizes, `closeLabel` and `closeTestId`; `Spinner` takes a pixel `size` and `inline`; `ToggleSwitch` takes `ariaLabel`. A unit test now flags new hand-rolled `fixed inset-0` overlays.

### Security

- **wallets.json is owner-only** - The file holding wallet seeds is now written with mode 0600 (applied on the next save)
- **Every API route is owner-only by default** - `server/middleware/owner-gate.js`, mounted before all routes, requires the owner (key or password session) for every `/api/*` and `/wallet/api/*` request, reads and writes, core and plugin, so new routes are protected unless listed as public. Previously chat, memories, prompts, AI, audio, IPFS, browsers, version/update and the whole wallet API (seed export, send, sign) answered anyone who could reach the port. Public API routes: owner sign-in (`/api/owner/key|verify|login|status`), the federation API (own auth) and `GET /api/version`; path case variants cannot bypass the gate. All `broadcast` events now go to owner sockets only. The client installs a fetch interceptor (`client/src/utils/fetch-auth.js`) that attaches the stored owner credential to same-origin API requests (plain `fetch()` included) and raises the sign-in dialog on 401; chat export downloads through `fetch` instead of `window.open`. Federation admin actions now need a local caller, the owner or `FEDERATION_ADMIN_TOKEN` even with `FEDERATION_AUTH_MODE=off`, and the owner counts as a federation admin
- **Owner password sign-in for other devices** - An optional owner password (Settings → Owner access) lets phones and other machines on the network sign in as the owner without copying `data/.owner-key`. `POST /api/owner/login` (rate limited) checks the password (scrypt, stored as hash + salt in `data/.owner-password.json`, mode 0600) and issues a per-device session token that `requireOwner` and the owner socket room accept like the key; only SHA-256 hashes of tokens are stored (`data/.owner-sessions.json`), sessions last 30 days. `PUT`/`DELETE /api/owner/password` set, change (current password required) or remove it; changing signs out every other device and removing signs out all. `GET`/`DELETE /api/owner/sessions[/:id]` list and revoke device sessions and `POST /api/owner/logout` ends the caller's; revoked sessions' sockets leave the owner room. A password session cannot rotate the owner key (`POST /api/owner/rotate` now needs the key or `ADMIN_TOKEN`). `GET /api/owner/status` adds `passwordSet`; the unlock dialog offers password sign-in when one is set
- **PM2 log routes: command injection fixed and owner key required** - `GET /api/pm2/logs` put the `process` query value into a shell command, so any client that could reach the port (including a web page the owner visited, via a plain GET) could run commands. The PM2 routes moved to `server/routes/pm2.js`: pm2 now runs as `node <pm2 bin>` with an argument array and no shell, process names must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` (no leading `-`), `lines` is clamped to 1-1000, and both `/api/pm2/processes` and `/api/pm2/logs` require the owner key (the process list exposed every PM2 app on the machine). The Logs page reads the stream through a new `openEventStream` helper (`client/src/utils/sse.js`) that sends the owner key, since `EventSource` cannot, and stops retrying after a 401
- **One shell-free way to run pm2 and other tools** - New `server/services/pm2-service.js` (`runPm2`, `spawnPm2`, `restartApps`) runs pm2 as `node <pm2 bin>` with argument arrays and `shell: false`, validates app names, and falls back to a `pm2` on `PATH` when the local package is absent (production Docker image, which previously failed to load the PM2 routes). `POST /api/server/restart` uses it instead of `npx pm2` with `shell: true` (still detached so the restart outlives the server), `server/routes/pm2.js` is built on it, and the Linux ffmpeg download extracts with `execFileSync('tar', [...])` instead of an interpolated shell string. A unit test (`tests/unit/no-shell-exec.test.js`) fails on `shell: true` or `exec`/`execSync`/`execAsync` with a template literal or string concatenation in server and plugin server code
- **Backup routes require the owner key; no shell for compression** - Every `POST /api/backup/*` route (`toggle`, `config`, `run`, `restore`, `restore/upload`) now requires the owner key, and the Memories page sends it. Old backups are compressed with Node's zlib (`file.json` → `file.json.gz`, source mtime kept, original removed) instead of a `gzip` shell command built from the configured backup path. `POST /api/backup/config` accepts only known keys (`backupPath`, `schedule`, `time`, `retention.keepDays/archiveDays`, `compression.enabled/afterDays`), requires `backupPath` to be an absolute path without NUL bytes, validates schedule, time and day counts, and answers 400 on invalid input; `enabled` changes only through `toggle`
- **Server logs go to the owner only** - Console lines (and the replay buffer sent on connect) are emitted as `server-log` to owner-authenticated sockets only, instead of every connected socket
- **Federation auth helpers** - `federation-auth.js` uses the shared byte-length-safe `safeEqual` (a multi-byte token no longer throws) and the shared loopback check, which now covers all of `127.0.0.0/8`


- **Access control for AI routes** - Mutating `/api/ai/*` routes require a local request or the admin token; software installs and updates, runtime actions, Ollama pulls (`/api/ollama/pull`, `DELETE /api/ollama/models/:name`) and `/api/ai/recommendation/apply` are loopback-only with no token bypass
- **Proxy-safe local check** - A request that arrives through a proxy with a non-loopback `X-Forwarded-For` counts as non-local (the Vite dev proxy forwards it); `trust proxy` stays unset
- **Cross-site and DNS-rebinding protection** - A local request (HTTP guards and the sign-in terminal socket) also needs a loopback `Host` header (`localhost`, `127.0.0.1`, `[::1]`) and, when an `Origin` header is sent, a loopback Origin (`Origin: null` is refused). A page on another website can no longer drive installs, pulls, preset edits or the sign-in terminal through your browser
- **Docker image** - Software, runtime control and terminal features are unavailable and only `direct` presets can be created; `GET /api/ai/runtimes` still reports Ollama. Preset and assignment edits accept the Docker bridge (a private-range peer with a loopback Host); a LAN client forging `Host` could therefore edit presets on a Docker install, so set `ADMIN_TOKEN` there
- **Audio previews run in a sandboxed frame** - Track and mood preview code now runs in an iframe without same-origin access, so it cannot read the owner key from the app's storage, reach the app's page or call the API as the owner. Playback, the library timeline and the mood timeline (position, levels, lane mute, loop) work as before, driven by messages. In browsers that only start audio on a click inside the frame (Safari) the player asks for one more click the first time
- **Audio track ids can no longer reach outside the library** - A track received from a peer was stored under an id built from text the sender chose, and the audio library joined ids into file names unchecked, so a crafted id could write, read or delete `.js`/`.json` files outside `data/audio/library/`. The library now refuses any id that is not a plain `[A-Za-z0-9_-]` name (`400 Invalid track id`) in every operation, and imported tracks get an id derived from a hash (`fed_<24 hex>`). Tracks imported earlier keep working under their old ids; an index entry with an unsafe id can only be deleted.
- **Imported audio tracks wait for your approval** - A track is code that runs in your browser when played. Tracks from peers (import, sync, `audio_share`) are now checked field by field, need a valid wallet signature like imported memories (`FEDERATION_REQUIRE_SIGNATURES=false` turns that off), record the server they came from, and show a Review badge instead of a player: until you approve a track on its page it is not played, rendered or shared again. Tracks imported before this release wait for approval too. Peers without a wallet export unsigned tracks, which are now refused by default.
- **Token-gated import and sync are owner actions** - `/api/federation/gated/memories/import`, `/gated/memories/sync/:peerId`, `/gated/audio/import` and `/gated/audio/sync/:peerId` let any wallet above the token threshold write to this server or make it sync; they now also need the admin role, like the ungated routes. The gated exports are unchanged.
- **Public federation status no longer lists wallets or block reasons** - `GET /api/federation/relay/status` and `/status` returned the addresses and labels of every wallet, the relay auth wallet and its balance to any caller, and the peer reads returned the owner's reason for a block. Those fields now go to admin callers only (the web UI and local `curl` are unaffected).
- **Federation owner actions need the admin role** - With `FEDERATION_AUTH_MODE=off` (the default), anyone who could reach `/api/federation/*` could make the server send, sync, publish, pin or import: audio import, sync and publish, memory sync, publish and bootstrap push/fetch, the IPFS pin, unpin, import and publish routes, the marketplace writes, `/peers/connect-by-id`, `/secure-message` and `/verify-peer`. These now require the owner (the web UI already signs in) or a caller on the machine itself; `FEDERATION_ADMIN_TOKEN` also works once a `FEDERATION_AUTH_MODE` is set. Peer protocol routes are unchanged; `/audio/export` now asks for a `verified` or `trusted` peer, as the memory export does
- **Local callers are checked properly** - A request counts as local only when the connection is loopback, no proxy header names a client elsewhere, `Host` names this machine and any `Origin` is a loopback origin. Behind a reverse proxy on the same host every caller used to count as local, and local callers are federation admins
- **Token-gated routes need proof of the wallet** - `/api/federation/gated/*` accepted any wallet address in a header. Callers now request a challenge (`POST /api/federation/token-gate/challenge`), sign it with the wallet and send `X-Wallet-Challenge` and `X-Wallet-Signature`; see docs/FEDERATION.md
- **Peer messages respect trust levels** - `memory_query`, `memory_share`, `audio_query` and `audio_share` messages are refused unless the sending peer is `verified` or `trusted`
- **Federation requests are checked where they are sent** - Every request to a peer, bootstrap node or the relay hub now passes one endpoint check at the moment it is made, so an address already stored in `peers.json`, `bootstrap-nodes.json` or the DHT routing table is refused too. The check now covers IPv6 (loopback, link-local, unique-local, unspecified, IPv4-mapped; every bracketed IPv6 address used to pass), decimal, hex, octal and short IPv4 forms, names without a dot and local-only suffixes, and URLs with credentials. Only the origin of an endpoint is stored and requested, and redirects are not followed: add a peer by the URL it finally answers at. LAN or loopback peers need `FEDERATION_ALLOW_PRIVATE_ENDPOINTS=true` or an entry in `FEDERATION_ENDPOINT_ALLOWLIST` (hosts or exact origins); `RELAY_URL` may still be a private address. Names are not resolved, so DNS rebinding remains a documented limit ("SSRF Protection" in `docs/FEDERATION.md`)
- **A known peer's address changes only by you or by its own signature** - A bootstrap node's peer list (with or without a key), an unsigned DHT announcement, a `find-node` answer, a lookup by node ID or a bootstrap node answering under another peer's server ID no longer move a known peer, and a report that another server lives at a peer's address no longer deletes that peer. The address changes when you add the peer again, or when the peer announces a new one signed with the key on record. A relay-only peer therefore stays relay-only until you add it by URL, and a peer recorded without a public key no longer takes the first key someone reports for it: enter the key with `POST /api/federation/peers/neo4j` or remove the peer so that it is added again
- **DHT routing table entries are validated** - A node enters the table only if its ID is the hash of its key and its endpoint passes the check. Unsigned descriptions (`find-node` answers, requesters) can add a node but never change or evict one
- **`POST /api/federation/ping` no longer raises a peer's health score** - Any caller could name a peer and push its score up. Health and "last seen" now change only on this server's own checks, messages and relay presence
- **Peer requests are signed for one server, one route and one use** - A peer proved who it was with a signature over its server ID and a timestamp only. Any server that received such a request could present the signature to a third server for 5 minutes and export or import there as the sender. The proof now also covers the recipient's server ID, the request method and path, and a nonce (`X-Federation-Proof`, `X-Federation-Nonce`, `X-Federation-Timestamp`), is checked on receipt and is accepted once; data messages that arrive through the relay carry the same proof, and an encrypted `/message` is accepted once while fresh. **Both servers need this release to exchange memories and audio.** For a peer that has not updated yet, set `FEDERATION_ALLOW_LEGACY_PEERS=true`: it accepts and sends the old signature and accepts the old export format. It is off by default; see "Mixed versions" in `docs/FEDERATION.md`
- **Imported memories and tracks must be the ones the peer's manifest was signed for** - An import checked the signature on an export's manifest but never compared the items with it, trusted the content hash each item claimed, and did not check that the export came from the server that sent it. A peer could change, swap or add items under a valid manifest, pass on another server's export, or wrap its own items in a manifest your server had signed. Exports now list a hash of every stored field of each item; the importing server recomputes it and the content hash, refuses items the manifest does not list, and accepts an export only from the peer it asked or the peer that pushed it. The wallet signature on an item now covers the whole item (a track's code included, where it used to cover a hash the sender supplied) and must come from the wallet the manifest names
- **A peer asking for an export can set its filters, nothing else** - Filters in a peer's `memory_query` or `audio_query` message went to the export unchecked, so a peer could switch signing off, choose which of your wallets signed (and so learn which wallets you hold), or have arbitrary values recorded in the manifest your server signs. Only the documented filters are read now, the limit is capped at 10000, and exports are always signed with your first wallet
- **Peers verified by an older release must be verified again** - Releases up to 0.17.5 marked a peer `verified`, the level that opens memory and audio transfer, without checking a signature. Updating resets every `verified` peer to `seen` (core migration `011`, which changes only those peers in `data/federation/peers.json`) and the Federation page marks them **Re-verify**: press Verify on each, or set the level yourself. `trusted` and blocked peers are untouched. The peer record does not say who set `verified`, so a level you set by hand is reset as well
- **A known peer's key is not replaced by a report** - A relay join, a bootstrap node's peer list, a DHT announcement or an endpoint that reports a known server ID with a different public key is ignored (adding by endpoint answers `409`) and raises a notification; the peer keeps its key, address and trust. The owner can enter a new key with `POST /api/federation/peers/neo4j`, and a configured bootstrap node still at its endpoint may bring one; trust then starts again and a block stays
- **Relayed data messages pass the trust gate** - `audio_query` and `audio_share` arriving through the relay now need what the HTTP export routes need: a known peer at `verified` or `trusted` whose signed identity (`requesterSignature`, `requesterTimestamp`) is in the payload. Before, any peer on the relay was answered
- **Malformed relayed messages are refused** - A chunked payload that is not JSON or is over `FEDERATION_MAX_BODY_SIZE`, a message without a payload and a handler that throws are answered with an error instead of throwing out of the socket listener
- **Peer verification checks a real signature, and a peer can no longer verify itself** - Two ways led to trust level `verified` (which lets a peer export shared memories and audio) without proof. `/verify/challenge` and `/verify/complete` were open to any caller, who could raise its own trust with a proof it supplied itself, as often as it took; both routes are removed. And the owner's `/verify-peer` reported a peer verified as soon as it answered, without reading the answer. Verifying is now something your server does to a peer: it sends a random challenge made for that one request to the peer's `/verify/respond` and raises trust only when the returned signature, over that challenge and both server IDs, matches the public key already on record, so an answer cannot be replayed, passed off as another peer's or reused at another server. A failed verification leaves trust alone and says why. The Federation page's peer list has a **Verify** button for it. Mixed versions: verifying a peer on 0.17.5 or older fails with `The peer runs an older release whose answer cannot be checked` until that peer updates (you can still set its trust level by hand), and an older server's verification of an updated one fails with `Failed to get challenge from peer`. Peers an older release marked `verified` keep that level: verify them again, or lower it, if you did not check them yourself. `FEDERATION_CHALLENGE_TTL_MS` is no longer read (challenges are not stored). A malformed signature or public key from a peer is now refused instead of raising an error. See docs/FEDERATION.md
- **Pinned, verified ffmpeg download** - The ffmpeg auto-download now fetches pinned ffmpeg 9.1 builds for Linux, Windows and macOS (x64 and arm64) and refuses any archive whose SHA-256 does not match the publisher's checksum, instead of unpinned "latest" URLs with no checksum. Linux arm64 and macOS now also get ffprobe. Concurrent callers share one download, only https is followed, and only the ffmpeg and ffprobe entries are extracted. Other platforms download nothing and are asked to install ffmpeg (503). The verified-download code is shared with the Splash runtime.
- **Requests are authorised before their body is read** - The owner, degraded-mode and feature gates now run before the JSON body parser, so a request without the owner key is refused without the server first parsing up to 16 MB of body (the image generation route's cap). Authorised requests are unchanged.
- **Hidden-content scan for plugins and PRs** - `server/lib/content-scan.js` looks for what a reviewer reading code would miss. Unicode direction overrides that make code read differently than it runs, and symlinks pointing outside the tree, are errors. Zero-width and other invisible characters (emoji joiners excepted), long base64 or hex runs, unexpected binaries and submodules are warnings. Plugin install and update scan the code before it reaches the plugins directory: errors refuse the install and warnings are logged and shown in the plugin manager. PR Checks runs `scripts/scan-diff.js` on what the PR adds (`npm run scan`, also `--tree <dir>` and `--tracked`)
- **Locality checks read `Sec-Fetch-Site`** - A browser request counts as coming from this machine only when its `Sec-Fetch-Site` is `same-origin` (the app itself, also behind the Vite dev proxy) or `none` (an address typed into the browser). A page on another site or on another port of this machine, or a sandboxed frame such as the audio preview, could otherwise send a `GET` without `Origin` that passed the owner key auto-unlock, the federation local role, `requireLoopback`/`requireLocalOrAdmin`, MCP over HTTP or the sign-in terminal checks. Clients that send no such header (curl, the CLI, MCP clients) are judged as before.
- **Blocking a peer now works** - Block and unblock wrote only the Neo4j copy of a peer while every trust check read `data/federation/peers.json`, so a blocked peer that was verified or trusted kept exporting and importing, and the next bootstrap or relay join undid the block in Neo4j too. Peers, trust and health now live in one store (`peers.json`) that the trust checks and the Federation page's routes both use; Neo4j keeps a copy for the trust graph that is reconciled from it, including after Neo4j was down. A blocked peer is refused for export, import, encrypted and relayed messages and sync, and stays blocked through bootstrap, relay joins, DHT announcements, verification (`/verify/complete` could move a blocked peer to `verified`), health checks, being deleted and restarts, until you unblock it. Blocks made earlier (stored in Neo4j only) are picked up on the first start with Neo4j running; a block that discovery had already undone has to be made again. See docs/FEDERATION.md
- **Trust-gated peer requests must be signed** - `/memories/export`, `/memories/import` and `/audio/export` accepted any `requesterId` while `FEDERATION_AUTH_MODE` was off, so a caller could name a verified peer. The signed identity headers that peers send since 0.17.0 are now required in every auth mode. Peers older than that get `401`; set `FEDERATION_ALLOW_UNSIGNED_PEERS=true` to keep admitting them while auth is off
- **Peer changes no longer need Neo4j** - Listing, adding, trusting, blocking and deleting peers on the Federation page work while Neo4j is down, and deleting a peer removes it everywhere (it used to stay in the store the trust checks read). Setting a trust level on a blocked peer answers `409`: unblock it first. Verifying a `trusted` peer no longer lowers it to `verified`, and the health score moves by one rule (+0.05 per successful check, ping or message, -0.1 per failure)
- **Remote nodes can no longer set a peer's trust** - a federation peer's trust level and protected flag were copied from manifests and peer lists received from other nodes, so a remote node could mark itself or other peers as trusted (or blocked, or protected). Trust and protection now come only from your own actions and the server's built-in bootstrap configuration; existing peers keep the levels they already have, so review them on the Federation page
- **Credential files are owner-only** - The federation signing key (`data/federation/identity.json`), the relay session token (`data/federation-session.json`), `data/ai-providers.json` (and its pre-v2 backup), `data/neo4j.json`, `data/ipfs.json` and `data/wallets/settings.json` were written readable by every local user (0644); they are now written 0600, and each browser profile directory is created 0700. On start the server makes every credential file listed in `server/lib/secret-files.js` that group or others can read owner-only again and logs each one it changed (nothing on Windows), and `npm run doctor` has a **Secret files** check in place of **Wallet file** that flags any that are still open.
- **Federation sync state is owner-only** - `GET /api/federation/memories/sync/stats`, `/memories/sync/states`, `/memories/sync/:peerId` and `/audio/sync/stats` answered any caller while `FEDERATION_AUTH_MODE` was off, telling them which peers this server had synced with, when and how much. They now need the admin role (the owner or a local caller), like the sync actions; Audio › Sharing, which reads the audio stats as the owner, is unchanged.
- **`.env.example` lists the federation size and rate limits** - `FEDERATION_MAX_BODY_SIZE`, `FEDERATION_MAX_MEMORY_IMPORT_SIZE` and the three `FEDERATION_RATE_LIMIT_*` variables were read through a helper (`boundedBytes('NAME', ...)`) that the env-example guard could not see. The guard now reads such helpers, and fails on any other computed `process.env[...]` read it cannot see through.
- **Server ports documented** - void-server listens on 4420 under PM2 (`npm start`, the setup and run scripts) and on 4401 in the Docker image and when started without PM2 and without `PORT` (`npm run start:lite`). Neither changes; README, `.env.example`, FEDERATION.md and REMOTE-ACCESS.md (which used 4401 for native installs) now say so, and a guard test keeps the files that name the ports in step.
- **Runtime secret scrubber** - `server/lib/scrub.js` redacts API keys (`sk-…`), JWTs, PEM private keys, GitHub tokens, AWS access key ids, `Authorization: Bearer` tokens, 12+ word BIP39 phrases and every value the server registers as secret (owner key, `ADMIN_TOKEN` and other credential env vars, AI provider keys, decrypted wallet values) as `[redacted:<kind>]`. It covers console output (and so the PM2 log files), the live log relay, the PM2 log stream on the Logs page, error responses and prompts sent to AI providers (prompts lose only registered secrets and key shapes; ordinary text is untouched)
- **One error handler for every core router** - The features, system, media quality, media analysis, renders, policy, queues and client error routes no longer answer errors with their own handlers: they use the shared one (with their own 500 message, decode-failure 422 and extra fields where they had them), so their error messages and log lines are now scrubbed of secrets and the home directory, log lines name the request id, and a response that already started is ended instead of failing again. Statuses and response fields are unchanged.
- **One module answers "is this request from this machine"** - `server/middleware/locality.js` now holds every locality check as named predicates, with a table of what each reads and who calls it: the strict `isLocalRequest`/`isLocalHttp`/`isLoopbackSocket` (socket address only, never `req.ip`; used by `requireLoopback`, `requireLocalOrAdmin`, the sign-in terminal and MCP over HTTP) and the `TRUST_PROXY`-aware `isLoopbackClient`/`isLocalClient` (federation local callers and `GET /api/owner/key`). No check got looser. The strict check now also refuses a request whose `Forwarded` or `X-Real-IP` header names a non-loopback client (before, only `X-Forwarded-For` was read), and no longer accepts numeric spellings of 127.0.0.1 (such as `127.1`) or an empty port in `Host`; `GET /api/owner/key` now also refuses a non-loopback `Origin`, as federation already did; `X-Forwarded-For` and `X-Real-IP` entries must be bare addresses everywhere
- **`ADMIN_TOKEN` compared in constant time everywhere** - `requireLocalOrAdmin` (AI preset and assignment edits) compared the bearer header with `===`; it now uses the same constant-time check as `requireOwner`
- **`FEDERATION_ADMIN_TOKEN` and auth mode** - `.env.example` now says what the federation docs already did: the token is only read once `FEDERATION_AUTH_MODE` is set; with the mode off, federation admin actions take the owner credentials, `ADMIN_TOKEN` or a local caller

### Fixes

- **Walkthroughs page crash** - The scenario list omitted `target` and `phases`, so the Walkthroughs page threw while rendering a scenario row; `listScenarios` now includes both
- **One PM2 daemon** - The npm scripts (`npm start`, `stop`, `restart`, `logs`, `status`, `kill`) no longer set `PM2_HOME=./.pm2`; like the setup/update/run scripts, the docs and the server's own pm2 calls, they use PM2's default home (`~/.pm2`, or `$PM2_HOME` when set), so the two could not start duplicate daemons. If you previously started the app with `npm start`, stop that daemon once with `PM2_HOME=./.pm2 npx pm2 kill`
- **Graceful shutdown completes** - PM2 `kill_timeout` for `void-server` is now 12s (was 5s, below the 10s shutdown budget, so PM2 could SIGKILL mid-shutdown). Shutdown also closes the Neo4j driver and stops the backup schedule, federation bootstrap timer and relay connection, peer health checks and DHT refresh (new `stop()`/`closeNeo4j()` hooks that never create a service just to stop it)
- **Reload after update** - The post-update poll used `/api/health`, which does not exist, so the page never reloaded. It now polls `/health`, treats network errors while the server restarts as "not yet", and reloads once the server has been seen down or reports a new version


- **Neo4j crash loop on small Docker VMs** - Default Neo4j memory lowered to 512m heap / 256m page cache (was 1G / 512m, which exceeds a ~1 GiB Docker VM) and moved to the non-deprecated `server.memory.*` settings; override with `NEO4J_HEAP_INITIAL_SIZE`, `NEO4J_HEAP_MAX_SIZE`, `NEO4J_PAGECACHE_SIZE` in `.env`
- **Stale Neo4j status** - Memory status now re-verifies a cached connection, so Neo4j going down after startup shows as disconnected instead of "Connected"
- **Wrong container name in Neo4j help text** - Help now says `docker compose up -d neo4j` (the compose container is `void-neo4j`, not `neo4j-void`)
- **A failing API route no longer stops the server** - an error inside an async route handler (such as a request to a service that is down) was never passed to Express's error handler, so Node treated it as an unhandled rejection and exited. Those errors now get the usual `{ success: false, error }` JSON response. Opening the IPFS page or dashboard with the IPFS daemon stopped was one way to hit this; the IPFS status now just reports the daemon as offline
- **Unknown track ids answer 404** - Reclassifying, updating, rating or deleting a library track that does not exist answered 500; it now answers 404 `Track not found`
- **Neo4j backups fail loudly and export the whole graph** - A failed read during a Neo4j export now fails the backup (and skips pruning older archives) instead of saving an empty "successful" one. A backup that throws no longer leaves snapshots, restores and deletes answering 409 until restart, and a second backup or restore started while one runs is refused with 409. Exports now include federation peers, contributors, voters, memory sync state and the `TRUSTS`, `SHARED`, `VOTED` and `CITES` relationships; exports from earlier versions still restore. Backups use the shared Neo4j connection instead of opening their own.
- **Backup and wallet failures answer with a real HTTP status** - the backup and wallet APIs answered most failures with HTTP 200 and `{ success: false }`, so the request log counted them as successes. They now answer 404 for an unknown wallet, address or backup file, 400 for an invalid seed phrase, 409 when the addresses already exist, 503 when Neo4j is down or Jupiter is not configured, 502 when Jupiter or the Solana RPC refuses a swap and 500 for a failed backup. The Backup and Wallet pages show the same messages as before. A restore that ran but could not restore every item still answers 200 with its errors
- **Backup health check reports failed queries and counts relationships once** - a count query that failed showed as 0 on a healthy-looking card; the check is now marked unhealthy with the query's error. The relationship count used an undirected match that counted each relationship twice
- **Request body limits** - Federation memory imports now accept JSON up to 10 MB and messages and audio imports up to 5 MB (`FEDERATION_MAX_MEMORY_IMPORT_SIZE`, `FEDERATION_MAX_BODY_SIZE`); they were cut off at 100 kB. Uploaded backup restores accept exports up to 64 MB, parsed only after the owner check. The limits live in `server/middleware/body-parser.js`; plugin `bodyLimit` works as before
- **IPFS uploads and directory pins** - A `.json` file uploaded to `POST /api/ipfs/pin/file` is pinned as its raw bytes instead of failing, and its temp file is removed even when pinning fails. `POST /api/ipfs/pin/directory` now only pins an existing directory inside the data directory (`VOID_DATA_DIR`), refusing sibling directories and symlinks that lead out of it
- **Clearing a chat removes its turn logs** - Old prompts (including recalled memories) no longer stay listed under the chat's turns after it is cleared
- **Core plugins can no longer be uninstalled** - Every plugin under `plugins/` now counts as built-in (it ships with and updates with void-server), so the Plugin Manager no longer offers Uninstall for mud, discord, finetune or animation and the server refuses to uninstall or update any of them. Only plugins in `data/plugins/` can be uninstalled or updated. The stale hardcoded list (which named a wallet plugin that no longer exists) is gone.
- **Federation advertises the wallet again** - The `wallet` capability now follows the Wallet feature (Settings › Features) instead of looking for the removed wallet plugin directory.
- **Catalog installs fetch the latest release** - Installing a plugin from the catalog uses its latest GitHub release, falling back to the catalog's pinned version when the lookup fails.
- **Dev-mode API 404s** - In development, unknown `/api` and `/health` paths were forwarded to the Vite dev server (with the request's `Authorization` header) because the client proxy used an option the proxy library no longer reads; they now stay on the server. Unknown API paths answer a JSON 404 in every mode and for every method
- **DHT stays off in relay mode** - `/api/federation/dht/*` requests no longer start the DHT service (bootstrap plus hourly refresh job) unless `FEDERATION_MODE=dht`. In relay mode `GET /dht/status` reports `enabled: false`, `GET /dht/nodes` is empty, and the DHT lookup, announce, peer-push, find-node, bootstrap and `peers/connect-by-id` routes answer `409 DHT is disabled`. DHT mode works as before
- **Bootstrap node list de-duplicated** - Adding a bootstrap node no longer writes the built-in node into `data/federation/bootstrap-nodes.json`, so it is no longer duplicated on each add or contacted twice per discovery cycle; existing copies are removed from the file on load. The built-in relay/bootstrap URL now lives in one module (`server/services/federation/bootstrap-nodes.js`)
- **Federation cleanup and documentation** - Switching federation off now also cancels the DHT's pending first bootstrap (switching it back on schedules it again), and the peer service no longer logs "initialized with Neo4j backend" when Neo4j could not be reached. Removed unused code: the relay broadcast receiver, a DHT-mode check the relay never reaches, `DHTService.addBootstrapNode`, the `role` option of the federation auth gate and an alias in the memory sync routes; the relay routes share one "relay client not initialized" check and clear the session through the relay client. `docs/FEDERATION.md` now describes the security model as the code stands: a route access table made from the router (`node scripts/federation-access-table.js --write`, checked by a unit test), auth modes and tokens (token mode shuts out other void-servers, which send no token), how each trust level is reached, what the relay hub is trusted with, residual risks, an upgrade note for mixed versions and one table of every federation setting. `docs/SECURITY.md` and the January federation audit (now with a status table) were brought in line
- **One path for outbound peer requests** - Every request to a peer, a bootstrap node or the relay hub's REST API now goes through one helper (`server/services/federation/peer-http.js`): same requests as before, but an answer that is not JSON or is larger than the federation body limits (`FEDERATION_MAX_BODY_SIZE`, `FEDERATION_MAX_MEMORY_IMPORT_SIZE` for memory exports) is reported as a failed request instead of an unhandled error
- **Relay-only peers fail clearly** - Syncing memories or audio with, verifying or messaging a peer known only through the relay (`relay://...`) now answers at once with "This peer is reachable only through the relay; direct sync needs a reachable address" instead of a generic fetch error. Requests are not carried through the hub (docs/FEDERATION.md, Relay-only peers, says why); the unused relay senders and chunked-transfer sender were removed
- **A peer keeps its direct address** - Seeing a peer on the relay no longer replaces the URL it was added with by `relay://...`, which made a reachable peer impossible to sync with
- **Federation starts at boot** - The relay connection, peer discovery and peer health checks (the DHT in DHT mode) now start in the background once the server listens, instead of waiting for someone to open the Federation page. Skipped while the Federation feature is off or with `FEDERATION_AUTOSTART=false`; a failure is logged and never stops the boot.
- **DHT bootstrap works between void-servers** - `POST /api/federation/ping` now returns the server's public key (and capabilities), which DHT bootstrap needs to derive the node ID. The DHT is initialised once however many places ask for it, and a lookup stops after a fixed number of rounds.
- **The built-in bootstrap node follows `RELAY_URL`** - It is the configured relay hub's origin instead of always the ClawedCode hub.
- **Peer discovery writes once per cycle** - A discovery cycle saves the peer list (and copies changed peers to Neo4j) once, only when something changed, and leaves known peers' health alone.
- **No "Owner key required" dialog on the first visit** - In a browser that had never opened the app (every new install), the first API calls went out before the automatic unlock on the server machine had answered, so the Dashboard opened behind an "Owner key required" dialog and the plugin list failed to load until a reload. Requests from a browser without a stored credential now wait for that one unlock request; other devices are still refused and shown the sign-in dialog
- **Setup no longer waits forever for Neo4j** - `setup.sh` and `setup.ps1` wait up to 3 minutes for the Neo4j container, then continue with a warning instead of hanging; the app starts without Neo4j and says so. Their closing summary names the next step (the Dashboard's Getting Started card and Settings > AI > Setup), and the setup and run scripts no longer list an Ollama address they did not start
- **First-run docs match the install** - The README quick start gains a "First Chat and First Memory" step and the Windows setup command. `docs/CHAT.md` and `docs/MEMORIES.md` no longer send you to ports 4480 and 4421 (the app is at 4420, the Neo4j Browser at 7474), and describe Neo4j as started by the setup script instead of a separate install
- **Unit test runs can no longer hang** - `npm run test:unit` gives every test a 2-minute limit and ends each test file's process when its tests finish, even if a server or timer was left open. A failure now fails the run by name instead of hanging it until CI cancels the job. The feature routes test that caused this closed its server only after removing a directory that an audit write was still filling. It now closes the server, waits for audit writes and then removes the directory, in one hook.
- **Live server logs miss no newly created log file** - Following the PM2 log file no longer relies on `fs.watchFile`. That function only reported changes after its own first check, which ran in the background, so a log file created before that check finished was never followed.
- **Fine-tune jobs created in the same millisecond keep their queue order** - Each job now gets a strictly later `createdAt` than the one before, so the queue no longer starts the second job first.
- **IPFS config on first start** - Concurrent first-time loads of the IPFS config share one initialization, and the template is written atomically, so a fresh install no longer crashes at boot with "Unexpected end of JSON input" when two callers read `data/ipfs.json` while it is being created
- **Jobs show the server's time zone** - `GET /api/jobs` returns `timeZone`, and Settings → Jobs names it. When the server and the browser are in different zones (a PM2 daemon or container running in UTC, for example), it warns that schedules such as `0 0 * * *` fire at that time in the server's zone. Set `TZ` in the server's environment to change it
- **Form labels name their fields** - 67 labels across the browser profile, template, variable, memory maintenance and Neo4j settings, snapshot, IPFS, wallet, audio, logs, ASCII and verify pages now point at their inputs with `htmlFor`, so screen readers announce each field and clicking a label focuses it. Captions over read-only values or groups of controls became plain text or name their group, and the preset Fallbacks caption no longer wraps the list's buttons in a label. A unit guard fails on any new label that names no control
- **New memories no longer overwrite existing ones** - Memory ids were `mem_<count+1>`, so after a delete (or when two memories were created at once) a new memory reused an id in use and silently replaced that memory. New memories now get a random id (`mem_<uuid>`) and are written with create-only semantics, so a taken id is a 409 instead of an overwrite. Existing `mem_NNN` ids keep working everywhere. Creating a memory while Neo4j is down now fails with 503 instead of reporting a memory that was never saved.
- **Complete memory filter results** - `GET /api/memories/filter` runs every filter (category, stage, tags, minimum importance and the new `scope`) in the Neo4j query instead of filtering a capped page afterwards, so results are no longer silently incomplete, and `stage=0` now filters. It pages with `limit` (default 50, at most 500) and `offset`, accepts `sort`/`order`, and adds `total`, `limit`, `offset` and `hasMore` to the response; a malformed filter answers 400
- **Shared list paging** - `GET /api/memories` pages with `offset` (and accepts the `/filter` filters), reports `total`, `limit`, `offset` and `hasMore`, and its `statistics` (like `/api/memories/stats`) now count every memory instead of the returned page or the first 1000; `limit=0` still returns everything. Chat message lists, backup history, the audit log, browser error reports, federation marketplace/IPFS lists and memory recall/related lists parse `limit`/`offset` with the shared helper: a malformed value answers 400 instead of being ignored, and a limit above a route's cap still means the cap
- **Memories list loads page by page** - The Memories tab no longer loads every memory at once: it shows 50 and loads the next page as you scroll (or with Load more), keeping your place. The category and scope filters run on the server over all memories (the category filter used to stop at 50, the scope filter only saw what was loaded), the header counts come from the server, and editing a memory updates it in place instead of reloading the list
- **Memories saved without an embedding are found by vector search again** - A memory saved while the embedding model was down had no vector and stayed out of vector search for good. The Hygiene tab now counts these with the memories a model change left behind, and Re-embed embeds them. Memories with no text are not counted
- **Memory responses no longer carry embedding vectors** - The list, filter, get, related, create, update, search and maintenance responses under `/api/memories` leave out each memory's `embedding`, which made them much larger. The vector stays in the graph: editing a memory keeps it, a vector in an update body is ignored, and backups, federation sharing and the MCP tools are unchanged
- **The memory graph is bounded** - `GET /api/memories/graph` now returns the 2,000 most recent memories with only the fields the Visualization tab shows, not every full node, and sets `truncated` when there are more. The tab shows a notice when it does. User names, mention counts and relationship counts in the graph now display correctly. The maintenance summary counts in the graph instead of loading up to 10,000 memories
- **A memory update can no longer overwrite another memory** - `PUT /api/memories/:id` copied an `id` from the request body, so a body naming a different memory wrote over that one. The path id is now the only id written; a body id that does not match it is a 400. (Creating a memory with a taken id was already a 409, never an overwrite.)
- **Backup restore rejects a non-string `fileName` with 400** - `POST /api/backup/restore` with a number, array or object as `fileName` crashed the route with a 500; it now answers 400 `fileName must be a string`.
- **Ritual signing answers 404 for an unknown wallet** - `POST /wallet/api/wallet/sign-ritual` answered 400 when no wallet holds the public key, where `/sign` and the other wallet routes answer 404; it now answers 404 too.
- **Backup e2e health check matches the route** - The "Run health check" scenario expected `success: true` even with Neo4j down; it now checks the route's real answer (`success` equal to `healthy`, stats when healthy, the reason when not).
- **Animation plugin uses the core error handler** - Its routes had a handwritten error handler; they now mount the core one, exposed to plugins as `ctx.lib.createErrorHandler`, with the same statuses, the same "Animation request failed" for a 500 and the same line, origin, reasons and errors fields, plus the core secret scrubbing of error messages.
- **The memory editor shows and saves plain-string content** - A memory whose `content` is a plain string (the older shape, still accepted from imports and the API) opened with an empty content box. The editor now shows that text, and saving leaves content out unless it was edited, so changing tags or scope never rewrites or re-embeds the content. A `PUT /api/memories/:id` with a string `content` now updates the text instead of scattering its characters into the content object.
- **`npm run migrations` respects `minServerVersion`** - Data migrations are no longer run for a plugin that needs a newer void-server than the one installed (the server would refuse to load it); it is skipped with a log line
- **MUD engine** - resting no longer fails with an error (it now restores full HP as intended), and using a navigation item (one that reveals the exits) no longer fails with an error. Enemy attack choice and loot drops now come from the dice roller, so they follow its seed like every other roll. Using a potion or other consumable now removes one copy from the inventory; before, used items were never removed, so a single potion could be drunk forever.
- **MUD staging queue count** - The pending count is now read from the staging entries, so it never reports a finished batch as pending (or a discarded one as waiting). The `VOID_MUD_FAKE_AI` test seam moved to `plugins/void-plugin-mud/support/` so the Docker image includes it, and the MUD HTTP tests bind loopback only.
- **Neo4j connections no longer leak while the database is down** - The Neo4j service keeps at most one driver, concurrent callers share one connection attempt, a failed attempt closes its driver, and while Neo4j is down availability checks reuse the last failure for a few seconds instead of opening a new driver on every call. A query that hits a dead connection now marks the memory system unavailable (so fallbacks and System Health report it honestly), and it reconnects on its own when Neo4j returns. The unused `transaction()` helper, which never rolled back or closed its session, is removed.
- **One error path for every route** - Route errors all go through the JSON error handler. The AI settings, chat, prompt run, owner sign-in/password and audit routes now answer an error that carries a status (a 400 or 404, for example) with that status instead of always 500, and still show the scrubbed message of an unexpected error. The handler also removes the home directory from messages, keeps a corrupt `ai-providers.json`'s `CONFIG_CORRUPT` code everywhere, and ends a stream (such as a server-sent event response) that fails after it started instead of leaving it hanging. Plugins can keep using `ctx.lib.asyncRoute`, which is now optional.
- **Pages no longer scroll sideways** - Pages that were wider than the screen now stay inside it on desktop and on phones. On Walkthroughs, the scenario and session cards stay inside their column: long descriptions are cut short and the buttons wrap. The Logs page uses the shared tab bar, which scrolls inside itself. On Plugin Manager, the plugin cards wrap their buttons. On Templates and Variables, the ID badges and buttons wrap. On Memories, the search filters, the Snapshots header and the Neo4j settings buttons wrap. On phones, tabs and small icon buttons now have a touch area of at least 44 px.
- **Plugin pages follow their mount path** - Plugin pages now get their API path from the host (`usePluginApi()` from `@void/contexts/PluginContext`), so moving a plugin to another mount path no longer breaks the Animation, Discord, Fine-tune and MUD pages. Their separate toast-on-error request wrappers are replaced by the one core helper, with the same error toasts. Plugins that hardcode their API path work as before. The "Client Rebuild Required" and no-interface plugin pages now show the plugin's configured title instead of its package name.
- **Plugin installs no longer block the server** - Installing a plugin from a git URL cloned it synchronously, freezing every request until git finished. The clone now runs in the background with a timeout and `--` before the URL, and the URL and branch are validated first, so neither can be read as a git option.
- **Plugin downloads and update checks have a deadline and size cap** - Release downloads (5 minutes, 200 MB) and GitHub release lookups (15 seconds, 1 MB) can no longer hang or grow without limit, and a garbled GitHub reply no longer crashes the server. A plugin whose `manifest.json` does not parse is refused at install, and its update check reports the error instead of failing the request.
- **Plugin manager split into `server/services/plugin-manager/`** - `server/plugins.js` is now config, catalog, releases, install and updates modules. The plugin loader and manager share one `manifest.json` reader, the Plugins page lists plugins with one directory scan, and unused helpers and git-submodule checks are gone.
- **Plugin nav icons no longer pull lucide's whole icon map** - The icons plugin manifests name for their nav entries and items (in-tree and user-installed plugins) are now imported statically at build time, so the sidebar no longer fetches the 221 kB icon-map chunk on every page load; a name lucide does not know is reported as a build warning and still renders as a box at runtime. The icon picker no longer offers names lucide lacks (`cube`, `tool`, `magic`) or lists icons twice, and offers `wand-sparkles` in place of the deprecated `wand-2`.
- **Plugin management routes** - The `/api/plugins` routes move from `server/index.js` to `server/routes/plugins.js` with the same URLs, responses and owner checks. Client rebuild events (`plugin:rebuild:complete`/`failed`) now reach owner sockets only, and enabling or disabling a plugin no longer rebuilds the client in Docker: the bundle holds every installed plugin whether it is enabled or not, and the change applies on restart as before.
- **Plugin mount paths are validated** - Saving a plugin's configuration with a new mount path now requires one URL segment of letters, digits, `-` or `_` that no core page or API (`/settings`, `/api`, `/assets` and so on) and no other plugin uses; anything else answers 400 and nothing is saved.
- **Server log streaming under PM2** - The Logs viewer's server stream reads only the end of `logs/server-out.log` at startup and then only new lines, without blocking the server, and keeps following the file after it is rotated or truncated.
- **Rebuild hint matches the install** - A plugin page missing from the client bundle shows the rebuild command for the way void-server runs (Docker, the Vite dev server under PM2, or a built client under PM2) instead of always the Docker one.
- **Dead code removed** - The unused `CONTENT_DIR` default (and its `.env.example` entry), a duplicate pair of plugin config helpers and an unused nav-config helper are gone from `server/index.js`.
- **Plugin update no longer deletes the plugin when the download fails** - The update used to remove the installed plugin before downloading the new release, so a failed download, extraction or scan left no plugin at all. The new version is now installed beside the live one and swapped in only on success, keeping the plugin's `data/` directory
- **Output policy pattern check** - The regex timing probe (Settings › Policy) is retried up to three times, and a pattern is rejected as catastrophic only when every attempt times out, so a busy server no longer rejects safe patterns such as `[a-z]+@[a-z]+\.com`
- **Chat prompts keep history on its own lines** - A list section such as `{{#chatHistory}}{{.}}\n{{/chatHistory}}` now renders its body once per item, so the last history line no longer runs straight into `User:`. Values inserted into sections are also taken literally: a memory or message containing `$&` or `$1` is no longer mangled
- **Prompt values are never read as templates** - Building a prompt used to substitute `{{name}}` tags found inside values already inserted, so a memory, a chat message or a variable's content containing `{{systemPrompt}}` or another variable name pulled that variable into the prompt. Values are now inserted exactly as they are. Also, a `{{name}}` with no value now renders as nothing instead of staying in the prompt as `{{name}}`, and a stored template with syntax errors fails to build with the error's line and column instead of sending raw tags to the model
- **Rendered video soundtrack length** - code-to-video renders with audio now cut the soundtrack at the video's exact length (frames ÷ fps) instead of relying on ffmpeg's `-shortest`, which could run past the last frame when frames were rendered slowly
- **Wallet token logos, wallet API 404s and Discord `/archive` limit** - A migration rewrites old `/wallet/assets/` token logo paths in `wallets/known-tokens.json` to `/tokens/`, so logos load on installs that predate the move. Unknown `/wallet/api/` paths now answer a JSON `{ success: false, error }` 404 in production instead of the app's `index.html`. `ctx.lib` gives plugins `parseLimit`, `parsePage` and `pageResult`, and the Discord `/archive` limit uses them (1 to 500, matching its error message).
- **A corrupt federation session file no longer risks stopping the server** - the relay client's connect handler authenticated inside an async socket listener, so a throw there (an unreadable `data/federation-session.json` or `data/federation-settings.json`) became an unhandled rejection. It is now logged and reported as a relay auth failure
- **`SOLANA_RPC_URL` is honoured without a Helius key**. Before, an operator-precedence slip meant a configured RPC URL was ignored unless `HELIUS_API_KEY` was also set. Without the key, the Helius URL was built with `api-key=undefined`.
- **The DHT's advertised local endpoint defaults to the server's port (4401)** when `PORT` is unset, instead of 4420.
- **Docker image boots out of degraded mode** - The image now ships `scripts/migrate.js` and `scripts/migrations/` (and the MCP stdio entry point), so the core data migrations that run at startup succeed instead of leaving the server in degraded mode with data APIs answering 503
- **Slimmer Docker image and build context** - `.dockerignore` patterns now apply at every depth, so server and plugin test files and plugin screenshots no longer ship, and stale entries are gone; the client's lint/format tooling (ESLint, Prettier, type packages) is dropped from the image while Vite and Tailwind stay for the in-container plugin rebuild
- **Verify page never shows a stale "Signature Valid"** - An invalid base58 character (such as `0`, `O` or `l`) or a key the browser rejects is now an "invalid" result instead of an unhandled error, the result clears as soon as any field changes, and an older verification finishing late can no longer overwrite a newer one. The verify and ASCII generator logic moved into unit-tested `client/lib/` modules, with a test that every block-font glyph has rows of equal width.
- **Memory search no longer hangs on a slow embedding model** - A search (and chat memory recall) waited without limit for the query embedding, and after a restart for the probe that sizes the vector index, so an Ollama that was loading the model or busy with another one stalled it for as long as that took, and a request the model server dropped made the search answer 500. Each wait is now limited to 10 seconds: the search goes on with full-text matching only and reports `embedding-unavailable`, as it does when the model is unreachable, and the index is sized from the stored embeddings or by a later search

### Removed

- **`scripts/migrate-data.js` is gone** - The pre-v0.8 all-in-one data move is done at startup by the core migrations. The one move it alone made, `config/ai-providers.json` to `data/ai-providers.json` (the only path the server reads), is now core migration `010`: it runs once at startup, keeps an existing `data/ai-providers.json`, and keeps the old file as `config/ai-providers.migrated.json`.
- **`POST /api/audio/library/:trackId/mark-used`** - Nothing called it (not the Audio pages, plugins, MCP tools, tests or scripts). Tracks keep their `usedInPosts` field and `GET /api/audio/library?used=` still filters on it. `POST /api/audio/training/generate-batch` stays: the mood training page uses it to number a batch's tracks.
- **Dead memory sync route, HTTP client doc and unused exports** - Removed `POST /api/memories/sync` (it imported a `memories.json` that nothing has written for a long time), the unlinked `docs/HTTP-CLIENT.md` (its still-true parts moved to the shared helpers table in `docs/STYLE-GUIDE.md`), the unused `postJson` helper in `server/lib/http-client.js`, and about twenty server exports and functions with no caller.
- **Unused `/api/ollama` router removed** - Nothing called it; the UI uses `/api/ai/runtimes` and `/api/ai/runtimes/ollama/pull`, which validate model names
- **Git-submodule plugin scripts** - `scripts/plugin-{add,remove,update,status,dev-setup,prod-setup}.sh`, `scripts/lib/plugin-utils.sh` and the `npm run plugin:add|remove|update|status` aliases are gone. There is no `.gitmodules`: core plugins are tracked directories and user plugins install into `data/plugins` from the Plugins page, which is unchanged. `plugins/README.md`, `docs/PLUGINS.md`, `README.md`, `AGENTS.md` and two plugin READMEs now describe how plugins are actually discovered and loaded (entry from `package.json` `main`, client rebuild requirement, no per-plugin `npm install`)
- **Unused federation routes** - `POST /api/federation/peers/neo4j/health-check`, `POST /api/federation/peers/neo4j/cleanup` and `POST /api/federation/token-gate/clear-cache` are gone: nothing in the app, plugins, scripts or docs called them. The duplicate cleanup still runs when the peer service starts and the peer health checks on their schedule, and `POST /api/federation/peers/neo4j/sync` still reconciles the Neo4j peer copy on request

### CI and tooling

- **Unit tests in CI** - PR Checks runs `npm ci` and `npm run test:unit` on Node 20 (the Dockerfile base image); on Node below 22 `scripts/test-unit.js` runs each test file in its own process, avoiding an intermittent "Unable to deserialize cloned data" failure of the older `--test` runner
- **Boot smoke test** - `npm run smoke` (`scripts/smoke-boot.js`) boots the server in lite mode with a temp data dir, a minimal environment and a random port, then checks `GET /health`, that the process stays up, and a clean exit on SIGTERM; runs in CI after the unit tests
- **Configurable data directory** - `VOID_DATA_DIR` relocates `data/` (default unchanged); every server module now resolves it through `server/utils/data-dir.js`, including the few that used the working directory
- **Server lint** - Root `eslint.config.js` with correctness rules only for `server/` and `scripts/` (`npm run lint:server`, reusing the client's ESLint); runs in CI
- **Actions pinned to commit SHAs** - Every GitHub Action in `.github/workflows/` is pinned to a full commit SHA with a `# vX.Y.Z` comment; `tests/unit/actions-pinned.test.js` fails on any tag or branch reference (local `./` actions and `docker://` images excepted)
- **Leak check covers commits and pushes** - `.leakcheck.local` literals now apply to every scanned directory and the root docs; new `--commit-msg`, `--range` (commit messages, author/committer identities and added diff lines), `--identity` and `--remote-url` modes; optional `identity:` and `remote:` directives make commits and pushes fail on the wrong git identity or remote. New `commit-msg` and `pre-push` hooks (the version-tag e2e run is kept), the pre-commit hook also checks the identity, all checks fail closed, and `install-hooks.sh` installs every hook (worktree-aware). Setup is documented in `docs/SECURITY.md`
- **Changelog fragments** - Changes add a file to `.changelog/` (front matter `section:` plus bullet lines) instead of editing `CHANGELOG.md`, so parallel branches stop conflicting. `scripts/changelog.js` previews (`npm run changelog`), validates (`npm run changelog:check`, also run by the unit tests), folds fragments into `[Unreleased]` (`--write`) and cuts a release section (`--release <version>`); see `.changelog/README.md`
- **Client lint routes polling through one hook** - Pages, components and in-tree plugin clients may not import `startInterval` (as well as `setInterval`); the message points to `useVisibleRefetch` and `useSocketEvent`. Ticks that make no requests (a relative-time clock, iframe playback state) are allowed with a reasoned eslint-disable comment. New client helpers: `utils/storage.js` (safe, namespaced, versioned Web Storage), `useSessionState`, and the `shortcuts/` registry; see docs/STYLE-GUIDE.md
- **Client smoke run ignores the Memories list's 503** - `npm run smoke:client` turns off Neo4j on purpose, so the memory API answers 503. The `memory-graph-down` allowlist rule ignored that answer only on `/api/memories/...` paths. It now also covers `/api/memories?...`, which the Memories list requests since its reads stopped falling back to a file.
- **Built-client smoke run** - `npm run smoke:client` boots a throwaway production server (temp data dir, Neo4j/IPFS/Ollama unreachable, federation off) and opens every client route, core and plugin pages discovered from `App.jsx` and the nav manifest, in headless Chrome at desktop and mobile sizes. It fails on console or page errors (outside a small documented allowlist for the dead services) and blank renders, warns on horizontal overflow and on first-load bytes growing more than 10% since the previous JSON report in `tests/e2e/reports/client-smoke/`, and fails on those too with `--strict`. Local only, not in CI; see docs/TESTING.md
- **Deterministic fine-tune and MUD queue tests** - The fine-tune restart test waits for the reattached trainer to report a new step instead of sleeping, and process-exit checks wait for the launcher to go instead of checking once; the MUD queue's stop() test proves an abandoned result is never written without a fixed wait
- **Unit tests no longer fail on a busy machine** - Tests that asserted tight wall-clock limits now check the outcome instead: each regex-safety probe attempt's budget is injectable (`checkPatternSafety(source, flags, { timeoutMs })`) and the catastrophic-pattern test still proves the default budget cuts it off; health probes prove concurrency with a start barrier; audit tests wait on the new `audit.flush()` instead of sleeping; the secret scrubber's linear-time check uses a budget far from both a linear and a super-linear run
- **Release image gated on tests** - The Docker release workflow runs the unit and boot smoke tests first, then boots the built image and checks health, core migrations and a user-plugin client rebuild before anything is pushed; jobs have timeouts, and a manual run with the `dry_run` input (on by default) builds and checks the image without pushing
- **In-tree plugins found by glob** - The unit test runner, client lint, pre-commit hook and ESLint config now pick up every `plugins/void-plugin-*` directory instead of a hand-kept list, so the ascii and verify plugin clients are linted too. `npm run lint:server` now also covers `tests/unit/` and plugin `server/` and `tests/` code and fails on any warning; the unused variables, dead helpers and hook dependency findings this surfaced are fixed
- **Leak check covers the agent docs** - `scripts/leak-check.js` now also scans `client/AGENTS.md` and the repo skills in `.claude/skills/`; `.gitignore` tracks `.claude/skills/` while keeping `.claude/worktrees/` and `.claude/settings.local.json` out
- **Lint enforces the house rules** - Client lint fails on hardcoded colors (hex, `rgb()`/`hsl()` and Tailwind `[#...]` classes; `var(--x, #fallback)` is fine), `alert`/`confirm`/`prompt`, and raw `setInterval`. Server lint fails on `exec` with a template string, `child_process.exec` and `shell: true`. Five files that predate the color rule report warnings until they move to theme variables (tracked in PLAN.md)
- **Polling pauses in background tabs** - Views poll through `startInterval` (`client/src/utils/interval.js`), which skips ticks while the tab is hidden and runs once when it returns: the update check, the federation page refresh, the audio timeline and browser-status polls. Browser-status polls now also stop when the page unmounts
- **Plugin contract test** - Every in-tree plugin is now checked against the documented manifest schema (name, version, capabilities, entries, navigation) and loaded through the real plugin loader into a temp data root, so a broken manifest or entry fails the unit tests
- **Faster, safer PR checks** - Superseded pushes cancel their older runs, jobs have timeouts, the npm cache is keyed on both lockfiles, the lint and build jobs install only the client dependencies, and a new step requires a `.changelog/` fragment unless the PR touches only docs, CI, tests or markdown
- **Dead TypeScript e2e suite removed** - Deleted the unused `.ts` step, page-object and config files under `tests/e2e`, `playwright.config.ts`, `tsconfig.test.json` and the unused `ts-node`, `typescript`, `wait-on`, `@types/node` and `dockerode` dependencies; `pm2` (required at runtime by the Splash runtime control) moves to `dependencies`
- **Client smoke run in iframes** - `npm run smoke:client` sets the owner key in the top frame only, so a sandboxed iframe without `allow-same-origin` (the cards preview) no longer reports a false localStorage error
- **Structural guard tests** (`tests/unit/guards/`) - The unit suite now fails when:
  - a theme misses a themed CSS variable, or the client uses `var(--x)` without a fallback for a variable that nothing declares (theme data moved to `client/src/theme/themes.js`)
  - the code reads an environment variable that the new `.env.example` doesn't document, or `.env.example` lists one that is never read
  - a relative markdown link is broken (fixed one in AGENTS.md)
  - server code gains a new `require()` cycle (three known ones are listed)
  - a core or bundled-plugin route registers outside the owner-gated `/api` and `/wallet/api` prefixes
- **Shared test helpers** - Unit tests get `tmpDir` and `listen` helpers that always remove temp directories and close servers, even when a test fails; about 30 test files that defined their own copies now use them, and the code-that-never-returns render test waits 1 s instead of 3 s
- **Test runs must leave the checkout clean** - `npm run test:unit` and the Cucumber scripts (now run through `scripts/test-e2e.js`) fail and list the files when a run creates, modifies, deletes or reverts a file in the git checkout; files you had already edited are only flagged if the run changes them. Does nothing outside a git checkout. The stale E2E reports that were still tracked are no longer in git (`tests/e2e/reports/` is ignored)
- **Test code refuses a real Neo4j** - `scripts/lib/test-neo4j-guard.js` lets test code connect only to the test instance (`bolt://localhost:4432`) or a URI named in `VOID_TEST_NEO4J_URI`; `scripts/seed-test-data.js` uses it and now defaults to the test instance instead of `bolt://localhost:7687`
- **Fake embedder for unit tests** - `tests/unit/helpers/fake-embedder.js` gives deterministic hashed bag-of-words embeddings through the real embedding service, so tests cover vector search ranking and memory embeddings without Ollama
- **`npm test` runs the unit suite; duplicate E2E scripts removed** - `npm test` now runs `npm run test:unit`. `test:native` and `test:ci` are gone: use `npm run test:e2e` (they ran the same Cucumber suite). The tag pre-push hook now calls `npm run test:e2e` directly; rerun `npm run hooks:install` so an installed hook picks this up. The unused `ci` Cucumber profile and its config are removed
- **Unit test coverage** - `npm run test:unit:coverage` runs the unit suite with Node's built-in coverage and writes `coverage/unit/lcov.info`
- **`npm run test:coverage` no longer always passes** - it waits for `GET /health` instead of sleeping 3 seconds, runs against a throwaway data dir instead of `data/`, and exits with the E2E suite's status after generating the report
- **Nightly API E2E job** - `npm run test:e2e:api` boots a lite-mode server with a temp data dir on a free port and runs the API scenarios that need no Neo4j, IPFS, browser or AI provider (the new `api` Cucumber profile); the new E2E API workflow runs it nightly and on demand, outside the PR checks. Scenarios for routes lite mode doesn't mount are tagged `@not-lite`
- **Log viewer components are never git-ignored** - `client/.gitignore` re-includes `src/components/logs/`, so a contributor whose global gitignore ignores `logs/` can still commit there
- **Unit tests cannot reach local services** - `npm run test:unit` now forces `NEO4J_URI`, `OLLAMA_URL` and `IPFS_API_URL` to a port that refuses connections (whatever the shell exports), as well as using a throwaway data dir, so a test that falls through to a real service module can never touch a running database, model server or IPFS node
- **Wallet e2e scenarios run nightly** - The wallet feature no longer looks for a removed wallet plugin and only its two UI scenarios are tagged `@ui`, so its 13 API scenarios now run in the nightly API profile
- **Leak check scans every plugin** - `scripts/leak-check.js` scans all of `plugins/` instead of a hand-kept list that missed the ascii and verify plugins
- **Orphaned scripts removed** - Deleted `scripts/migrate-chats.js` (covered by core migration 003) and the unused `scripts/test-browser-download.js`; dropped an unused `loadPluginManifest` re-export from `server/plugin-loader.js`
- **Release notes that fit a GitHub release** - The release workflow takes the notes from `node scripts/changelog.js --notes <version>`, which prints that version's section of `CHANGELOG.md` and, when it is longer than a GitHub release body allows (125,000 characters), keeps the first whole lines and links to the full changelog. Without it, a release this large would have built and pushed the image and then failed to create the GitHub release
- **E2E suite passes against a fresh server again** - `npm run test:e2e` (run by the pre-push hook on a version tag) failed on locators that also matched the connection badge and the closed notification panel, on a third-party plugin and a memory it expected to find already there, and on the federation rate limit, which its own federation scenarios exceed. Steps now use the modals' test ids and the toast container, scenarios that need a memory create and delete their own, the run starts by loading the embedding model, and federation scenarios (tag `@federation`) wait for the rate-limit window to reset when the limiter's `RateLimit` headers say it is nearly used up (about a minute per run)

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

### Documentation

- `docs/PLUGINS.md` (capabilities, `ctx`, nested apps, `@void` alias, nav items), new `docs/WALKTHROUGHS.md`, owner key, render isolation and known unguarded routes in `docs/SECURITY.md`, and a usage guide in the MUD plugin README
- `npm run leak-check` (also run by the pre-commit hook) flags absolute user paths, local debug ports, wallet-address-like strings and literals from the untracked `.leakcheck.local`
- **Contributor and agent docs** - Repo skills in `.claude/skills/` (`add-page`, `add-plugin`, `ship`) with checklists for adding a core page, adding an in-tree plugin or capability, and the full pre-PR check list; short `AGENTS.md` files for `server/`, `client/`, `plugins/` and `scripts/`, linked from a shorter root `AGENTS.md`
- **Decisions, product and UX** - Architecture decision records in `docs/decisions/` (native server with Docker infrastructure, `data/` as the single source of truth, owner key and password sessions, plugin capabilities, changelog fragments, feature switches, Neo4j, federation scope, peer discovery, Ollama-only embeddings, token gating, no shell strings), with the decision sections moved out of `PLAN.md`; `docs/PRD.md` (what void-server is, who it is for, and an explicit "Must not" list); `docs/UX.md` (loading, empty, unavailable, stale and error states with the UI kit components, toasts versus inline errors, confirm dialogs, touch targets, narrow screens); a common-symptoms table in `docs/TROUBLESHOOTING.md`. The README now asks for Node.js 22+, matching `engines.node`
- **Client map** - `client/README.md` replaces the Vite template with a map of where client code lives, how requests are made, the UI kit, icons, theming and which lint rules and guard tests enforce what. The Settings and Logs panels moved into `components/settings/` and `components/logs/`; behaviour is unchanged.
- **Worker capability and the Discord bot** - `docs/PLUGINS.md` covers workers, the `ctx.lib` safety helpers, `ctx.audit` and `ai.enforce`/`ai.templates`; `docs/AI-SAFETY.md` walks through the bot's message pipeline; `docs/DATA.md` and `docs/SECURITY.md` list its files, routes and audit actions.
- **Contributor docs match the repo** - `AGENTS.md` gains a "Where things live" map and an accurate hooks and CI summary (including the nightly API E2E workflow); `CONTRIBUTING.md` lists every hook, the real PR checks, changelog fragments and the `changelog.js --release` step; `docs/TESTING.md` describes the unit-test layout and the workflows that exist; `README.md`, `docs/PLUGINS.md`, `docs/DATA.md` (a table of all core migrations, no stale plugin entries) and the curl examples (port 4420, owner key) are corrected. Finished plans move from `PLAN.md` to `docs/ROADMAP-COMPLETED.md`; the stale coverage-gaps report and shipped design notes are removed.
- **Node version in one place** - `setup.sh` and `setup.ps1` require Node 22 like `engines`, and a new `.nvmrc` (24) is what every workflow installs.
- **Docs path guard** - `tests/unit/guards/docs-links.test.js` also checks that the repo paths named in backticks in every `AGENTS.md`, `README.md`, `CONTRIBUTING.md` and `docs/*.md` exist (git-ignored outputs and a small allowlist excepted).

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
