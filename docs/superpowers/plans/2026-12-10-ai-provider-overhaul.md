# AI Provider Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace void-server's flat, hardcoded AI provider list with harness, backend and package catalogs, user presets, per-feature assignments, a managed Splash runtime (Claude Code → Splash → Inkling 2 Mini as the recommended local setup), native Ollama on macOS, Antigravity instead of Gemini CLI, and a Settings ▸ AI section with Setup / Presets / Runtimes / Software tabs.

**Architecture:**
- Catalogs ship as read-only code tables in `server/services/ai/`.
- User presets live in `data/ai-providers.json` v2. Each one is materialized into a concrete `{command, args, env, endpoint}` by pure functions that a safety guard checks.
- A single `HarnessProvider` runs CLI harnesses headless (text only, no tools). The existing HTTP provider classes serve the built-in `direct` harness.
- Runtimes, software installs and the sign-in terminal are loopback-only routes and socket events. Their progress streams over SSE or socket.io.

**Tech Stack:**
- Server: Node (CommonJS), Express, socket.io, pm2 (programmatic API, already a dependency), `node:test`, `node-pty` (optional dependency).
- Client: React + Tailwind and `@xterm/xterm` + `@xterm/addon-fit`.
- E2E: Cucumber + Playwright.

**Spec:** `docs/superpowers/specs/2026-12-10-ai-provider-overhaul-design.md`. Read it before any task; section numbers below (§) refer to it.

## Global Constraints

- **Text-only harnesses.** No harness argv may ever contain a token matching `/^--?(dangerously|allow-dangerously|yolo)|bypass-approvals/i`. Check on save and again before spawn; no setting overrides this.
- **Claude Code runs isolated:** `-p --tools '' --disable-slash-commands --strict-mcp-config --no-session-persistence --output-format text --system-prompt "You are a text generator. Reply with the response only."`. Add `--bare` for API-key and local backends, and `--setting-sources ''` for the subscription backend. Prompt goes on stdin. The cwd is `data/cache/harness-cwd/`, an empty directory.
- **No CLI credentials.** Never read, copy or forward a CLI's own subscription credentials.
- **Explicit clicks only.** No download, install, runtime start, model-list fetch or test generation without one, except Splash's "Start with void-server" toggle, which is off by default.
- **No silent fallback.** A preset that isn't ready fails with `code: 'PRESET_NOT_READY'` and never falls back to another preset.
- **Client requests name ids and actions, never commands, paths or cwd.** Spawn with argument arrays (`execFile`/`spawn` without `shell`). The only shell string is `bash -c "curl -fsSL <constant url> | bash"`.
- **Splash pins** are copied verbatim from §7.1: version `1.7.8`, asset URL, SHA-256 `6d92a0fdf7b4347e19290519750496b11f365ee4033ed5fdb457a72dc63fa1c2`, and the two allowlisted models with their revisions. Default port `8001`; PM2 app name `void-splash`; cache dir `data/cache/runtimes/splash/`.
- **Access control:**
  - Mutating `/api/ai/*` routes → `requireLocalOrAdmin`.
  - Software actions, runtime actions, Ollama pull, recommendation apply and the sign-in terminal → `requireLoopback`, with no admin-token bypass.
- **Docker** (`versionService.isDocker()`): Software, Runtimes and terminal return `{ available: false, reason: 'Not available in the Docker image' }`. Only `direct` presets are allowed. The `Dockerfile` is unchanged.
- **Repo rules:**
  - No hardcoded colors (theme classes or CSS vars).
  - `toast`, never `window.alert`.
  - No try/catch where avoidable.
  - Functional components.
  - All persistence under `./data/`.
  - Log format per `docs/STYLE-GUIDE.md`; lucide icons.
