# AI Providers

How void-server talks to language models: harnesses, backends, presets and assignments, the recommended local setup, and the rules that keep it safe. The UI lives at **Settings > AI**; the API at `/api/ai`.

## Concepts

| Term | Meaning |
|------|---------|
| **Harness** | What drives the model. `direct` (built-in HTTP client), or a text-only CLI: Claude Code (`claude`), Antigravity (`agy`), Codex (`codex`). Read-only, shipped with the code (`server/services/ai/harnesses.js`). |
| **Backend** | Where the model runs: Splash, Ollama, Anthropic / OpenAI / Gemini API, an OpenAI-compatible server, or a CLI subscription (Claude, Antigravity, Codex). See `server/services/ai/backends.js`. |
| **Preset** | A saved Harness + Backend + models + settings (endpoint, API key, timeout) and an optional ordered list of fallback presets. Incompatible harness/backend pairs are greyed out in the editor with the reason. |
| **Assignment** | Which preset does a job. `chat` (preset and tier light/medium/deep) and `embeddings` (Ollama preset and model). Prompt templates may pin a preset; otherwise they use the chat assignment. |

Software (Claude Code, Antigravity, Codex, Ollama) and runtimes (Splash, Ollama) are managed on the **Software** and **Runtimes** views of Settings > AI. Token usage and cooldowns are on the **Usage** view.

## Recommended local setup

Open **Settings > AI > Setup**. It inspects your machine, lists the steps as a checklist, and applies the recommendation in one click. Nothing is downloaded, installed or started until you click.

- **Apple Silicon Mac (M3 or newer, macOS 26.4+):** Splash for chat, native Ollama for embeddings.
- **Everything else:** Ollama for chat and embeddings.

## Recommended setup on macOS (Claude Code, Splash, Inkling 2 Mini)

Requirements: macOS 26.4 or later, an M3 or newer chip, and at least 32 GB of memory. With less than 32 GB (or without Splash support) Setup picks an Ollama rung instead: Gemma 4 12B on Apple Silicon with 24 GB or more, otherwise Qwen 2.5 14B (32 GB or a 16 GB GPU) or Qwen 2.5 7B Instruct. The Setup checklist shows which one applies to your machine.

1. Open **Settings > AI > Setup**. It shows the recommendation and the steps below; nothing is downloaded until you click.
2. **Splash runtime:** click Install (Runtimes tab). Splash 1.7.8 is downloaded, SHA-256 verified and installed under `data/cache/runtimes/splash/`.
3. **Download Inkling 2 Mini** (about 17 GB, Apache-2.0) on the Runtimes tab, then **Start** Splash (PM2 app `void-splash`, 127.0.0.1:8001).
4. **Claude Code CLI:** install it from the Software tab (`npm`-based install, loopback-only) or skip this step if `claude` is already installed.
5. **No Claude sign-in is needed for this setup.** Against a local backend Claude Code runs with `--bare`, a placeholder credential and a base URL pointing at Splash, so it never uses a Claude subscription or API key. (A sign-in step only appears for subscription presets.)
6. Click **Apply recommended setup**. It creates the presets `claude-splash` (Claude Code on Splash, all tiers set to Inkling 2 Mini) and `ollama-embed` (built-in client on Ollama, `nomic-embed-text`), and assigns them to chat and embeddings. If presets with those ids already exist they are overwritten.
7. **Ollama for embeddings:** Splash does not do embeddings, so install native Ollama (`brew install ollama && brew services start ollama`, or open the Ollama app) and pull `nomic-embed-text` from the Runtimes tab. Semantic memory search needs it; chat does not.
8. Optional alternative: a `splash-direct` preset (the built-in client straight to Splash, without the Claude Code CLI) can be created in the Presets tab (Harness: Built-in, Backend: Splash).

Chat now uses `claude-splash`. If any step is missing, chat returns a 409 with a one-click fix (see Failing clearly).

### Splash (macOS only)

