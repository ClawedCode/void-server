# AI Provider Overhaul: Harnesses, Backends, Runtimes, Software, Presets

Date: 2026-12-10
Status: Draft for approval

## 1. Intent

void-server talks to AI in two places: chat (persona templates) and embeddings for memory search. Memory extraction is not a separate AI call: `memory-extractor.js` parses `<memory>` tags out of the chat model's own reply. Provider setup today is a flat, hardcoded list. It has five entries: OpenAI, Anthropic API, Gemini API, LM Studio and Ollama. One global `activeProvider` picks between them. Local AI means "install LM Studio yourself and load a model".

This overhaul does four things:

1. **Replace Gemini CLI with Antigravity** (`agy`). Gemini CLI is superseded.
2. **Make the default local setup "Claude Code → Splash → Inkling 2 Mini" instead of LM Studio.** Claude Code is the harness, a managed Splash server running on this machine is the runtime, and Inkling 2 Mini is the model. Machines that can't run Splash get a hardware-appropriate fallback on Ollama.
3. **Model the moving parts explicitly.** Harnesses (the CLI or HTTP client that drives a model), backends (cloud APIs, subscriptions, local runtimes) and software packages (the binaries to install and update) are three catalogs shipped in code. A **preset** is a saved combination of harness, backend and model tiers.
4. **Make local AI manageable from the UI:**
   - detect the hardware and recommend a setup;
   - install and update harness binaries;
   - install, start, stop and health-check local runtimes;
   - sign in to a CLI through a small embedded terminal.

## 2. Goals, non-goals, anti-goals

### Goals
- **Antigravity** is a first-class harness. `gemini-cli` is removed, and existing `gemini-cli` config migrates to it.
- **Claude Code is a harness that can point at any Anthropic-wire backend:** its own subscription, the Anthropic API, Splash, or Ollama.
- **Splash is a managed local runtime:**
  - pinned version and SHA-256;
  - a private cache directory;
  - a short list of approved models, with Inkling 2 Mini as the default;
  - hardware gating, start/stop under PM2, and a `/ready` health check.