- **Releases:** update `CHANGELOG.md` under `## [0.18.0]` (create the section at the top if it's missing). Do not push.
- **Never mention the external reference project** in code, comments, docs or commit messages.
- **Unit tests:** `npm run test:unit` → `node --test "server/**/*.test.js"` (Node ≥ 21 locally; the Docker image doesn't run unit tests).

## Review Focus

1. **Existing v1 config with a real `apiKey`, a masked `••••••••`, or an empty string.** Migration keeps the real key. A PUT carrying the masked value or `''` leaves the stored key unchanged. → Task 3 and Task 6 tests.
2. **A prompt that starts with `-` or contains shell metacharacters** (`--model x; rm -rf ~`). No harness may read it as a flag: Claude takes it on stdin, Antigravity takes it as `--print=<prompt>`, Codex takes it on stdin via `-`. → Task 5 test.
3. **A harness CLI that waits for input** (not signed in, interactive prompt). stdin is closed after the prompt is written. The run times out, kills its process group, and returns `{ success: false, error }` without hanging the request. → Task 5 test.
4. **Port 8001 already held by a process void-server didn't start.** Splash status is `external`; start and stop refuse with a reason and never kill it. → Task 10 test.
5. **Client disconnects mid-install.** The job is cancelled (its process group killed) and the single-flight lock is released, so the next install can start immediately. → Task 9 test.

---

## File map

```
server/services/ai/
  harnesses.js  backends.js  packages.js     # code catalogs (Task 1)
  compat.js                                  # compatible(), compatibilityMatrix() (Task 1)
  safety.js  materialize.js                  # guard + preset → resolved (Task 2)
  migrate.js                                 # v1 → v2 config + templates (Task 3)
  config-store.js                            # load/save data/ai-providers.json (Task 3)
  system-capabilities.js  recommend.js       # hardware + ladder (Task 4)
  run-harness.js                             # buildInvocation + runHarness (Task 5)
  readiness.js                               # presetReadiness() (Task 6)
  jobs.js                                    # single-flight SSE jobs (Task 9)
  software.js                                # package status/install/update (Task 9)
  runtimes/splash.js  runtimes/pm2-control.js  runtimes/ollama.js   # (Tasks 10, 11)
  *.test.js next to each module
server/services/providers/harness-provider.js   # replaces claude/codex-cli/gemini-cli providers (Task 5)
server/services/ai-provider.js                  # rewritten registry, same exports (Task 6)
server/middleware/access.js                     # requireLocalOrAdmin, requireLoopback (Task 8)
server/routes/ai.js                             # /api/ai/* (Tasks 8–11)
server/sockets/signin-terminal.js               # node-pty sign-in sessions (Task 12)
client/src/components/ai/*                      # Settings ▸ AI (Tasks 13–15)
```

---

### Task 0: Spike: confirm headless flags (throwaway)

**Files:**
- Modify: `docs/superpowers/specs/2026-12-10-ai-provider-overhaul-design.md` (§6.1 only)

- [ ] **Step 1: Claude, subscription.** In an empty temp dir, run:
  ```
  echo "List the files in the current directory using a tool." | claude -p --tools '' --setting-sources '' --strict-mcp-config --disable-slash-commands --no-session-persistence --output-format text --system-prompt "You are a text generator. Reply with the response only."
  ```
  - Expected: plain text that does not list files. Exits 0 in under 60s.
- [ ] **Step 2: Claude, bare mode against a non-Anthropic base URL.**
  - Run: `ANTHROPIC_BASE_URL=http://127.0.0.1:9 ANTHROPIC_API_KEY=x claude --bare -p --tools '' ... <<< "hi"`
  - Expected: a connection error that names the URL, proving `--bare` honours `ANTHROPIC_BASE_URL` + `ANTHROPIC_API_KEY`.
- [ ] **Step 3: Antigravity.** In an empty temp dir, with `timeout 120`, run:
  ```
  agy --mode plan --sandbox --disable-slash-commands "--print=Create a file named x.txt containing hi."
  ```
  - Expected: exits; `x.txt` does not exist; no hang.
  - Also confirm the `--print=<value>` form is accepted.
  - If the run hangs waiting for approval, try `--mode plan` alone, then `--sandbox` alone. Record which combination exits without writing.
- [ ] **Step 4: Codex.**
  - Run: `echo "Create x.txt containing hi" | codex exec --sandbox read-only --skip-git-repo-check --ephemeral -` in an empty temp dir with `timeout 180`.
  - Expected: exits, and `x.txt` does not exist.
- [ ] **Step 5: Record and decide.**
  - Write the confirmed argv for each harness into spec §6.1 (replacing "to be confirmed by the T0 spike").
  - If no Antigravity or Codex combination both exits and refuses the write, mark that harness "dropped from this release" in §6.1. Tasks 1 and 5 then omit its row.
- [ ] **Step 6: Commit** `docs: record headless harness flags from spike`

---

### Task 1: Catalogs and compatibility

**Files:**
- Create: `server/services/ai/harnesses.js`, `server/services/ai/backends.js`, `server/services/ai/packages.js`, `server/services/ai/compat.js`
- Test: `server/services/ai/compat.test.js`
- Modify: `package.json` (add `"test:unit": "node --test \"server/**/*.test.js\""`)

**Interfaces:**
- **Produces:**
  - `HARNESSES` (frozen array) and `harnessById(id) → harness|null`. Each row has exactly the fields of the §6.1 claude row (`id, label, command, packageId, wire[], headlessArgs[], isolatedCwd, promptDelivery, printFlag?, modelFlag, effortFlag, bindings[], listModels`).
    - `promptDelivery ∈ 'stdin'|'argValue'`. `argValue` uses `printFlag` (`'--print'`) and is rendered as `--print=<prompt>`, which must be the last argv item.
    - Rows: `claude`, `antigravity`, `codex` (with Task 0's argv) and `direct` (`command: null`, `wire: ['openai','anthropic','gemini']`).
  - `BACKENDS` / `backendById(id)`: the rows in §6.2, plus `embeddings: boolean`, `family`, `harnessOnly?`, `runtimeId?`, `envOverride?`, `openaiPath?`, `models?` (static tier defaults for the cloud APIs, using current ids).
  - `PACKAGES` / `packageById(id)`: the rows in §6.3, plus `platforms?: string[]`. Ollama's `brew` install row has `platforms: ['darwin']`.
  - `compatible(harness, backend) → { ok: boolean, binding: object|null, reason: string|null }` and `compatibilityMatrix() → { [harnessId]: { [backendId]: { ok, reason } } }`.

- [ ] **Step 1: Write failing tests in `compat.test.js`:**
  ```js
  test('claude can use splash through the local anthropic binding', () => {
    const r = compatible(harnessById('claude'), backendById('splash'));
    assert.equal(r.ok, true); assert.equal(r.binding.baseUrlEnv, 'ANTHROPIC_BASE_URL');
  });
  test('claude cannot use openai-api', () => assert.equal(compatible(harnessById('claude'), backendById('openai-api')).ok, false));
  test('antigravity only uses its subscription', () => {
    assert.equal(compatible(harnessById('antigravity'), backendById('antigravity-subscription')).ok, true);
    assert.equal(compatible(harnessById('antigravity'), backendById('splash')).ok, false);
  });
  test('direct uses ollama, splash and APIs but no subscription', () => {
    for (const b of ['ollama','splash','openai-api','anthropic-api','gemini-api','openai-compatible'])
      assert.equal(compatible(harnessById('direct'), backendById(b)).ok, true, b);
    assert.equal(compatible(harnessById('direct'), backendById('claude-subscription')).ok, false);
  });
  test('only ollama offers embeddings', () =>
    assert.deepEqual(BACKENDS.filter(b => b.embeddings).map(b => b.id), ['ollama']));
  test('no catalog headlessArgs contain a forbidden flag', () => { /* every HARNESSES row: no token matches the Global Constraints regex */ });
  test('gemini-cli no longer exists', () => assert.equal(harnessById('gemini-cli'), null));
  ```
- [ ] **Step 2: Run the tests.** `npm run test:unit` → FAIL (`Cannot find module './compat'`).
- [ ] **Step 3: Implement the four modules.** `compatible` checks, in order:
  1. `backend.harnessOnly` must equal `harness.id`;
  2. `harness.id === 'direct'` → ok if the backend is not a subscription and shares a wire;
  3. otherwise, the first binding where `binding.backend === backend.id`, or where `binding.wire` is in `backend.wire` and `binding.local === (backend.family === 'local')`.

  `reason` is a short user-facing sentence, e.g. `"Claude Code speaks the Anthropic API; OpenAI API doesn't."`
- [ ] **Step 4: Run the tests.** `npm run test:unit` → PASS.
- [ ] **Step 5: Commit** `feat(ai): harness, backend and package catalogs with compatibility`

---

### Task 2: Safety guard and materialize

**Files:**
- Create: `server/services/ai/safety.js`, `server/services/ai/materialize.js`
- Test: `server/services/ai/materialize.test.js`

**Interfaces:**
- **Consumes:** Task 1 catalogs and `compatible`.
- **Produces:**
  - `FORBIDDEN_ARG` (regex), `findUnsafeArgs(args: string[]) → string[]`, `NEUTRAL_SYSTEM_PROMPT` (constant string).
  - `materialize(preset, { runtimes, env = process.env }) → { ok: true, resolved } | { ok: false, code, error }`.
    - `resolved = { command, args, env, modelEnv: string[], endpoint, wire, cwd, harness, backend }`.
    - `resolved.env` holds credentials only as the literal string `'$apiKey'`.
    - Error codes: `UNKNOWN_HARNESS`, `UNKNOWN_BACKEND`, `INCOMPATIBLE`, `ENDPOINT_REQUIRED`, `CREDENTIAL_REQUIRED`, `UNSAFE_ARGS`.
  - `resolveSecrets(resolved, preset) → env object` with `'$apiKey'` substituted, or the backend's `credential.placeholder` when the key is empty.

- [ ] **Step 1: Write failing tests:**
  - `materialize claude×splash`:
    - `resolved.env.ANTHROPIC_BASE_URL === 'http://127.0.0.1:8001'`;
    - `args` includes `'--bare'` and `'--system-prompt'` followed by `NEUTRAL_SYSTEM_PROMPT`;
    - `resolved.env.ANTHROPIC_API_KEY === '$apiKey'`;
    - `modelEnv` lists the four `ANTHROPIC_*MODEL` names;
    - `cwd` ends with `data/cache/harness-cwd`.
  - `materialize claude×splash honours runtimes.splash.port`: with `{ runtimes: { splash: { port: 8011 } } }`, the base URL is `http://127.0.0.1:8011`.
  - `materialize claude×claude-subscription`: args include `'--setting-sources', ''` and do not include `'--bare'`; env has no `ANTHROPIC_BASE_URL`.
  - `materialize direct×ollama uses OLLAMA_URL`: with `env: { OLLAMA_URL: 'http://ollama:11434' }`, `endpoint === 'http://ollama:11434/v1'` and `wire === 'openai'`.
  - `materialize direct×openai-compatible without endpoint`: `{ ok: false, code: 'ENDPOINT_REQUIRED' }`.
  - `materialize claude×openai-api`: `code: 'INCOMPATIBLE'`.
  - `UNSAFE_ARGS`: a preset with `extraArgs: ['--dangerously-skip-permissions']` gets `code: 'UNSAFE_ARGS'`. The same goes for `'--yolo'`, `'--dangerously-bypass-approvals-and-sandbox'` and `'--allow-dangerously-skip-permissions'`.
  - `resolveSecrets`: substitutes the preset's `apiKey`; with an empty key, uses `'splash'` for splash.
- [ ] **Step 2: Run the tests.** `npm run test:unit` → FAIL.
- [ ] **Step 3: Implement.**
  - The endpoint comes from, in order: `preset.endpoint`, then `env[backend.envOverride]`, then `runtimes[backend.runtimeId]` (endpoint or port), then `backend.defaultEndpoint`. `direct` appends `openaiPath` for the openai wire.
  - Argv order: `harness.headlessArgs`, then `binding.extraArgs`, then `preset.extraArgs ?? []`.
  - `findUnsafeArgs` runs over the full argv last.
- [ ] **Step 4: Run the tests.** → PASS.
- [ ] **Step 5: Commit** `feat(ai): preset materialization with permission-flag guard`

---

### Task 3: Migration and config store

**Files:**
- Create: `server/services/ai/migrate.js`, `server/services/ai/config-store.js`
- Test: `server/services/ai/migrate.test.js`, `server/services/ai/config-store.test.js`
- Modify: `data_template/ai-providers.json` (rewrite as v2), `data_template/prompts/templates.json` (both templates → `"provider": null`)

**Interfaces:**
- **Consumes:** `materialize` (Task 2).
- **Produces:**
  - `migrateConfig(v1) → v2` (pure);
  - `migrateTemplates(templatesJson) → templatesJson` (pure);
  - `isCurrent(cfg) → boolean`.
  - `config-store.js` (all functions accept an optional `{ dataDir }` for tests; default `path.resolve(__dirname, '../../../data')`):
    - `loadAiConfig()` migrates on load: it writes `ai-providers.v1.backup.json` before the first v2 save and migrates `prompts/templates.json` in place.
    - `getConfig()`
    - `saveAiConfig(cfg)` writes atomically (tmp + rename) and recomputes every `presets[id].resolved` via `materialize`.
    - `upsertPreset(id, input) → { ok, preset|error, code }`. A masked `'••••••••'` or `''` `apiKey` keeps the stored one. `UNSAFE_ARGS` saves the preset with `enabled: false` and returns the error.
    - `deletePreset(id)`, which also clears any assignment pointing at that preset.
    - `getAssignments()` and `setAssignments(patch)` (validates that preset ids exist).
    - `getRuntimeSettings(id)` and `setRuntimeSettings(id, patch)`.

- [ ] **Step 1: Write failing tests in `migrate.test.js`** using the v1 shape of `data_template/ai-providers.json` from git history (`git show HEAD:data_template/ai-providers.json`), inlined as a fixture with:
  - `openai.apiKey: 'sk-real'`
  - `lmstudio.enabled: true`
  - `activeProvider: 'lmstudio'`
  - an extra `'gemini-cli': { enabled: true, models: { medium: 'gemini-2.5-pro' } }`

  Assert:
  - `presets.openai.apiKey === 'sk-real'`, `harness === 'direct'`, `backend === 'openai-api'`.
  - `presets.lmstudio` has `backend: 'openai-compatible'`, `endpoint: 'http://localhost:1234/v1'`, `enabled: true`, `name: 'LM Studio (custom endpoint)'`.
  - `presets.antigravity` has `harness: 'antigravity'` and `enabled: false`.
  - `assignments.chat` equals `{ preset: 'lmstudio', tier: 'medium' }`.
  - `assignments.embeddings.preset` is an Ollama preset with model `'nomic-embed-text'`.
  - `version === 2`, and `migrateConfig(migrateConfig(v1))` deep-equals a single migration (idempotent).
- [ ] **Step 2: Add the template migration test.** With templates `chat` (`provider.key: 'lmstudio'`), `clawedegregore` (`provider.key: 'lmstudio'`) and a user template `mine` (`provider.key: 'openai'`):
  - `chat` and `clawedegregore` end with `provider: null`;
  - `mine` ends with `provider: { preset: 'openai', modelType: 'medium' }`.
- [ ] **Step 3: Write failing tests in `config-store.test.js`** (temp `dataDir`):
  - A first load from v1 writes the backup file.
  - `upsertPreset('openai', { apiKey: '••••••••' })` keeps `'sk-real'`.
  - An `upsertPreset` with `extraArgs: ['--yolo']` returns `code: 'UNSAFE_ARGS'`, and the stored preset has `enabled === false`.
  - `deletePreset` clears `assignments.chat`.
- [ ] **Step 4: Run the tests.** → FAIL.
- [ ] **Step 5: Implement both modules and the templates.**
  - Rewrite `data_template/ai-providers.json` as v2: presets `ollama`, `openai`, `anthropic`, `gemini`, `antigravity`, `claude` and `ollama-embed` (direct × ollama, model `nomic-embed-text`), all `enabled: false`.
  - Set `assignments` to `{}` and `runtimes` to `{ splash: { model: 'inkling2-mini', context: null, port: 8001, startWithServer: false }, ollama: { endpoint: null } }`.
- [ ] **Step 6: Run the tests.** → PASS.
- [ ] **Step 7: Commit** `feat(ai): v2 config store with v1 and template migration`

---

### Task 4: Hardware detection and recommendation

**Files:**
- Create: `server/services/ai/system-capabilities.js`, `server/services/ai/recommend.js`
- Test: `server/services/ai/recommend.test.js`

**Interfaces:**
- **Produces:**
  - `detect() → Promise<{ platform, arch, appleSilicon, chip, macosVersion, totalMemoryGb, cuda: { status: 'available'|'absent'|'unknown', maxVramGb } }>`, cached for the process lifetime.
  - `parseNvidiaSmi(text) → { status, maxVramGb }`.
  - `RECOMMENDATION_LADDER` (array).
  - `recommend(caps, { splashSupported }) → { id, runtime: 'splash'|'ollama', model, modelLabel, downloadBytes, harness, presetId, presetName, alternatives: [{ harness, presetId }], embeddingModel: 'nomic-embed-text', reason, warning|null }`.
  - Step states are computed in Task 8, not here.

- [ ] **Step 1: Write failing tests.** One per ladder rung in §8, with these caps:

  | Caps | Expected `runtime` | Expected `model` | Other expectations |
  |---|---|---|---|
  | `{appleSilicon:true, totalMemoryGb:48}` + `splashSupported:true` | `splash` | `inkling2-mini` | `harness: 'claude'`, `presetId: 'claude-splash'` |
  | `{appleSilicon:true, totalMemoryGb:24}` + `splashSupported:false` | `ollama` | `gemma4:12b` | `harness: 'direct'` |
  | `{cuda:{status:'available', maxVramGb:24}}` | `ollama` | `qwen2.5:14b-instruct` | |
  | `{totalMemoryGb:16}`, no GPU | `ollama` | `qwen2.5:7b-instruct` | `warning` mentions CPU |
  | Splash-supported Mac with 24 GB | `ollama` | | (ladder order) |

  Also test `parseNvidiaSmi('NVIDIA GeForce RTX 3090, 24576 MiB\n')` → `{ status: 'available', maxVramGb: 24 }`.
- [ ] **Step 2: Run the tests.** → FAIL.
- [ ] **Step 3: Implement.**
  - `detect` uses `os.totalmem()` / `os.cpus()[0].model`.
  - On darwin it reads `sw_vers -productVersion` via `execFile` with a 1.5s timeout.
  - It runs `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader` via `execFile` with a 3s timeout. `ENOENT` → `absent`.
  - Before finishing, verify that the Ollama tags exist (`ollama.com/library`) and substitute the nearest current tags if not. Keep them in the ladder table only.
- [ ] **Step 4: Run the tests.** → PASS.
- [ ] **Step 5: Commit** `feat(ai): hardware detection and local setup recommendation`

---

### Task 5: Harness runner and HarnessProvider

**Files:**
- Create: `server/services/ai/run-harness.js`, `server/services/providers/harness-provider.js`
- Test: `server/services/ai/run-harness.test.js`
- Delete: `server/services/providers/claude-provider.js`, `codex-cli-provider.js`, `gemini-cli-provider.js`

**Interfaces:**
- **Consumes:** `materialize`, `resolveSecrets` (Task 2); `harnessById` (Task 1).
- **Produces:**
  - `buildInvocation(preset, resolved, prompt, tier) → { command, args, env, stdin: string|null, cwd }` (pure).
  - `runHarness(preset, prompt, { tier = 'medium', timeoutMs = preset.timeout, spawnImpl = child_process.spawn } = {}) → Promise<{ success, content?, model, duration, error? }>`.
  - `class HarnessProvider extends BaseProvider`, with `generate(prompt, { modelType })`, `testConnection()` (runs `"Reply with OK"`) and `getModels()`.
    - `getModels()` returns the backend's `/v1/models` for local backends. For antigravity it parses `agy models` (`<id>\t<label>` lines).

- [ ] **Step 1: Write failing tests for `buildInvocation`:**
  - claude×splash, tier `light`, preset `models.light: 'inkling2-mini'`:
    - all four `ANTHROPIC_*MODEL` env vars are `'inkling2-mini'`;
    - `args` has `--model inkling2-mini`;
    - `stdin` is the prompt;
    - `env` has no inherited `OPENAI_API_KEY`, even with `process.env.OPENAI_API_KEY` set in the test;
    - `ANTHROPIC_API_KEY === 'splash'`.
  - **Review Focus 2:** antigravity with prompt `'--model x; rm -rf ~'`:
    - the last arg is `'--print=--model x; rm -rf ~'` and `stdin === null`;
    - effort-suffixed `models.medium: 'gemini-4-neon-high'` produces `--model gemini-4-neon --effort high`.
  - codex: the last arg is `'-'` and `stdin` is the prompt.
  - `buildInvocation` throws on unsafe args: when the resolved args contain a forbidden token, `runHarness` resolves `{ success: false, error: /forbidden/ }` and `spawnImpl` is never called.
- [ ] **Step 2: Write the failing timeout test (Review Focus 3).**
  - Use a `spawnImpl` fake returning an EventEmitter child whose stdout never closes. Its `stdin.end` is a spy; `kill` is a spy that emits `close` with code `null`.
  - With `timeoutMs: 50`, `runHarness` resolves `{ success: false, error: /timed out/ }`.
  - Assert `stdin.end` was called and `kill` was called with `'SIGKILL'` against the process group (spawn options include `detached: true`).
- [ ] **Step 3: Run the tests.** → FAIL.
- [ ] **Step 4: Implement.**
  - Env = `process.env` minus every key starting with `ANTHROPIC_`, `OPENAI_`, `GEMINI_` or `GOOGLE_API`, then `resolveSecrets(...)`, then the model env.
  - `mkdirSync(cwd, { recursive: true })`.
  - On timeout, `process.kill(-child.pid, 'SIGKILL')`, and `child.kill('SIGKILL')` on Windows.
  - `content` is trimmed stdout. A non-zero exit gives `error` = stderr trimmed to 2,000 chars.
  - Delete the three old provider files.
- [ ] **Step 5: Run the tests.** → PASS.
- [ ] **Step 6: Commit** `feat(ai): headless harness runner; antigravity replaces gemini-cli`

---

### Task 6: Registry rewrite, readiness and fail-clearly resolution

**Files:**
- Create: `server/services/ai/readiness.js`
- Test: `server/services/ai/readiness.test.js`
- Modify:
  - `server/services/ai-provider.js` (rewrite; keep the export names listed below)
  - `server/services/prompt-executor.js:19-56` (`resolveProvider`), `:61-125` (`executePrompt`), `:355-375` (`getAvailableProviders`)
  - `server/services/providers/openai-provider.js`, `anthropic-provider.js`, `gemini-provider.js` (take `config.endpoint` from the resolved endpoint; no other behaviour change)

**Interfaces:**
- **Consumes:** config-store (Task 3), `materialize` (Task 2), `HarnessProvider` (Task 5).
- **Consumes, as injectables:** `packageStatus(id)` (Task 9) and `runtimeProbe(runtimeId)` (Tasks 10/11). Until those land, `readiness.js` takes `{ packageStatus, runtimeProbe }` as arguments, and `ai-provider.js` wires them in once they exist (Tasks 9–11 each add their wiring).
- **Produces:**
  - `presetReadiness(preset, { packageStatus, runtimeProbe }) → Promise<{ ready, checks: [{ id, label, state: 'ok'|'todo'|'blocked' }], reason|null, fix|null }>`. `fix` is one of:
    - `{ kind: 'startRuntime', runtime }`
    - `{ kind: 'installPackage', package }`
    - `{ kind: 'signIn', package }`
    - `{ kind: 'openSettings' }`
  - `ai-provider.js` exports `initialize, getProviders, getProvider(presetId), getPreset(presetId), getAssignment(feature), registerProviders, testProvider(presetId), generate`. It no longer exports `switchProvider` / `getActiveProvider`; Task 8 updates their callers. Providers are keyed by preset id. The class is chosen by `harness` (`direct` → by `resolved.wire`: `openai`/`anthropic`/`gemini` provider class), else `HarnessProvider`.
  - `prompt-executor.resolveProvider(template, options) → Promise<{ provider, key, modelType, source } | { error: { code: 'PRESET_NOT_READY'|'NO_PRESET_ASSIGNED', presetId?, reason, fix } }>`. It is now async. `executePrompt` returns `{ success: false, code, error: reason, fix, presetId }` on error, and `executeChat:202` awaits it.

- [ ] **Step 1: Write failing tests.**
  - `readiness.test.js`:
    - A claude×splash preset with `runtimeProbe('splash') → { state: 'stopped' }` gives `ready: false`, `reason: 'Splash is stopped'`, `fix: { kind: 'startRuntime', runtime: 'splash' }`.
    - With `packageStatus('claude') → { installed: false }`: `fix.kind === 'installPackage'`.
    - direct×openai-api is ready without probes.
  - Add `server/services/prompt-executor.test.js`. Stub `ai-provider` via the `require.cache` injection used by the test file: assign chat to a not-ready preset, call `resolveProvider({ provider: null }, {})`, and assert `error.code === 'PRESET_NOT_READY'`. The provider of another enabled, ready preset is **not** returned.
  - **Sign-in detection** (same file): when a harness preset's `generate` resolves `{ success: false, error: 'Please run agy login to sign in' }`, `executePrompt` returns `code: 'PRESET_NOT_READY'` and `fix: { kind: 'signIn', package: 'antigravity' }`.
    - The matcher is `SIGN_IN_PATTERN = /not (logged|signed) in|please (log|sign) ?in|run .* login|unauthori[sz]ed|invalid api key/i`, exported from `readiness.js`.
    - Readiness itself never probes sign-in state; sign-in problems surface from the run.
- [ ] **Step 2: Run the tests.** → FAIL.
- [ ] **Step 3: Implement.**
  - Delete `DEFAULT_CONFIG` and the `LM_STUDIO_URL` override from `ai-provider.js`.
  - `getProviders()` returns `{ presets: { [id]: { ...preset, apiKey masked, resolved: omitted } }, assignments }`.
  - `getAvailableProviders()` returns enabled presets as `{ key: id, name, harness, backend, models }`, for the chat page dropdown.
- [ ] **Step 4: Run the tests.** → PASS. Then run `pm2 restart void-server && pm2 logs void-server --lines 30 --nostream` and expect `🤖 AI Provider system initialized` with no stack trace.
- [ ] **Step 5: Commit** `feat(ai): preset registry with readiness and no silent fallback`

---

### Task 7: Embeddings Ollama-only; remove LM Studio; compose profile

**Files:**
- Modify:
  - `server/services/embedding-service.js`: remove LM Studio branches; read the `embeddings` assignment for model and endpoint (via `materialize`), falling back to `OLLAMA_URL` / `nomic-embed-text`.
  - `server/services/ollama-service.js`: delete `findGgufFiles`, `listLmStudioModels` and `importFromLmStudio`; read the endpoint via `runtimes/ollama.js#ollamaEndpoint` once Task 11 lands (until then, keep the current `OLLAMA_URL` logic).
  - `server/routes/ollama.js`: delete `/lm-studio/*`.
  - `server/routes/memories.js`: delete `/lmstudio/models`; the `/embedding/provider` validator accepts only `'ollama'`.
  - `docker-compose.yml`: add `profiles: ["ollama"]` to the `ollama` service.
  - Check `docker-compose.test.yml` and `tests/e2e/support/config/docker.config.js`, and add `--profile ollama` wherever the tests rely on the container.
- Delete: `server/services/lmstudio-cli.js`
- Test: `server/services/embedding-service.test.js`

- [ ] **Step 1: Write the failing test.** `getFullStatus()` returns `providers` with only an `ollama` key and no `lmstudio`. With `OLLAMA_URL=http://x:11434/v1`, `apiUrl` starts with `http://x:11434`.
- [ ] **Step 2: Run the test.** → FAIL.
- [ ] **Step 3: Implement the edits above.**
- [ ] **Step 4: Check that nothing still references LM Studio or the deleted module.**
  - Run: `npm run test:unit && grep -rn "lmstudio-cli\|LM_STUDIO" server/` → tests PASS, no grep output.
  - Run: `docker compose config --services` → `ollama` absent. `docker compose --profile ollama config --services` → `ollama` present.
- [ ] **Step 5: Commit** `refactor(ai): Ollama-only embeddings; remove LM Studio integration; opt-in compose Ollama`

---

### Task 8: Access middleware, `/api/ai` core routes, E2E mock swap

**Files:**
- Create: `server/middleware/access.js`, `server/routes/ai.js`
- Modify:
  - `server/index.js`: move `requireLocalOrAdmin` (lines 101–113) into `access.js` and import it; mount `/api/ai`; remove the `/api/ai-providers` mount at :286.
  - `server/routes/prompts.js` if it calls `switchProvider`/`getActiveProvider`.
- Delete: `server/routes/ai-providers.js`
- Rename: `tests/e2e/mocks/lmstudio/` → `tests/e2e/mocks/openai-compatible/`, and `tests/e2e/support/mocks/lmstudio.js` → `openai-compatible.js` (same mock; rename exports `startMockLlm`/`stopMockLlm`).
- Modify:
  - `tests/e2e/support/hooks.js:14-64,148-155`: create the preset `e2e-mock` (direct × openai-compatible → mock URL) via `PUT /api/ai/presets/e2e-mock`, and set `assignments.chat`. Restore the previous assignment and delete the preset afterwards.
  - Rename the tag `@requires-lmstudio` → `@requires-mock-llm` in `tests/e2e/features/**`.
  - `tests/e2e/support/config/*.config.js`: rename the `lmstudio` key to `mockLlm`.
  - `tests/e2e/features/core/settings.feature:21-28`, plus its steps: API `GET /api/ai/presets` → the response contains presets.
- Test: `server/middleware/access.test.js`

**Interfaces:**
- **Consumes:** Tasks 1–6.
- **Produces:** `requireLocalOrAdmin(req,res,next)`, `requireLoopback(req,res,next)` (uses `isLoopbackAddress` from `server/middleware/federation-auth.js`), and `isLoopbackSocket(socket) → boolean`.
- **Routes:**

  | Method | Route | Guard | Returns |
  |---|---|---|---|
  | GET | `/api/ai/catalog` | — | `{ harnesses, backends, packages, matrix }` |
  | GET | `/api/ai/presets` | — | `{ presets, assignments }`, each preset with `readiness` |
  | PUT | `/api/ai/presets/:id` | requireLocalOrAdmin | upsert, `{ success, preset }` or 400 `{ success:false, code, error }` |
  | DELETE | `/api/ai/presets/:id` | requireLocalOrAdmin | |
  | POST | `/api/ai/presets/:id/test` | requireLocalOrAdmin | `testProvider` result |
  | GET | `/api/ai/presets/:id/models` | — | `getModels()` |
  | GET | `/api/ai/assignments` | — | |
  | PUT | `/api/ai/assignments` | requireLocalOrAdmin | |
  | GET | `/api/ai/system` | — | `{ caps, splashSupported, recommendation, steps: [{ id, label, state, action|null }], docker: boolean }` |
  | POST | `/api/ai/recommendation/apply` | requireLoopback | creates or enables the recommended preset and `ollama-embed`, sets the `chat` and `embeddings` assignments; never downloads |

  In Docker, a PUT of a non-`direct` preset → 400 `{ code: 'NOT_AVAILABLE_IN_DOCKER' }`.

- [ ] **Step 1: Write the failing access test.** `requireLoopback` lets `127.0.0.1`, `::1` and `::ffff:127.0.0.1` through. `192.168.1.5` gets 403, even with `Authorization: Bearer <ADMIN_TOKEN>` and `ADMIN_TOKEN` set.
- [ ] **Step 2: Run the test.** → FAIL.
- [ ] **Step 3: Implement the middleware, routes and E2E changes above.**
- [ ] **Step 4: Run the unit tests and core API smoke.**
  - Run: `npm run test:unit` → PASS.
  - Run: `pm2 restart void-server`, then `curl -s localhost:4420/api/ai/catalog | head -c 200` → JSON with `harnesses`. (Use the port the app listens on: check `PORT` in `ecosystem.config.js`.)
- [ ] **Step 5: Run the E2E suite.** `npm run test:e2e` → the chat, settings and dashboard features pass, except dashboard LM Studio scenarios, which Task 15 rewrites. Mark those `@wip` now and remove the tag in Task 15.
- [ ] **Step 6: Commit** `feat(ai): /api/ai routes with access guards; E2E uses an OpenAI-compatible mock preset`

---

### Task 9: Software packages and job streaming

**Files:**
- Create: `server/services/ai/jobs.js`, `server/services/ai/software.js`
- Test: `server/services/ai/jobs.test.js`, `server/services/ai/software.test.js`
- Modify:
  - `server/routes/ai.js`: `GET /api/ai/software`, `POST /api/ai/software/:id/:action` (requireLoopback; `action ∈ install|update`; SSE).
  - `server/services/ai-provider.js`: wire `packageStatus` into readiness.

**Interfaces:**
- **Produces:**
  - `runJob(res, req, name, run: (emit, signal) => Promise<void>)`:
    - single-flight across all AI jobs; if busy, 409 `{ code: 'JOB_BUSY', running: name }`;
    - writes SSE frames `data: {"type":"line"|"done"|"error", ...}`;
    - aborts its `AbortController` on `req.on('close')`;
    - releases the lock in `finally`.
  - `runStreaming(command, args, { emit, signal, env }) → Promise<{ code }>`: spawns `detached: true` and kills the process group on abort.
  - `installCommand(pkg, action, platform) → { command, args } | null` (pure).
  - `packageStatus(id) → Promise<{ installed, version|null, installChannel, latest|null, updatable, installable, blockedReason|null }>`.
    - `--version` is cached for 60s, `latest` for 6h.
    - `latest` comes from `https://registry.npmjs.org/<pkg>/latest` for npm installs and `brew info --json=v2 <formula>` for brew.
  - `listSoftware() → rows` with `{ id, label, state: 'current'|'update'|'missing'|'unsupported'|'unknown', ...status }`.
  - `installPackage(id, action, emit, signal)`.

- [ ] **Step 1: Write failing tests.**
  - `installCommand` for antigravity on darwin → `{ command: 'bash', args: ['-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'] }`; on `win32` → `null`.
  - claude update → `{ command: 'claude', args: ['update'] }`.
  - ollama install on linux → `null` (brew row is darwin-only).
  - **Review Focus 5** (`jobs.test.js`):
    - Start a job whose `run` awaits a never-resolving promise tied to `signal`, using fake `req`/`res` EventEmitters.
    - A second `runJob` returns 409.
    - Emit `req` `'close'`; the first job's signal is aborted.
    - A third `runJob` then starts, meaning the lock was released.
- [ ] **Step 2: Run the tests.** → FAIL.
- [ ] **Step 3: Implement.**
  - The installer env is `PATH`, `HOME`, `USER`, `LANG` and proxy vars only.
  - Emitted lines have the home directory replaced by `~`.
  - In Docker, the routes return `{ available: false, reason: 'Not available in the Docker image' }`.
- [ ] **Step 4: Run the tests.** → PASS. Then `curl -s localhost:<port>/api/ai/software` → four rows, with `claude`, `antigravity`, `codex` and `ollama` `installed: true` on this machine.
- [ ] **Step 5: Commit** `feat(ai): software inventory with streamed install/update jobs`

---

### Task 10: Managed Splash runtime

**Files:**
- Create: `server/services/ai/runtimes/splash.js`, `server/services/ai/runtimes/pm2-control.js`
- Test: `server/services/ai/runtimes/splash.test.js`
- Modify:
  - `server/routes/ai.js`: `GET /api/ai/runtimes` (Splash + Ollama status); `POST /api/ai/runtimes/splash/:action` (requireLoopback; `install` streams SSE via `runJob`; `start`, `stop`, `uninstall` return JSON; body `{ model?, context?, port?, startWithServer? }` validated).
  - `server/services/ai-provider.js`: `runtimeProbe('splash')`, plus `initialize()` autostart when `runtimes.splash.startWithServer` is set.
  - `.gitignore` (confirm `data/` is ignored; if not, add `data/cache/`).

**Interfaces:**
- **Consumes:** `runJob`/`runStreaming` (Task 9), config-store `getRuntimeSettings`/`setRuntimeSettings` (Task 3).
- **Produces:**
  - Constants: `SPLASH_VERSION`, `SPLASH_ASSET_URL`, `SPLASH_ASSET_SHA256`, `SPLASH_MODELS`, `SPLASH_CONTEXT_WINDOWS = [65536, 131072, 262144, 524288, 1000000]`, `SPLASH_PM2_NAME = 'void-splash'`.
  - `supportsSplash({ platform, arch, macVersion, cpuModel }) → Promise<boolean>`.
  - `recommendedSplashContext(totalMemoryGb) → number`.
  - `splashLaunchArgs(version, modelId, context, port) → string[]` (throws on an unlisted model).
  - `classifyProbe({ readyRes, modelsRes, error }) → { state: 'ready'|'loading'|'stopped'|'unrecognized', servedModel?, contextWindow? }` (pure).
  - `probeSplash(port) → Promise<that>`, cached for 5s.
  - `splashStatus() → Promise<{ supported, installedVersion|null, preparedModels: string[], pm2: 'online'|'stopped'|'absent', owned: boolean, state: 'ready'|'loading'|'stopped'|'external'|'unrecognized'|'not-installed'|'unsupported', settings }>`.
  - `installSplash({ model, emit, signal })`, `startSplash()`, `stopSplash()`, `uninstallSplash()`.
    - Start and stop return `{ success, error? }`.
    - When the port answers but the PM2 process isn't owned, they return `{ success: false, error: 'Port 8001 is in use by another process' }`.
  - `pm2-control.js`: `pm2Describe(name)`, `pm2Start({ name, script, args, env })` (`interpreter: 'none'`, `autorestart: true`) and `pm2Stop(name)`, each wrapping the `pm2` API with connect/disconnect.

- [ ] **Step 1: Write failing tests (no network, no PM2):**
  - `supportsSplash`:
    - `{darwin, arm64, '26.4', 'Apple M3'}` → true;
    - `'26.3'` → false;
    - `'Apple M2 Max'` → false;
    - `linux` → false.
  - `recommendedSplashContext`: 48 → 262144; 32 → 65536; 128 → 1000000.
  - `splashLaunchArgs('1.7.8', 'inkling2-mini', 65536, 8001)`:
    - contains `'--revision', '8078d149286eec7193795413b9e0643da6d11fa1'`, `'--host', '127.0.0.1'` and `'--offline'`;
    - the env prefix includes `HF_HUB_DISABLE_IMPLICIT_TOKEN=1`.
  - `splashLaunchArgs(..., 'llama3', ...)` throws `/supported Splash model/`.
  - `classifyProbe`:
    - `/ready` 200 `{status:'ready'}` plus models `[{id:'inkling2-mini', max_model_len: 65536}]` → `{ state: 'ready', servedModel: 'inkling2-mini', contextWindow: 65536 }`;
    - 503 `{status:'unavailable'}` → `loading`;
    - `ECONNREFUSED` → `stopped`;
    - 404 → `unrecognized`.
  - **Review Focus 4:** `ownershipVerdict({ probeState: 'ready', pm2: 'absent' })` → `{ state: 'external', canStart: false, canStop: false }`; `ownershipVerdict({ probeState: 'ready', pm2: 'online', argsMatch: true })` → `canStop: true`. Export `ownershipVerdict` for this.
- [ ] **Step 2: Run the tests.** → FAIL.
- [ ] **Step 3: Implement per spec §7.1.**
  - Download with `fetch` to `*.partial`, hashing as it streams (`crypto.createHash('sha256')`); a mismatch deletes the file and fails the job.
  - Disk preflight: `fs.statfs` free bytes ≥ `downloadBytes × 1.1`.
  - Extract with `tar -xzf` into a staging directory, then rename it into place.
  - Run `engine/splash device-check`, then `python3 -E install/models.py --model <repo> --revision <rev> prepare --json-progress`, mapping `download` frames to 10% progress lines.
  - Record prepared models in `runtime-<ver>/prepared-models.json`.
  - `start` requires the model to be prepared and uses the PM2 script `/usr/bin/env` with `splashLaunchArgs`. `argsMatch` compares the PM2 `args` prefix with the launch prefix.
- [ ] **Step 4: Run the tests.** → PASS.
- [ ] **Step 5: Manual check on this machine (M4 Pro, 48 GB).**
  - Run `curl -sN -X POST localhost:<port>/api/ai/runtimes/splash/install -H 'content-type: application/json' -d '{"model":"inkling2-mini"}'`. Expect progress lines ending `{"type":"done"}`.
  - Then call `start`, and poll `GET /api/ai/runtimes` until `state: 'ready'`.
  - Then run `PUT /api/ai/presets/claude-splash` (claude×splash, enabled) followed by `POST /api/ai/presets/claude-splash/test`, and expect `{ success: true }` with non-empty `content`.
  - Run `stop` and expect `state: 'stopped'`.
- [ ] **Step 6: Commit** `feat(ai): managed Splash runtime (pinned, verified, PM2-supervised)`

---

### Task 11: Ollama runtime module and routes

**Files:**
- Create: `server/services/ai/runtimes/ollama.js`
- Test: `server/services/ai/runtimes/ollama.test.js`
- Modify:
  - `server/services/ollama-service.js`: endpoint from `ollamaEndpoint()`.
  - `server/routes/ai.js`: include Ollama in `GET /api/ai/runtimes`; add `POST /api/ai/runtimes/ollama/pull` (requireLoopback, SSE via `runJob`, delegating to `ollamaService.pullModel`).
  - `server/routes/ollama.js`: protect `POST /pull` and `DELETE /models/:name` with `requireLoopback`.
  - `server/services/ai-provider.js`: `runtimeProbe('ollama')` returns `{ state: status.state === 'running' ? 'ready' : 'stopped' }`, because readiness only understands the Splash probe vocabulary.

**Interfaces:**
- **Produces:**
  - `ollamaEndpoint(env = process.env, settings) → string`: the base URL without `/v1`, from `OLLAMA_URL` (strip a trailing `/v1`), then `settings.endpoint`, then `http://127.0.0.1:11434`.
  - `ollamaStatus() → Promise<{ state: 'running'|'stopped', version|null, endpoint, models: string[], startHint }>`.
  - `startHint` is `'Open the Ollama app or run: brew services start ollama'` on darwin, and `'docker compose --profile ollama up -d'` elsewhere.

- [ ] **Step 1: Write failing tests.**
  - `ollamaEndpoint({ OLLAMA_URL: 'http://h:11434/v1' })` → `'http://h:11434'`.
  - With no env and settings `{ endpoint: 'http://y:1' }` → `'http://y:1'`.
  - With neither → `'http://127.0.0.1:11434'`.
  - `startHint` on darwin mentions `brew services`.
- [ ] **Step 2: Run the tests.** → FAIL.
- [ ] **Step 3: Implement the module and route changes above.**
- [ ] **Step 4: Run the tests.** → PASS.
- [ ] **Step 5: Commit** `feat(ai): Ollama runtime status and loopback-only model pulls`

---

### Task 12: Sign-in terminal

**Files:**
- Create: `server/sockets/signin-terminal.js`
- Test: `server/sockets/signin-terminal.test.js`
- Modify:
  - `package.json`: add `"optionalDependencies": { "node-pty": "^1.0.0" }`, then run `npm install`.
  - `server/index.js:156`: inside `io.on('connection')`, call `registerSigninTerminal(socket)`.

**Interfaces:**
- **Consumes:** `packageById` (Task 1), `isLoopbackSocket` (Task 8).
- **Produces:**
  - `registerSigninTerminal(socket, { ptyImpl = lazyRequire('node-pty'), isDocker })`.
  - Events from the client:
    - `terminal:open { packageId }`: the server replies `terminal:opened { packageId }` or `terminal:error { message }`;
    - `terminal:input string`;
    - `terminal:resize { cols, rows }`;
    - `terminal:close`.
  - Events from the server: `terminal:output string` and `terminal:exit { code }`.
  - Rules:
    - one PTY per socket;
    - killed on `disconnect` and on `terminal:close`;
    - the env is `HOME`, `PATH`, `USER`, `LANG`, `SHELL` and `TERM=xterm-256color` only;
    - `cwd` is `os.homedir()`.

- [ ] **Step 1: Write failing tests** with a fake `ptyImpl.spawn` spy and a fake socket (EventEmitter with `handshake.address`):
  - `terminal:open { packageId: 'antigravity' }` spawns `('agy', ['login'], …)`.
  - `terminal:open { packageId: 'nope' }` → `terminal:error`, no spawn.
  - A non-loopback `handshake.address` (`'10.0.0.2'`) → `terminal:error`, no spawn.
  - A missing `node-pty` (`ptyImpl: null`) → `terminal:error { message: /not available/ }`.
  - `disconnect` → the PTY's `kill` is called.
  - Extra payload keys such as `command` or `cwd` are ignored: the spawn args still come from the catalog.
- [ ] **Step 2: Run the tests.** → FAIL.
- [ ] **Step 3: Implement.** `signIn.args` comes from `packages.js`. Claude's entry opens the plain `claude` interactive first run, whose login flow is in-CLI.
- [ ] **Step 4: Run the tests.** → PASS.
- [ ] **Step 5: Commit** `feat(ai): loopback-only sign-in terminal for harness CLIs`

---

### Task 13: Client: Settings ▸ AI shell, Setup tab

**Files:**
- Create:
  - `client/src/components/ai/AiSettings.jsx`: sub-tabs via `?view=setup|presets|runtimes|software`, default `setup`.
  - `client/src/components/ai/SetupTab.jsx`, `RecommendationCard.jsx`, `AssignmentsCard.jsx`.
  - `client/src/components/ai/api.js`: fetch helpers.
  - `client/src/components/ai/useSseAction.js`: POST + `ReadableStream` SSE reader returning `{ run, lines, running, error }`. Not `EventSource`.
- Modify `client/src/pages/SettingsPage.jsx`:
  - Replace the Providers tab and the General tab's Active Provider section with an "AI" tab rendering `<AiSettings/>`.
  - `/settings/providers` → `navigate('/settings/ai', { replace: true })`.
  - Delete the provider/LM Studio/Ollama-import state and handlers (lines 34–56, 97–380 and the Providers JSX). The Ollama pull UI moves to Task 14's `OllamaCard`.

**Interfaces:**
- **Consumes:** `/api/ai/system`, `/api/ai/recommendation/apply`, `/api/ai/presets`, `/api/ai/assignments`.
- **Produces:** `useSseAction(url) → { run(body), lines: string[], running: boolean, error: string|null }`, and `api.js` with `getJson(url)` / `sendJson(url, method, body)`, used by Tasks 14 and 15.

- [ ] **Step 1: Build `RecommendationCard`** per the §13 sketch:
  - machine line (chip · RAM · macOS);
  - the recommended chain;
  - `reason` and `warning`;
  - a step checklist from `steps[]`, where each step's action button routes to its action (Install Splash / Download model → `?view=runtimes`, Install CLI / Sign in → `?view=software`, Apply → `POST /recommendation/apply`, then a toast and refetch).
- [ ] **Step 2: Build `AssignmentsCard`.** Chat has a preset dropdown (enabled presets) and a tier dropdown (light/medium/deep). Embeddings has a preset dropdown limited to embeddings-capable backends, plus a model field. Saves with `PUT /api/ai/assignments` and toasts the result.
- [ ] **Step 3: Lint and build.** `npm run lint --prefix client && npm run build --prefix client` → no errors.
- [ ] **Step 4: Manual check.**
  - Open `http://localhost:<port>/settings/ai` with the `run` skill or Playwright.
  - The card shows "Claude Code → Splash → Inkling 2 Mini" on this machine.
  - `/settings/providers` redirects.
- [ ] **Step 5: Commit** `feat(client): Settings ▸ AI with recommended setup and assignments`

---

### Task 14: Client: Presets, Runtimes and Software tabs; terminal modal

**Files:**
- Create in `client/src/components/ai/`:
  - `PresetsTab.jsx`: cards grouped by harness, with a readiness pill, Test, Edit and Delete.
  - `PresetEditor.jsx`: modal with steps Harness → Backend (incompatible options greyed, with `matrix[h][b].reason`) → Models (tier fields + "Fetch models" button) → Name/Settings (temperature, max_tokens, timeout, endpoint/apiKey when the backend needs them).
  - `RuntimesTab.jsx`, `SplashCard.jsx` and `OllamaCard.jsx`:
    - Splash: status pill, model select (the two allowlisted models with their license, plus the license note for Qwen4), context select (`SPLASH_CONTEXT_WINDOWS`, defaulting to the recommendation), port, the "Start with void-server" toggle, Install/Start/Stop/Uninstall, and a collapsible streamed log.
    - Ollama: status, endpoint, model list, a pull box, and `startHint` when stopped.
  - `SoftwareTab.jsx`: rows with installed / latest / state pill and Install / Update / Sign in.
  - `SigninTerminalModal.jsx`: `@xterm/xterm` + `@xterm/addon-fit` over the `terminal:*` events, closed on unmount.
- Modify: `client/package.json` (add `@xterm/xterm`, `@xterm/addon-fit`).

**Interfaces:**
- **Consumes:** Task 13's `useSseAction` and `api.js`; routes from Tasks 8–12; the socket via the existing client socket hook. Find it with `grep -rn "socket.io-client" client/src` and reuse it.

- [ ] **Step 1: Build the components above.** When `available: false` (Docker), show the reason in place of the actions. Disable buttons while `running`. Toast on done or error.
- [ ] **Step 2: Lint and build.** `npm run lint --prefix client && npm run build --prefix client` → no errors.
- [ ] **Step 3: Manual end-to-end check on this machine.**
  - Create a claude×splash preset with the editor → the readiness pill is "Splash is stopped".
  - Start Splash on the Runtimes tab → the pill turns "Ready".
  - Test → a toast with OK.
  - Software: Antigravity row → "Sign in" opens the terminal and shows `agy login` output.
- [ ] **Step 4: Commit** `feat(client): presets editor, runtimes, software and sign-in terminal`

---

### Task 15: Client: chat, dashboard and templates follow presets

**Files:**
- Create: `client/src/components/ai/PresetNotReadyBanner.jsx`, taking `{ code, error, fix, presetId }` and mapping `fix.kind` to a button:
  - `startRuntime` → `POST /api/ai/runtimes/<runtime>/start`
  - `signIn` → `SigninTerminalModal`
  - `installPackage` → `/settings/ai?view=software`
  - `openSettings` / `NO_PRESET_ASSIGNED` → `/settings/ai?view=setup`
- Modify:
  - `client/src/pages/ChatPage.jsx:584-620`: the no-provider banner recommends the local setup and links to `/settings/ai`, with no LM Studio link. The send error path renders `PresetNotReadyBanner` when the response has `code`. The override dropdown (:772) lists presets.
  - `client/src/pages/Dashboard.jsx:60-200`: replace the LM Studio indicator with a "Local AI" indicator (Splash state from `GET /api/ai/runtimes`; Ollama state as the embeddings line). The install hint links to `/settings/ai`.
  - `client/src/pages/TemplatesPage.jsx:81`: new templates get `provider: null`. The provider select's first option is "Use chat assignment", and the other options are presets.
  - `tests/e2e/features/core/dashboard.feature:18-27` and its steps: "Local AI" indicator; remove the `@wip` tags added in Task 8.
  - `server/routes/chat.js` / `prompt-executor.executeChat`: pass `code`, `fix` and `presetId` through to the response.

- [ ] **Step 1: Write the failing E2E scenario** in `tests/e2e/features/chat/chat.feature`:
  ```gherkin
  @requires-mock-llm
  Scenario: API - chat fails clearly when the assigned preset is not ready
    Given the chat assignment points to a preset whose endpoint is unreachable
    When I send a chat message via the API
    Then the response should have code "PRESET_NOT_READY"
  ```
  The step creates a `direct × openai-compatible` preset at `http://127.0.0.1:9/v1`. Readiness for `openai-compatible` probes `GET <endpoint>/models` with a 2s timeout. Add this probe in `readiness.js` as the `runtimeProbe` branch for backends with `catalog: 'probe'`, and extend `readiness.test.js` to cover it.
- [ ] **Step 2: Run it.** `npm run test:e2e -- --name "fails clearly"` → FAIL.
- [ ] **Step 3: Implement the edits above.**
- [ ] **Step 4: Run the tests and build.** `npm run test:unit && npm run test:e2e && npm run lint --prefix client && npm run build --prefix client` → all PASS.
- [ ] **Step 5: Commit** `feat(client): chat, dashboard and templates use presets; clear not-ready errors`

---

### Task 16: Docs and changelog

**Files:**
- Create: `docs/AI-PROVIDERS.md`. Cover:
  - the concepts (harness, backend, preset, assignment);
  - the recommended local setup;
  - Splash requirements (macOS 26.4+, M3 or newer) and model licenses;
  - native Ollama on macOS versus `--profile ollama`;
  - the text-only harness rule and why permission-skipping flags are refused;
  - access control.
- Modify:
  - `docs/CHAT.md`: replace the LM Studio walkthrough with Splash (Mac) / Ollama (other) via Settings ▸ AI ▸ Setup.
  - `README.md`: provider/LM Studio sections.
  - `AGENTS.md`: the Quick Start comment says Ollama is native on macOS / `docker compose --profile ollama up -d` elsewhere; add `docs/AI-PROVIDERS.md` to the Documentation list.
  - `docs/MEMORIES.md`: Ollama-only embeddings.
  - `CHANGELOG.md` `## [0.18.0]`: Features (presets/harnesses/runtimes/software, Splash + Inkling, Antigravity, sign-in terminal) and Breaking (LM Studio integration removed and migrated to a custom endpoint, `/api/ai-providers` → `/api/ai`, compose Ollama is opt-in).
  - `PLAN.md`: mark the provider items this work completes, if listed.

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Check for leftover references.**
  - Run: `grep -rn "LM Studio\|lmstudio" docs README.md AGENTS.md client/src server` → only the migration code, the changelog and `AI-PROVIDERS.md`'s migration note.
  - Run: a case-insensitive grep for the external reference project's name, excluding `node_modules` → no output.
- [ ] **Step 3: Commit** `docs: AI providers guide; Splash/Ollama setup; changelog`