- Requires macOS 26.4 or later and an M3 or newer chip.
- Pinned release (version and SHA-256 are in `server/services/ai/runtimes/splash.js`), downloaded on click into `data/cache/runtimes/splash/` and verified while streaming.
- Supervised by PM2 as `void-splash`, bound to 127.0.0.1, offline. "Start with void-server" is off by default.
- Models:

| Model | License | Download |
|-------|---------|----------|
| Inkling 2 Mini | Apache-2.0 | about 17 GB |
| Qwen4-35B-A3B | Apache-2.0 (its draft model card states no license) | about 36 GB |

- Uninstall removes the runtime and its downloaded models.
- If the port (default 8001) is held by another process, void-server refuses to start or stop it. A foreign PM2 entry named `void-splash` must be removed yourself with `pm2 delete void-splash`.

### Ollama

- **macOS:** run it natively for the Metal GPU, via Homebrew or the Ollama app: `brew install ollama && brew services start ollama`.
- **Other platforms:** `docker compose --profile ollama up -d` (the compose service is opt-in).
- `OLLAMA_URL` overrides the endpoint (otherwise the saved endpoint, then `http://127.0.0.1:11434`).
- Models are pulled on an explicit click. Ollama is the only embeddings backend (`OLLAMA_EMBEDDING_MODEL`, default `nomic-embed-text`).
- A built-in-client preset on Ollama generates through Ollama's native `POST /api/chat` with `stream: false` and `think: false`, so reasoning models answer directly instead of spending the token budget on hidden reasoning. Model listing and the preset Test use the OpenAI-compatible `/v1` API, and embeddings keep using `/v1/embeddings`. A CLI harness on Ollama (Claude Code over the Anthropic wire) is unchanged.

## Text-only harnesses

Harnesses generate text. They are never run as coding agents.

- Claude Code runs with tools, slash commands and MCP disabled and no session persistence (`--bare` for API-key and local backends, with `CLAUDE_CODE_MAX_RETRIES=0` against local backends). The prompt goes on stdin.
- Antigravity runs `agy --mode plan --print=<prompt>`. Plan mode may still write plan artifacts under `~/.gemini` (for example `~/.gemini/antigravity-cli/brain/<id>/implementation_plan.md`), outside void-server's control. They do not touch the isolated working directory. To clear them, delete those folders by hand.
  - agy has no per-run flag to turn off MCP, so **MCP servers configured for agy stay reachable in plan mode**. Don't configure MCP servers on the account void-server uses for chat.
  - The whole prompt is one argument (`--print=<prompt>`). On Linux a single argument is limited to 128 KiB, so a very long chat can fail to start with `E2BIG`.
- Codex runs `exec --sandbox read-only --skip-git-repo-check --ephemeral --ignore-user-config --ignore-rules --color never -` with the prompt on stdin. `--ignore-user-config` skips `$CODEX_HOME/config.toml` (so no user MCP servers, profiles or model overrides; sign-in still works) and `--ignore-rules` skips execpolicy `.rules` files.
- Each harness runs in an empty directory (`data/cache/harness-cwd/`) with an allowlisted environment, so no provider credentials from void-server's own environment leak in.
- Combined stdout and stderr are capped at 50 MiB. Past that the process group is killed and the call fails with kind `output-limit`, instead of buffering without limit.
- Void-server never reads, copies or forwards a CLI's subscription credentials. You sign in with the CLI itself.

### Why permission-skipping flags are refused

A text generator has no reason to bypass approvals, and a mistaken or hostile preset must not be able to turn a chat backend into an unattended agent. Presets have no user-editable argv. A safety guard (`server/services/ai/safety.js`) also refuses any argument matching `--dangerously...`, `--allow-dangerously...`, `--yolo` or `bypass-approvals`, both when a preset is saved and again just before spawn. No setting overrides it.

## Sign-in terminal

Subscription CLIs need a one-time sign-in. The Software tab opens an in-app terminal that runs exactly `claude auth login`, `agy login` or `codex login` (never a shell).