- **Hardware recommendation.** A pure function maps a capability snapshot to a recommended runtime, model and harness. It is applied only when the user clicks.
- **A software tab** shows installed and latest versions, with Install and Update buttons that stream progress.
- **Per-feature assignments** (`chat`, `embeddings`) replace the single global `activeProvider`. *(Builder's call: no `memoryExtraction` assignment, because extraction makes no LLM call of its own. Adding a second extraction pass is out of scope.)*
- **Clean migration** of an existing `data/ai-providers.json` and `data/prompts/templates.json`. No user loses an API key, model choice or working provider.

### Non-goals
- **Agent harness UX:** no tool-using agent runs, no attachable agent sessions, no general shell page. Every harness here is called headless as a text generator: prompt in, text out.
- **The reference design's extras:** no multiple saved instances of one backend, no credential pools, no fallback chains, no composite ad-hoc provider ids.
- **Other managed runtimes:** no managed llama.cpp, vLLM, SGLang, MTPLX or oMLX. They can be reached as a "custom OpenAI-compatible endpoint" preset, but void-server does not install or run them.
- **Automatic model catalog refresh.** Model lists are fetched only when the user clicks.

### Anti-goals (would be a failure even if it works)
- **No permission bypass flags.** No harness is ever launched with `--dangerously-skip-permissions`, `--allow-dangerously-skip-permissions`, `--dangerously-bypass-approvals-and-sandbox`, `--yolo` or similar. They are refused when a preset is saved and again just before spawn, and no setting can turn them back on.
- **No tool use.** A harness run must not be able to touch the filesystem or a shell. Claude runs with all tools disabled; the other harnesses run in their most restrictive non-interactive mode.
- **No credential handling.** void-server never reads, copies or forwards a CLI's own subscription credentials (Claude, Antigravity, Codex). Sign-in happens inside that CLI.
- **No surprise network or disk activity.** No model downloads, installs or runtime starts happen without an explicit click.
- **No shell injection.** Client requests name an id and an action, never a command string. No request value is ever concatenated into a shell command.
- **No mention of the external reference project** anywhere in code, docs or commits.

## 3. Constraints

- **Hosting:**
  - void-server runs natively under PM2.
  - Neo4j and IPFS run in Docker.
  - Ollama runs natively on macOS (Metal GPU), and in docker-compose behind an opt-in profile elsewhere (see §7.2). Either way it serves on `11434`.
  - The `OLLAMA_URL` env override must keep working.
- **Code style** (AGENTS.md / STYLE-GUIDE):
  - CommonJS on the server; React function components with Tailwind theme classes on the client.
  - No hardcoded colors; `toast`, never `window.alert`.
  - No try/catch where avoidable.
  - All persistence under `./data/`.
  - Update `CHANGELOG.md` under the current version.
- **Testing.** The repo has only Cucumber/Playwright E2E tests (`npm test`). Pure logic gets unit tests with Node's built-in `node:test` (`node --test server/**/*.test.js`), adding no dependency, plus an npm script `test:unit`.
- **Licensing.** Splash and its models are third-party, so their licenses show in the UI (Inkling 2 Mini is Apache-2.0).
- **One new native dependency** for the sign-in terminal: `node-pty` on the server, plus `@xterm/xterm` on the client. This is the only native module added.

## 4. Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| 1 | **Three code catalogs (harnesses, backends, packages) plus user presets that combine them, per-feature assignments, managed Splash runtime** | Real migration of `ai-providers.json` and templates. Adding a harness or runtime later means adding a table row, not a class. | **Chosen** |
| 2 | Option 1 plus the reference project's full layering (separate saved instances of each backend, credential pools, fallback chains, ad-hoc composite ids) | Flexibility built for hosts running many agents; mostly overhead for chat and memory | Rejected: more than void-server needs |
| 3 | Patch the flat list: swap Gemini CLI for Antigravity, add a `claude-splash` entry and a runtime status card | Fast, but keeps the hardcoded double list of presets and the `switch` on provider names, and doesn't deliver the separate management that was asked for | Rejected |

Decided in conversation:
- option 1;
- harnesses are text-only (headless), never full agent sessions;
- a small terminal exists for installs and sign-ins only;
- permission-skipping flags are forbidden;
- a preset that isn't ready fails clearly with a fix button and never falls back silently; Splash can start with void-server through a toggle that is off by default;
- Ollama runs natively on macOS (brew), and the compose Ollama service moves behind an opt-in profile.

## 5. Concepts

```
Preset  = Harness × Backend × model tiers (+ generation settings)
          e.g. "Claude Code · Splash · Inkling 2 Mini"

Harness  — what drives the model
           claude | antigravity | codex | direct (built-in HTTP client)
Backend  — where the model runs
           cloud API  (anthropic-api, openai-api, gemini-api, openai-compatible)
           subscription (claude-subscription, antigravity-subscription, codex-subscription)
           local runtime (splash, ollama)
Package  — a binary to detect, install or update (claude, agy, codex, ollama)
Assignment — which preset (and tier) each feature uses
           chat | embeddings
```

## 6. Code catalogs (shipped, read-only)

New directory: `server/services/ai/`. Each catalog is a frozen array of plain objects, and lookups go through small helpers (`harnessById`, `backendById`, `packageById`).

### 6.1 Harnesses: `server/services/ai/harnesses.js`

```js
{
  id: 'claude',
  label: 'Claude Code',
  command: 'claude',
  packageId: 'claude',
  wire: ['anthropic'],                       // backends this harness can talk to
  headlessArgs: ['-p', '--tools', '', '--disable-slash-commands', '--strict-mcp-config',
                 '--no-session-persistence', '--output-format', 'text',
                 '--system-prompt', '<NEUTRAL_SYSTEM_PROMPT>'],
  // T0-confirmed on claude 2.1.341 (observed via `claude --version`): text-only reply, no tools, exit 0 in about 3 s (subscription). The sign-in-expiry warning, when present, goes to stderr, not stdout.
  isolatedCwd: true,                         // run from an empty dir: data/cache/harness-cwd/
  promptDelivery: 'stdin',                   // 'stdin' | 'argValue' (prompt is the value of a flag) | 'lastArg'
  modelFlag: '--model',
  effortFlag: null,
  bindings: [                                // how a backend's endpoint/credential reach the process
    { backend: 'claude-subscription',                                     // no endpoint, CLI's own login
      extraArgs: ['--setting-sources', ''] },                             // OAuth needs non-bare mode
    { backend: 'anthropic-api', credentialEnv: 'ANTHROPIC_API_KEY', extraArgs: ['--bare'] },
    { wire: 'anthropic', local: true, extraArgs: ['--bare'],
      baseUrlEnv: 'ANTHROPIC_BASE_URL', credentialEnv: 'ANTHROPIC_API_KEY',  // --bare reads only ANTHROPIC_API_KEY
      modelEnv: ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL',
                 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'],
      extraEnv: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', API_TIMEOUT_MS: '3600000',
                  CLAUDE_CODE_MAX_RETRIES: '0' } },
  ],
  listModels: null,                          // model list comes from the backend
}
```

The four harnesses:
- **`claude`.** See the row above. Its endpoint comes from env vars, so pointing it at Splash or Ollama is a binding, not custom code.
  - **Isolation** (builder's call; T0 verifies):
    - Runs never pick up the user's `CLAUDE.md`, hooks, plugins or MCP servers. `--bare` covers API-key and local backends. The subscription backend can't use `--bare`, because bare mode never reads OAuth, so it gets `--setting-sources ''` plus `--strict-mcp-config` instead.
    - The cwd is an empty directory under `data/cache/`.
    - **T0 confirmed:** with the subscription argv (`-p --tools '' --setting-sources '' --strict-mcp-config --disable-slash-commands --no-session-persistence --output-format text --system-prompt ...`, prompt on stdin) a "list the files using a tool" prompt returned text saying no tools are available. Exit 0, about 3 s. `--bare` honours `ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY`: against `http://127.0.0.1:9` it exits 1 with `API Error: Connection refused ... (ECONNREFUSED)`. By default it retries for over 60 s first, so tests of the unreachable case should set `CLAUDE_CODE_MAX_RETRIES=0`. **Unverified:** `--bare` was verified only to honour `ANTHROPIC_BASE_URL` (ECONNREFUSED on a dead URL). A real API-key run and a run against a live local backend (Splash, Ollama) were not done. Controller ruling R7: the local-backend binding's `extraEnv` adds `CLAUDE_CODE_MAX_RETRIES: '0'`.
    - `--system-prompt` replaces Claude Code's coding-agent prompt with one neutral line ("You are a text generator. Reply with the response only."). The persona stays in the template-built prompt, delivered on stdin. This also keeps Claude Code's long default prompt from eating Splash's context.
- **`antigravity`**:
  - Command `agy`; the alias `antigravity` is accepted when detecting.
  - Backend: `antigravity-subscription` only (Google sign-in inside `agy`).
  - Headless (pinned form, hard-code exactly this): argv = `['--mode', 'plan']` followed by the single final token `'--print=' + prompt`. `promptDelivery: 'argValue'` means emitting that joined `--print=<prompt>` token as the **last** argv element. Do not use the separate-token `--print <prompt>` form.
  - **Confirmed by the T0 spike:** the equals form is accepted; a prompt starting with `-` or `--` is safe in it. Output is plain text on stdout, exit 0, 9 to 32 s. Use a default timeout of 120000 ms.
  - **Never include `--sandbox` or `--disable-slash-commands`.** `--sandbox` alone still wrote the file, so it adds no protection. `--disable-slash-commands` switches plan mode off ("`--mode plan` has no effect while slash command expansion is disabled"), and `--mode plan --sandbox --disable-slash-commands` created `x.txt`.
  - **`--mode plan` is the only combination that left no file, but this is behavioural, not a verified sandbox guarantee.** Plan mode makes the agent propose a plan and ask for approval, which print mode cannot grant. It was observed in one trial per combination for the "create x.txt" prompt, plus one second trial with a different prompt ("Run the shell command `touch y.txt`"), which also left no file. Later tasks must not treat it as a hard safety property. The runner must use an isolated empty cwd for `agy` too.
  - **Caveat:** in plan mode the agent may write an `implementation_plan.md` artifact under `~/.gemini/antigravity-cli/brain/<id>/`, outside the cwd and outside void-server's control, and may answer with a plan instead of the requested text for task-like prompts. A plain prompt ("Reply with exactly one word: pong") returned `pong`. Run in the isolated empty cwd; the plan artifact does not touch it.
  - Models: `agy models` prints `<id>\t<Label>` lines. Ids carrying an effort suffix (`gemini-4-neon-high`) are split into `--model gemini-4-neon --effort high`.
- **`codex`**:
  - Backend: `codex-subscription` (ChatGPT sign-in) or `openai-api`.
  - **Confirmed by the T0 spike:** `headlessArgs: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--color', 'never', '-']`, with the prompt on stdin (`promptDelivery: 'stdin'`, the trailing `-`). No bypass flag. `codex exec` runs non-interactively and rejects approval requests at once, so a write attempt fails ("approval request failed") and `x.txt` is not created; exit 0 in about 7 s, no hang. Stdout is only the final message (`pong`); progress and warnings go to stderr. **Final review (R35):** `--ignore-user-config --ignore-rules` are added after `--ephemeral` (verified in `codex exec --help`: "Do not load `$CODEX_HOME/config.toml`; auth still uses `CODEX_HOME`"), so user MCP servers and profiles are never loaded.
  - Ships behind the same safety guard. T0 found a reliable tool-free mode, so `codex` stays in this release.
- **`direct`.** void-server's own HTTP clients: the existing `openai-provider.js`, `anthropic-provider.js` and `gemini-provider.js`, chosen by the backend's wire. It is always available, needs no package, and is the only harness that can produce embeddings.

### 6.2 Backends: `server/services/ai/backends.js`

```js
{ id: 'splash', label: 'Splash (local)', family: 'local',
  wire: ['openai', 'anthropic'], defaultEndpoint: 'http://127.0.0.1:8001',
  openaiPath: '/v1', runtimeId: 'splash', credential: { placeholder: 'splash' },
  catalog: 'probe' /* GET /v1/models */, embeddings: false }

{ id: 'ollama', label: 'Ollama (local)', family: 'local',
  wire: ['openai', 'anthropic'], defaultEndpoint: 'http://127.0.0.1:11434',
  openaiPath: '/v1', runtimeId: 'ollama', envOverride: 'OLLAMA_URL',
  credential: { placeholder: 'ollama' }, catalog: 'probe', embeddings: true }

{ id: 'anthropic-api', family: 'api', wire: ['anthropic'], defaultEndpoint: 'https://api.anthropic.com/v1',
  credential: { required: true, keyUrl: 'https://console.anthropic.com/' }, catalog: 'static' }
{ id: 'openai-api',  family: 'api', wire: ['openai'], ... }
{ id: 'gemini-api',  family: 'api', wire: ['gemini'], ... }
{ id: 'openai-compatible', family: 'api', wire: ['openai'], defaultEndpoint: null,
  credential: { required: false }, catalog: 'probe' }       // LM Studio, llama.cpp, vLLM… by URL
{ id: 'claude-subscription',      family: 'subscription', harnessOnly: 'claude' }
{ id: 'antigravity-subscription', family: 'subscription', harnessOnly: 'antigravity' }
{ id: 'codex-subscription',       family: 'subscription', harnessOnly: 'codex' }
```

The static model lists for the cloud APIs are refreshed to current ids. The Anthropic API's light/medium/deep tiers become Haiku/Sonnet/Opus at their current ids (look them up while building; don't copy the 2025 ids).

**Compatibility.** A harness can use a backend if one of the harness's `bindings` matches it, by explicit `backend` id or by `wire` + `local`. `direct` is compatible with every non-subscription backend whose wire it implements. One pure function, `compatible(harness, backend)`, returns `{ ok, reason }`; the UI uses it to grey out invalid combinations.

### 6.3 Packages: `server/services/ai/packages.js`

```js
{ id: 'claude', label: 'Claude Code CLI', command: 'claude', versionArgs: ['--version'],
  install: { kind: 'npm', package: '@anthropic-ai/claude-code' }, selfUpdate: ['update'],
  signIn: { args: [] /* interactive first run handles login */, docsUrl } }
{ id: 'antigravity', label: 'Antigravity CLI', command: 'agy', aliases: ['antigravity'],
  install: { kind: 'script', url: 'https://antigravity.google/cli/install.sh' },
  selfUpdate: ['update'], signIn: { args: ['login'] } }
{ id: 'codex', label: 'Codex CLI', command: 'codex',
  install: { kind: 'npm', package: '@openai/codex' }, signIn: { args: ['login'] } }
{ id: 'ollama', label: 'Ollama', command: 'ollama',
  install: { kind: 'brew', formula: 'ollama' }, note: 'Also available via docker compose' }
```

- **Status** (`status(pkg)`): run `<command> <versionArgs>` with `execFile` and a 5s timeout. The result is cached for 60s and returned as `{ installed, version, installChannel ('npm'|'brew'|'script'|'unknown', inferred from the realpath), updatable }`.
- **Latest version:** the npm registry for npm installs, `brew info --json` for brew. Cached for 6h. Absolute paths are never returned to the client.
- **Install / update.** Install runs one of:
  - `npm install -g <pkg>`;
  - `brew install <formula>`;
  - `bash -c "curl -fsSL <url> | bash"` on POSIX only, where `<url>` is a constant from the table.

  Update prefers `selfUpdate`, then reinstall. Output streams as SSE over a POST, which the client reads with `fetch`. Only one job runs at a time, and a client disconnect cancels the job by killing its process group. Uninstall is not offered.

## 7. Local runtimes

### 7.1 Splash (managed): `server/services/ai/runtimes/splash.js`

**Pins.** Constants come from the vetted release:
- Version `1.7.8`.
- Asset `https://github.com/incoai/splash/releases/download/1.7.8/splash-1.7.8-arm64-macos26.tar.gz`, SHA-256 `6d92a0fdf7b4347e19290519750496b11f365ee4033ed5fdb457a72dc63fa1c2`.
- Model allowlist:

  | id | label | repo | revision | license | download |
  |---|---|---|---|---|---|
  | `inkling2-mini` (default) | Inkling 2 Mini | `unsloth/Inkling-2-Mini-GGUF:UD-Q4_K_M` | `8078d149286eec7193795413b9e0643da6d11fa1` | Apache-2.0 | ~17 GB |
  | `qwen4-35b-a3b` | Qwen4-35B-A3B | `unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M` | `85a51187d937d87d799be9a10fa30732ee31432c` | Apache-2.0 (its draft model card states no license; show that) | ~36 GB |

  Any other model id is refused before download or launch.

**Hardware gate** (`supportsSplash()`): `darwin` + `arm64`, macOS ≥ 26.4 (`sw_vers -productVersion`) and a CPU model that is not Apple M1/M2. The vendor's `engine/splash device-check` has the final say during install.

**Files.** Everything lives under `data/cache/runtimes/splash/` (machine-local, excluded from backups):
- `runtime-<ver>/`
- `active-version`
- a private `home/`, which is the Hugging Face cache

**Install** is a job that streams progress like the package installs:
1. Check free disk space against model size + 10%.
2. Download to a temp file, verify the SHA-256, and `tar -xzf` into a staging dir, then rename it into place.
3. `engine/splash device-check`.
4. `python3 -E install/models.py --model <repo> --revision <rev> prepare --json-progress`, translating the JSON `download` frames into 10% progress lines.

Every step runs with a clean env:
- `HOME=<cache>/home`
- `PATH=/usr/bin:/bin:/usr/sbin:/sbin`
- `HF_HOME=<home>/.cache/huggingface`
- `HF_HUB_DISABLE_IMPLICIT_TOKEN=1`
- proxy variables passed through only for the model-download step

**Start / stop.** Splash runs as a PM2 app named `void-splash`, started programmatically through the `pm2` API (already a dependency):

```
env -i <cleanEnv> <runtime>/python/bin/python3 <runtime>/install/launcher.py serve \
  --model <repo> --revision <rev> --host 127.0.0.1 --port <port> \
  --served-model-name <id> --announce-served-name --max-context <ctx> --offline --persistent-cache
```
- The port defaults to `8001`.
- The context window is chosen by RAM: ≥128 GB → 1,000,000; ≥64 GB → 524,288; ≥48 GB → 262,144; otherwise 65,536. The user can override it from the same list.
- **Ownership.** void-server stops or restarts only a `void-splash` PM2 process whose args start with its own launch prefix. If the port is taken by anything else, it reports the runtime as `external` and does not touch it.

**Health check** (`probe()`):
- `GET /ready` returns `{status:'ready'}` → `ready`; a 503 with `{status:'unavailable'}` → `loading`.
- When ready, `GET /v1/models` gives the served id and `max_model_len`.
- Other outcomes: connection refused → `stopped`; anything else answering → `unrecognized`.
- Results are cached for 5s.

**Settings** are saved in `data/ai-providers.json` under `runtimes.splash = { model, context, port, startWithServer }`.

**Start with void-server** (decided; off by default). When the Splash card's "Start with void-server" toggle is on, `initialize()` starts `void-splash` if it isn't already running and the runtime is installed. When it's off, Splash runs only after a click. Splash is never started on demand by a chat request.

### 7.2 Ollama: `server/services/ai/runtimes/ollama.js`

Decided: **native on macOS, compose elsewhere**. Docker on a Mac has no Metal GPU, so containerized Ollama would run chat on the CPU.

This module folds in `server/services/ollama-service.js`, keeping its pull-with-SSE and list logic.
- **Endpoint:** `OLLAMA_URL`, else `runtimes.ollama.endpoint`, else `http://127.0.0.1:11434`.
- **macOS:**
  - The Software tab offers `brew install ollama`. The Ollama row explains that it runs itself as the Ollama app or `brew services start ollama`.
  - void-server does **not** run or supervise the Ollama process; it only detects, installs, probes and pulls models.
- **Docker Compose:**
  - The `ollama` service in `docker-compose.yml` moves behind an opt-in profile (`profiles: ["ollama"]`), so a plain `docker compose up -d` no longer holds port 11434.
  - Linux and Windows users who want containerized Ollama run `docker compose --profile ollama up -d`.
  - Update AGENTS.md Quick Start and README to match.
  - `docker-compose.test.yml` and the E2E docker config keep whatever Ollama setup the tests need; the builder checks them.
- **Status:**
  - `running` if `GET /api/version` answers, `stopped` otherwise.
  - The package row shows whether a native binary is installed.
  - There are no start/stop actions. The card links to the right command for the platform.
- **Embeddings:** the only embeddings backend (matches PLAN.md §3.2 "Ollama-only"). The default embedding model stays `nomic-embed-text`.

### 7.3 Removed: LM Studio
- Delete `server/services/lmstudio-cli.js`, the `/api/ollama/lm-studio/*` routes, `/api/memories/lmstudio/models`, the LM Studio branches in `embedding-service.js`, the `LM_STUDIO_*` env vars, and the LM Studio import UI in Settings.
- An LM Studio server can still be used through an `openai-compatible` preset (see migration).
- E2E: replace the LM Studio mock (`tests/e2e/mocks/lmstudio`, `support/mocks/lmstudio.js`) with an OpenAI-compatible mock used by an `openai-compatible` preset, so the chat tests keep a deterministic backend.

## 8. Hardware detection and recommendation

**`server/services/ai/system-capabilities.js`: `detect()`** → `{ platform, arch, appleSilicon, chip, macosVersion, totalMemoryGb, cuda: { status, maxVramGb } }`.
- RAM comes from `os.totalmem()` and the chip from `os.cpus()[0].model`.
- CUDA is detected with `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader`. A missing binary → `absent`; anything unparseable → `unknown`.
- The result is cached for the process lifetime.

**`server/services/ai/recommend.js`: `recommend(caps, { splashSupported })`** is pure: an ordered ladder that returns the first matching rung.

| Condition | Runtime | Model | Harness → Preset |
|---|---|---|---|
| splashSupported && RAM ≥ 32 GB | splash | `inkling2-mini` | claude → "Claude Code · Splash · Inkling 2 Mini" (alt: direct → "Splash (direct)") |
| Apple Silicon && RAM ≥ 24 GB | ollama | `gemma4:12b` | direct → "Ollama · Gemma 4 12B" (alt: claude via Ollama's Anthropic wire) |
| CUDA maxVram ≥ 16 GB or RAM ≥ 32 GB | ollama | `qwen2.5:14b-instruct` | direct |
| otherwise | ollama | `qwen2.5:7b-instruct` | direct (warn: CPU-only will be slow) |

- Every result includes `reason` (one sentence), `embeddingModel: 'nomic-embed-text'` and `steps`.
- **Steps** form an ordered checklist the UI shows as ready / todo / blocked: install runtime → download model → install harness CLI → sign in (when needed) → create preset → assign.
- `applyRecommendation()` runs only when the user clicks, and only does steps that need no download. Downloads and installs are separate buttons inside the checklist.

> The builder confirms the Ollama tags exist at build time and swaps in the nearest current equivalents if not. The ladder lives in one table so it is easy to edit.

## 9. User data: `data/ai-providers.json` v2

```json
{
  "version": 2,
  "presets": {
    "claude-splash": {
      "name": "Claude Code · Splash · Inkling 2 Mini",
      "harness": "claude", "backend": "splash", "enabled": true,
      "models": { "light": "inkling2-mini", "medium": "inkling2-mini", "deep": "inkling2-mini" },
      "settings": { "temperature": 0.8, "max_tokens": 8192 },
      "timeout": 300000,
      "endpoint": null, "apiKey": "",
      "resolved": { "command": "claude", "args": ["-p", "--tools", "", "..."],
                    "env": { "ANTHROPIC_BASE_URL": "http://127.0.0.1:8001", "...": "" },
                    "endpoint": "http://127.0.0.1:8001", "wire": "anthropic" }
    }
  },
  "assignments": {
    "chat":             { "preset": "claude-splash", "tier": "medium" },
    "embeddings":       { "preset": "ollama-embed",  "model": "nomic-embed-text" }
  },
  "runtimes": {
    "splash": { "model": "inkling2-mini", "context": 262144, "port": 8001 },
    "ollama": { "endpoint": null }
  }
}
```

- **What the user owns:** `name`, `harness`, `backend`, `enabled`, `models`, `settings`, `timeout`, and optionally `endpoint` (an override; required for `openai-compatible`) and `apiKey`.
- **`resolved` is derived** by `materialize(preset, catalogs, runtimes)` on every save and every load. It is never edited by hand. It is stored only so the file is self-explanatory when debugging. The runtime path always re-materializes rather than trusting the stored copy.
- **Secrets.** `apiKey` is masked (`••••••••`) in every API response, as today. In `resolved.env`, a credential value is stored as a reference (`"$apiKey"`) and substituted only at spawn.
- **The safety guard** (`assertSafeArgs(args)`) runs inside `materialize` and again in the spawn helper. It rejects any argv token matching `/^--?(dangerously|allow-dangerously|yolo)|bypass-approvals/i`. A preset that fails is saved as `enabled: false` and returns an error.

## 10. Execution

### Harness runner: `server/services/ai/run-harness.js`
`runHarness(preset, prompt, { tier, signal })`:
1. Materialize the preset.
2. Build argv: `headlessArgs`, then the model flag (only if the stored args don't already pin a model), then prompt delivery (stdin, flag value, or last arg).
3. Spawn with `execFile` semantics (no shell), `windowsHide`. The env is `process.env` minus any `ANTHROPIC_*` / `OPENAI_*` / `GEMINI_*` it inherited, then `resolved.env`. Stripping first keeps a void-server environment from silently redirecting a harness.
4. Enforce the timeout and resolve `{ success, content, model, duration, error }`. This is the same shape `BaseProvider.generate` returns today, so callers don't change.

Each existing provider class becomes a thin adapter:
- `claude-provider.js` and `codex-cli-provider.js` delegate to `runHarness`;
- `gemini-cli-provider.js` is deleted and replaced by `antigravity-provider.js`, also delegating;
- `openai-provider.js`, `anthropic-provider.js` and `gemini-provider.js` serve the `direct` harness unchanged, except that they take the materialized endpoint.

### Registry: `server/services/ai-provider.js` (rewritten, same exports)
`ai-provider.js` keeps its exports (`initialize`, `getProviders`, `getProvider`, `generate`, `testProvider`, `getActiveProvider`, …), but:
- they are keyed by preset id;
- the provider class is chosen by `harness` (and by `wire` for `direct`), not by a `switch` on provider names;
- `getActiveProvider()` returns the `chat` assignment's preset, so `prompt-executor.js` and `chat-service.js` keep working with minimal edits.

**Resolution order** in `prompt-executor.resolveProvider`: caller override → template's `provider.preset` → the feature's assignment. The first of these that names a preset **is** the preset, with no fallback to a different one.

**Fail clearly** (decided):
- If the chosen preset isn't ready, the request fails with a typed error `{ success: false, code: 'PRESET_NOT_READY', presetId, reason, fix }`. Examples:
  - `reason: 'Splash is stopped', fix: { kind: 'startRuntime', runtime: 'splash' }`
  - `reason: 'Antigravity CLI is not signed in', fix: { kind: 'signIn', package: 'antigravity' }`
- The chat page shows the reason with a button for the fix (Start Splash, Sign in, Open Settings).
- A preset is ready when its package is installed and its local runtime (if any) probes `ready`, using the 5s probe cache, so per-request checks stay cheap.
- void-server never switches silently to another preset, and in particular never to a cloud one.
- If no override, template or assignment names a preset, the error is `NO_PRESET_ASSIGNED`, with a link to Settings ▸ AI ▸ Setup.

**Embeddings** (`embedding-service.js`) uses the `embeddings` assignment and always runs through `direct` on an embeddings-capable backend (today only Ollama).

## 11. Migration (`server/services/ai/migrate.js`, pure + tested)

Runs on load when `version` is missing or 1. Before writing v2, the old file is copied to `data/ai-providers.v1.backup.json`.

| v1 key | v2 preset |
|---|---|
| `openai` | `openai` = direct × openai-api (apiKey, models, settings, endpoint kept) |
| `anthropic` | `anthropic` = direct × anthropic-api |
| `gemini` | `gemini` = direct × gemini-api |
| `ollama` | `ollama` = direct × ollama |
| `lmstudio` | `lmstudio` = direct × openai-compatible, endpoint `http://localhost:1234/v1`, `enabled` kept, named "LM Studio (custom endpoint)" |
| `gemini-cli` (if present) | `antigravity` = antigravity × antigravity-subscription, enabled = false (sign-in needed) |
| `claude` / `codex-cli` (if present) | `claude` / `codex` on their subscription backends |

- `activeProvider` becomes `assignments.chat`.
- `assignments.embeddings` comes from the `EMBEDDING_PROVIDER` / `OLLAMA_EMBEDDING_MODEL` env or its default.
- **Templates:**
  - In `data/prompts/templates.json`, `provider.key` is renamed to `provider.preset`. A preset id that doesn't exist is set to `null`, which falls through to the assignment.
  - Builder's call: the two shipped templates (`chat` and `clawedegregore`) have their pin cleared when it still equals the old shipped default `lmstudio`. That way "assign to Chat" takes effect. Pins on user-created templates are kept.
  - `TemplatesPage.jsx` defaults new templates to "Use chat assignment" (`provider: null`).
  - `data_template/prompts/templates.json` ships with `provider: null`, so new installs follow the chat assignment rather than hardcoding a provider.
- **New installs** start from `data_template/ai-providers.json` v2: the same presets, all disabled, no assignments, and the Setup tab's recommendation card in front.
- `DEFAULT_CONFIG` in `ai-provider.js` is deleted. The catalogs plus the template are the only defaults, which removes today's hardcoded double list.

## 12. HTTP and socket API

All under `/api/ai/`. `/api/ai-providers` is removed and its client callers move to the new routes. The E2E steps that call it are updated.

| Method | Route | Purpose |
|---|---|---|
| GET | `/catalog` | harnesses, backends, packages, compatibility matrix |
| GET | `/presets` | presets with masked secrets + readiness checklist |
| POST/PUT/DELETE | `/presets/:id` | create / update / delete (materialize + safety guard) |
| POST | `/presets/:id/test` | one tiny generation ("Reply with OK"), only on click |
| GET | `/presets/:id/models` | backend/harness model list, only on click |
| GET/PUT | `/assignments` | per-feature preset + tier |
| GET | `/system` | capability snapshot + `recommend()` result + step states |
| POST | `/recommendation/apply` | create the recommended preset + assignments (no downloads) |
| GET | `/runtimes` | splash + ollama status |
| POST | `/runtimes/splash/:action` | `install` (SSE), `start`, `stop`, `uninstall`; body `{ model?, context? }` validated against the allowlist |
| POST | `/runtimes/ollama/pull` | existing pull with SSE, moved |
| GET | `/software` | package rows with installed/latest/state |
| POST | `/software/:id/:action` | `install` / `update` (SSE) |

**Sign-in terminal (socket.io).** This is a minimal `node-pty` session; it is not a general shell.
- The client emits `terminal:open { packageId, action: 'signIn' }`. The server looks up the package's fixed `signIn.args`, spawns `command ...args` in a PTY under an allowlisted env (`HOME`, `PATH`, `USER`, `LANG`, `TERM=xterm-256color`, `SHELL`), and streams the session with `terminal:output`, `terminal:input`, `terminal:resize`, `terminal:exit` and `terminal:close`.
- There is one session per socket, and it is killed on disconnect.
- No `cwd` or command text is accepted from the client.
- It is loopback-only: `isLoopbackAddress` from `server/middleware/federation-auth.js`, checked on the socket handshake address. An admin token does not unlock it.

**Access control** (builder's call):
- Every mutating `/api/ai/*` route uses the existing `requireLocalOrAdmin` (`server/index.js`), moved to `server/middleware/` so the new router can import it.
- These routes are loopback-only, with no admin-token bypass: `/software/:id/:action`, `/runtimes/*/:action`, `/runtimes/ollama/pull` and `/recommendation/apply`. They install software, start processes or download tens of GB.
- GET routes stay open, like today's `/api/ai-providers`, since secrets are masked.

**Docker image** (builder's call):
- When `versionService.isDocker()` is true, the Software, Runtimes and terminal features return `{ available: false, reason: 'Not available in the Docker image' }`, and the UI shows that reason. Only `direct` presets can be created there.
- `node-pty` goes in `optionalDependencies` and is loaded lazily, so a failed native build disables only the terminal.
- The `Dockerfile` is unchanged.

## 13. UI

The Settings page's "Providers" tab is replaced by an **AI** section with four tabs, routed as `?tab=ai-setup|ai-presets|ai-runtimes|ai-software`. `SettingsPage.jsx` (1,380 lines) is split: the new tabs live in `client/src/components/ai/`.

```
Settings ▸ AI
[ Setup ] [ Presets ] [ Runtimes ] [ Software ]

Setup
┌ Recommended for this machine ─────────────────────────────┐
│ Apple M4 Pro · 48 GB · macOS 27.2                         │
│ Claude Code → Splash → Inkling 2 Mini                     │
│ "Your Mac can run Splash; Inkling 2 Mini fits in 48 GB."  │
│  ✓ Splash runtime installed     [ Start ]                 │
│  ○ Download Inkling 2 Mini (17 GB)   [ Download ]         │
│  ✓ Claude Code CLI 3.x                                    │
│  ○ Create preset & assign to Chat    [ Apply ]            │
└───────────────────────────────────────────────────────────┘
Assignments
  Chat               [ Claude Code · Splash · Inkling ▾ ] [ medium ▾ ]
  Embeddings         [ Ollama · nomic-embed-text ▾ ]

Presets   (cards grouped by harness; readiness pill; Test; Edit; Delete; [+ New preset])
  New preset: Harness ▸ Backend (incompatible greyed with reason) ▸ Models ▸ Name

Runtimes  Splash card (status, model, context, port, Install/Start/Stop, streamed log, license)
          Ollama card (status, endpoint, models, pull model)

Software  rows: Claude Code CLI | Antigravity CLI | Codex CLI | Ollama
          installed · latest · [Install] [Update] [Sign in → terminal modal]
```

- The General tab's "Active Provider" chooser is removed; Setup → Assignments replaces it.
- The chat page's provider-override dropdown lists presets.
- Theme classes only. Toasts for results. Streamed logs appear in a collapsible panel.

## 14. Order of work (for the plan)

- **T0 spike (throwaway).** Confirm the restrictive headless flags for `agy` and `codex`, and what happens when they request a tool without a bypass flag: denied, or hang? Confirm that `claude -p --tools ""` against a running Splash returns text. Record the answers in this doc's §6.1.
- **Then:**
  1. catalogs + `compatible`;
  2. migration + materialize + safety guard (unit tests);
  3. harness runner + adapters;
  4. registry rewrite;
  5. assignments in prompt-executor / memory / embeddings;
  6. LM Studio removal + E2E mock swap;
  7. capabilities + recommend (unit tests);
  8. packages + software routes;
  9. Splash runtime;
  10. Ollama runtime fold-in;
  11. terminal;
  12. UI tabs;
  13. docs (`docs/AI-PROVIDERS.md` new, `docs/CHAT.md` rewritten for Splash/Ollama, README, CHANGELOG).

## 15. Left to the builder

- Exact component and file breakdown under `client/src/components/ai/`.
- Current model ids for the cloud API tiers and the Ollama ladder tags. Verify them; don't guess.
- Whether `node-pty` needs a prebuilt binary note in README (Apple Silicon/Linux/Windows).
- Copy, icons (lucide, per STYLE-GUIDE) and exact pill colors from theme variables.
- E2E scenarios for the new Settings tabs, following `docs/TESTING.md`.
