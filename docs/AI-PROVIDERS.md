# AI Providers

How void-server talks to language models: harnesses, backends, presets and assignments, the recommended local setup, and the rules that keep it safe. The UI lives at **Settings > AI**; the API at `/api/ai`.

## Concepts

| Term | Meaning |
|------|---------|
| **Harness** | What drives the model. `direct` (built-in HTTP client), or a text-only CLI: Claude Code (`claude`), Antigravity (`agy`), Codex (`codex`). Read-only, shipped with the code (`server/services/ai/harnesses.js`). |
| **Backend** | Where the model runs: Splash, Ollama, Anthropic / OpenAI / Gemini API, an OpenAI-compatible server, or a CLI subscription (Claude, Antigravity, Codex). See `server/services/ai/backends.js`. |
| **Preset** | A saved Harness + Backend + models + settings (endpoint, API key, timeout). Incompatible harness/backend pairs are greyed out in the editor with the reason. |
| **Assignment** | Which preset does a job. `chat` (preset and tier light/medium/deep) and `embeddings` (Ollama preset and model). Prompt templates may pin a preset; otherwise they use the chat assignment. |

Software (Claude Code, Antigravity, Codex, Ollama) and runtimes (Splash, Ollama) are managed on the **Software** and **Runtimes** views of Settings > AI.

## Recommended local setup

Open **Settings > AI > Setup**. It inspects your machine, lists the steps as a checklist, and applies the recommendation in one click. Nothing is downloaded, installed or started until you click.

- **Apple Silicon Mac (M3 or newer, macOS 26.4+):** Splash for chat, native Ollama for embeddings.
- **Everything else:** Ollama for chat and embeddings.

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

## Text-only harnesses

Harnesses generate text. They are never run as coding agents.

- Claude Code runs with tools, slash commands and MCP disabled and no session persistence (`--bare` for API-key and local backends, with `CLAUDE_CODE_MAX_RETRIES=0` against local backends). The prompt goes on stdin.
- Antigravity runs `agy --mode plan --print=<prompt>`. Plan mode may still write plan artifacts under `~/.gemini` (for example `~/.gemini/antigravity-cli/brain/<id>/implementation_plan.md`), outside void-server's control. They do not touch the isolated working directory. To clear them, delete those folders by hand.
- Codex runs `exec --sandbox read-only --skip-git-repo-check --ephemeral --color never -` with the prompt on stdin.
- Each harness runs in an empty directory (`data/cache/harness-cwd/`) with an allowlisted environment, so no provider credentials from void-server's own environment leak in.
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

If the chat preset is not ready, chat returns HTTP 409 with `code` (`PRESET_NOT_READY` or `NO_PRESET_ASSIGNED`), `error` and `fix`. The UI turns these into one-click fixes (start Splash, install, sign in, open settings). There is no silent fallback to another preset. A saved chat that names a preset that no longer exists falls back to the chat assignment, with a warning in the log.

## Access control

- Mutating `/api/ai/*` routes require a local request or the admin token (`requireLocalOrAdmin`).
- Software installs and updates, runtime actions, Ollama model pulls and `/api/ai/recommendation/apply` are loopback-only, with no token bypass (`requireLoopback`).
- A request that arrives through a proxy with a non-loopback `X-Forwarded-For` counts as non-local. The Vite dev proxy forwards it, so LAN clients of the dev server are not treated as local. See `server/middleware/access.js`.
- In the Docker image, software, runtimes and the terminal are unavailable (`{ available: false, reason: 'Not available in the Docker image' }`), and only `direct` presets can be created.

## API reference (`/api/ai`)

| Route | Purpose |
|-------|---------|
| `GET /catalog` | Harnesses, backends, packages, compatibility matrix |
| `GET /presets`, `PUT/POST /presets/:id`, `DELETE /presets/:id` | List (with readiness), save, delete presets |
| `POST /presets/:id/test` | Test generation on an explicit click |
| `GET /presets/:id/models` | List a preset's models |
| `GET /assignments`, `PUT /assignments` | Chat and embeddings assignments |
| `GET /system` | Machine capabilities and recommended steps |
| `POST /recommendation/apply` | Apply the recommendation (loopback-only) |
| `GET /software`, `POST /software/:id/:action` | Inventory; install or update (loopback-only, SSE) |
| `GET /runtimes` | Splash and Ollama status |
| `POST /runtimes/splash/:action` | install, start, stop, uninstall (loopback-only) |
| `POST /runtimes/ollama/pull` | Pull an Ollama model (loopback-only, SSE) |

`/api/memories/embedding/provider` accepts only `ollama`.

## Migration from earlier versions

`/api/ai-providers` is replaced by `/api/ai`. Existing `data/ai-providers.json` files are migrated on first load (a v1 backup is kept as `ai-providers.v1.backup.json`). The LM Studio integration, `/api/ollama/lm-studio/*` and `/api/memories/lmstudio/models` are removed; an existing LM Studio setting becomes a disabled "LM Studio (custom endpoint)" OpenAI-compatible preset you can enable if you still run such a server. Subscription providers (`gemini-cli`, `claude`, `codex-cli`) become disabled Antigravity, Claude Code and Codex presets until you sign in.

## Related

- [CHAT.md](CHAT.md) - chat and memory walkthrough
- [MEMORIES.md](MEMORIES.md) - embeddings
- [SECURITY.md](SECURITY.md) - security practices
- [TESTING.md](TESTING.md) - unit and E2E tests