- Loopback-only, and only from the Software tab.
- First checks that the installed CLI supports that subcommand.
- Ends when the login exits, after 10 minutes idle, or at a hard 15-minute cap. Terminal I/O is never logged.
- Uses `node-pty`, an optional dependency. A `postinstall` script fixes the prebuilt helper's execute bit. If `node-pty` is unavailable the rest of the server still works and only this feature is disabled.

## Failing clearly

If the chat preset is not ready, chat returns HTTP 409 with `code` (`PRESET_NOT_READY` or `NO_PRESET_ASSIGNED`), `error` and `fix`. The UI turns these into one-click fixes (start Splash, install, sign in, open settings). A not-ready preset never falls back to another preset, and there is no silent fallback: only fallbacks you list on the preset are tried, only after a retryable failure, and every hop is reported (see [Retries, cooldowns and fallbacks](#retries-cooldowns-and-fallbacks)). A saved chat that names a preset that no longer exists falls back to the chat assignment, with a warning in the log.

A failed generation also carries `kind` (see [Error kinds](#error-kinds)), plus `retryable` and, when the provider said how long to wait, `waitMs`. Chat and `/api/prompts/execute` include them in the error body, and Test in Settings > AI shows the kind in its message.

Plugins with the `ai` capability (`ctx.services.ai.generate`) also generate with the chat assignment, choosing their own tier per call. A missing or not-ready chat preset is a 503 `AI provider unavailable: <reason>` for the plugin. A failed call is the same 503; the thrown error carries `kind`, and the HTTP error body includes it.

## Reliability

Every generation (chat, prompt templates, plugin AI, preset tests) goes through one function, `call()` in `server/services/ai/call-chain.js`. `ai-provider.js` routes every provider's `generate()` through it, so each of the steps below happens exactly once per call.

### Reasoning blocks

`<think>…</think>` and `<thinking>…</thinking>` blocks are removed from replies (`server/services/ai/think-strip.js`). Only whole blocks are removed; text outside them is never changed. An opening tag that never closes counts as reasoning only when it starts the reply (the model ran out of tokens while thinking); anywhere else it is ordinary text. A reply that is nothing but reasoning fails with kind `truncated`.

### Error kinds

`classifyFailure()` in `server/services/ai/errors.js` maps a provider result, a thrown error or a CLI's stderr to `{ kind, retryable, waitMs?, message }`. The first matching rule wins:

| Kind | Detected from | Retried | Falls back |
|------|---------------|---------|------------|
| `output-limit` | harness output passed 50 MiB | no | no |
| `truncated` | stop reason `max_tokens`, `length` or `MAX_TOKENS`; `context_length_exceeded` or "maximum context length"; a reply that is only reasoning | no | no |
| `refusal` | stop reason `refusal`, `content_filter`, Gemini `SAFETY`/`PROHIBITED_CONTENT`/...; "blocked by safety" text | no | no |
| `billing` | HTTP 402; `insufficient_quota`; "credit balance is too low", "insufficient credits" | no | no |
| `usage-limit` | "usage limit", per-day/daily/weekly quotas, "limit reached" (subscription CLIs) | yes | yes |
| `oom` | "out of memory", "requires more system memory", `ENOMEM` | no | yes |
| `rate-limit` | HTTP 429; `rate_limit_error`, `rate_limit_exceeded`, `RESOURCE_EXHAUSTED`; "rate limit", "too many requests" | yes | yes |
| `overloaded` | HTTP 502, 503, 504, 529; `overloaded_error`, `UNAVAILABLE`; "overloaded" | yes | yes |
| `auth` | HTTP 401, 403; `authentication_error`, `invalid_api_key`, `API_KEY_INVALID`; "invalid API key", "not logged in", "run ... login" | no | no |
| `timeout` | HTTP 408; aborted requests; a harness that timed out; "timed out" | yes | yes |
| `network` | `ECONNREFUSED`, `ENOTFOUND`, `ECONNRESET` and similar; "fetch failed", "socket hang up" | yes | yes |
| `unknown` | anything else | no | no |

For `rate-limit`, `usage-limit` and `overloaded`, `waitMs` comes from (in order) `retry-after-ms`, `Retry-After` (seconds or an HTTP date), OpenAI's `x-ratelimit-reset-*` for an exhausted limit, Gemini's `retryDelay`, "try again in 6.5s" / "retry in 2 days 3 hours" text, or a `limit reached|<epoch>` reset time.

### Retries, cooldowns and fallbacks

- **Retries.** A retryable failure is retried on the same preset up to 3 attempts in all. Attempt *n* waits `1 s × 2^(n-1)` (at most 10 s) with jitter (between half and all of it), and never less than the provider's `waitMs`. No retry starts if it would take the whole call past 60 seconds. A usage limit without a stated reset is not retried on the same preset.
- **Cooldowns.** When a preset gives up on a rate or usage limit it cools down for `waitMs`, or 60 seconds (rate limit) / 15 minutes (usage limit) when the provider gave no wait, capped at a day. Calls skip a cooling preset without contacting it; with nothing else to try they fail at once with the remaining `waitMs`. Cooldowns are kept in memory (a restart clears them). Settings > AI > Usage and the Presets list show "cooling down until …"; the Usage view can clear one.
- **Fallbacks.** A preset may list up to 5 fallback presets (`fallbacks`, edited on the preset form's Settings step). After the preset still fails with a kind marked "falls back" above, the fallbacks are tried in order; fallbacks of fallbacks follow, breadth-first, each preset once, at most 6 presets per call. A fallback that is missing, disabled, not ready or cooling down is skipped with a log line. Auth, billing, refusal and truncation errors stop at once. Preset tests never fall back.
- **Never silent.** Each hop is logged (`↪️ AI fallback: ...`), the ledger line records `fallbackFrom`, and the result carries `servedBy` (the preset that answered) and `fallbackFrom`. Chat stores both in the reply's metadata.
- **Saving a preset** with `fallbacks` checks the list: preset ids, no duplicates, no self-reference (`FALLBACK_SELF`), every id exists (`FALLBACK_UNKNOWN`), no loop through other presets' fallbacks (`FALLBACK_CYCLE`), and each fallback's models are in the list its provider offers (the same list as "Fetch models"; `FALLBACK_MODEL_UNAVAILABLE`). If a list can't be fetched the preset is saved and the response has a `warnings` array. Deleting a preset removes it from every fallback list.

## Usage ledger

Every call appends one line to `data/ai/usage.jsonl` (format in [DATA.md](DATA.md#ai-usage-ledger-dataaiusagejsonl)): time, preset that answered, backend, harness, model, feature, plugin, input and output tokens, cost when the backend reports one (`usage.cost`), duration, ok or error kind, attempts and `fallbackFrom`. Prompt, reply and error text are never recorded. Token counts are what the backend reported (Anthropic, OpenAI-compatible, Gemini and Ollama report them; CLI harnesses do not).

Features: `chat`, `chat-fold` (summaries of long chats), `prompt` (template runs), `audio`, `plugin` (with the plugin name), `test` (preset Test) and `other`.

`GET /api/ai/usage?from=&to=&groupBy=` returns `{ from, to, groupBy, rows, totals, cooldowns }`. `from` and `to` are `YYYY-MM-DD` (UTC days; `to` includes the whole day) or ISO timestamps, defaulting to the last 30 days. `groupBy` is `preset` (default), `backend`, `feature`, `plugin` or `day`. Each row has `key`, `calls`, `ok`, `errors`, `errorKinds`, `inputTokens`, `outputTokens`, `costUsd`, `durationMs` (sum) and `fallbacks`.

## Access control

- Mutating `/api/ai/*` routes require a local request or the admin token (`requireLocalOrAdmin`).
- Software installs and updates, runtime actions, Ollama model pulls and `/api/ai/recommendation/apply` are loopback-only, with no token bypass (`requireLoopback`).
- A request is local only if all of these hold (`server/middleware/access.js`):
  - the peer address is loopback;
  - every `X-Forwarded-For` hop is loopback (the Vite dev proxy forwards LAN clients, so they are not treated as local);
  - the `Host` header names `localhost`, `127.0.0.1` or `[::1]` (this defeats DNS rebinding);
  - an `Origin` header, if present, names one of those hosts (a page on another website runs in your browser and connects from 127.0.0.1; CORS does not stop simple POSTs or WebSockets). `Origin: null` is refused.
  The same rules apply to the sign-in terminal's socket. curl and other clients that send no `Origin` still count as local.
- Residual risks: another web app you run on a localhost port is same-host and still passes. A reverse proxy in front of void-server (one that rewrites `Host`) makes requests non-local; use the admin token there.
- In the Docker image, software, runtime control and the terminal are unavailable (`{ available: false, reason: 'Not available in the Docker image' }`), and only `direct` presets can be created. `GET /runtimes` still reports Ollama status.
- Docker and preset edits: inside the container every browser request arrives from the Docker bridge, never from loopback. So in Docker, `requireLocalOrAdmin` (preset and assignment edits, preset Test, model listing) also accepts a peer in a private range (10/8, 172.16/12, 192.168/16), provided the `Host` and `Origin` checks pass. Loopback-only actions and plugin management are never relaxed. **Residual risk:** a client on your LAN that forges a `Host: localhost` header (with curl, for example) can edit presets and run Test on a Docker install. Set `ADMIN_TOKEN` and don't publish the port beyond machines you trust.

## API reference (`/api/ai`)

| Route | Purpose |
|-------|---------|
| `GET /catalog` | Harnesses, backends, packages, compatibility matrix |
| `GET /presets`, `PUT/POST /presets/:id`, `DELETE /presets/:id` | List (with readiness), save (validates `fallbacks`; may answer with `warnings`), delete presets |
| `POST /presets/:id/test` | Test generation on an explicit click (no fallback; a failure carries `kind`) |
| `GET /presets/:id/models` | List a preset's models as `[{ model, label? }]` (local or admin token) |
| `GET /assignments`, `PUT /assignments` | Chat and embeddings assignments |
| `GET /system` | Machine capabilities and recommended steps |
| `POST /recommendation/apply` | Apply the recommendation (loopback-only) |
| `GET /software`, `POST /software/:id/:action` | Inventory; install or update (loopback-only, SSE) |
| `GET /runtimes` | Splash and Ollama status (in Docker: unavailable, plus Ollama status) |
| `POST /runtimes/splash/:action` | install, start, stop, uninstall (loopback-only) |
| `POST /runtimes/ollama/pull` | Pull an Ollama model (loopback-only, SSE) |
| `GET /usage` | Usage totals from the ledger (`from`, `to`, `groupBy`) plus current cooldowns |
| `GET /cooldowns`, `DELETE /cooldowns/:id` | List cooldowns; clear one (local or admin token) |

`/api/memories/embedding/provider` accepts only `ollama`.

## Migration from earlier versions

`/api/ai-providers` is replaced by `/api/ai`. Existing `data/ai-providers.json` files are migrated on first load (a v1 backup is kept as `ai-providers.v1.backup.json`).
- The LM Studio integration, `/api/ollama/lm-studio/*` and `/api/memories/lmstudio/models` are removed; an existing LM Studio setting becomes an "LM Studio (custom endpoint)" OpenAI-compatible preset with the same enabled state.
- `claude` and `codex-cli` become Claude Code and Codex subscription presets and keep their enabled state. `gemini-cli` becomes a disabled Antigravity preset (a different CLI, so sign in first).
- A non-default Ollama endpoint (a remote Ollama) moves to the Ollama runtime setting, without `/v1`.
- Any migrated preset that can't be used as saved (for example enabled with no API key) starts disabled.
- If `data/ai-providers.json` is not valid JSON, void-server leaves it untouched, logs one line at boot and keeps running without AI features. `/api/ai` routes answer 500 with `code: 'CONFIG_CORRUPT'` and "ai-providers.json is not valid JSON; fix or remove it".

## Related

- [CHAT.md](CHAT.md) - chat and memory walkthrough
- [MEMORIES.md](MEMORIES.md) - embeddings
- [SECURITY.md](SECURITY.md) - security practices
- [TESTING.md](TESTING.md) - unit and E2E tests
