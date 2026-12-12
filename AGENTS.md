# AGENTS.md

Project context for void-server, a modular plugin-based creative platform. `client/`, `server/`, `plugins/` and `scripts/` each have an `AGENTS.md` with what is specific to them; longer procedures are repo skills that load on demand.

## Quick Start

```bash
docker compose up -d                       # Neo4j and IPFS (Ollama: native on macOS, else --profile ollama)
npm install && npm install --prefix client
npm run build --prefix client
pm2 start ecosystem.config.js              # the server runs natively under PM2
pm2 restart void-server                    # apply server changes (PM2 also watches server/ and plugins/)
pm2 logs
```

All pm2 entry points (CLI, `npm start`, setup/update scripts) share PM2's default home (`~/.pm2` or `$PM2_HOME`); server code runs pm2 only through `server/services/pm2-service.js`. Why native plus Docker: [ADR 0001](docs/decisions/0001-native-server-docker-infrastructure.md).

## Layout

| Path | What | Notes |
|------|------|-------|
| `client/` | React frontend (Vite + Tailwind) | [client/AGENTS.md](client/AGENTS.md) |
| `server/` | Express backend | [server/AGENTS.md](server/AGENTS.md) |
| `plugins/` | Core plugins (tracked directories) | [plugins/AGENTS.md](plugins/AGENTS.md) |
| `scripts/` | Tests, smoke runs, doctor, updater, changelog, leak check | [scripts/AGENTS.md](scripts/AGENTS.md) |
| `data/` | All user data, including user-installed plugins in `data/plugins/` | [docs/DATA.md](docs/DATA.md) |
| `docs/` | Documentation | Index below |

## Skills

| Skill | Use it when |
|-------|-------------|
| [add-page](.claude/skills/add-page/SKILL.md) | Adding or moving a core client page |
| [add-plugin](.claude/skills/add-plugin/SKILL.md) | Adding an in-tree plugin, a plugin capability, plugin routes or widgets |
| [ship](.claude/skills/ship/SKILL.md) | Before committing and before a PR: every local check, changelog fragment, commit and PR conventions, releases |

## Documentation

- [PLAN.md](PLAN.md) - Active roadmap and in-flight work
- [docs/ROADMAP-COMPLETED.md](docs/ROADMAP-COMPLETED.md) - Completed roadmap milestones
- [docs/PRD.md](docs/PRD.md) - What the product is, who it is for, core capabilities and what it must never do
- [docs/decisions/](docs/decisions/README.md) - Architecture decision records (ADRs): decisions already made and why
- [docs/SECURITY.md](docs/SECURITY.md) - Security practices and controls
- [docs/SECURITY-AUDIT-FEDERATION-2026-01-28.md](docs/SECURITY-AUDIT-FEDERATION-2026-01-28.md) - Federation/memory sharing audit findings
- [docs/STYLE-GUIDE.md](docs/STYLE-GUIDE.md) - Code conventions, logging format, icons
- [docs/TESTING.md](docs/TESTING.md) - E2E workflows and coverage reporting
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) - Common symptoms, `npm run doctor`, the System Health endpoint/card, update failures and rollback
- [docs/AI-PROVIDERS.md](docs/AI-PROVIDERS.md) - AI harnesses, backends, presets, Splash/Ollama setup, access control
- [docs/AI-SAFETY.md](docs/AI-SAFETY.md) - Untrusted-input sanitizer, output policy (Settings › Policy) and agent-safety helpers
- [docs/PROMPTS.md](docs/PROMPTS.md) - Prompt template syntax, lint, and staged prompts
- [docs/PLUGINS.md](docs/PLUGINS.md) - Plugin development guide (`plugins/README.md` is the index)
- [docs/MCP.md](docs/MCP.md) - MCP server exposing the memory graph to coding agents (stdio and HTTP)
- [docs/API.md](docs/API.md) - API explorer (Settings › API): live route graph, OpenAPI document, route header comments
- [docs/IMAGEGEN.md](docs/IMAGEGEN.md) - Image generation: backends (SD WebUI API, ComfyUI, OpenAI Images), parameters, jobs, gallery
- [docs/MEDIA.md](docs/MEDIA.md) - Media quality gates (flash safety, frame checks, quality score, contact sheets, GLSL checks) and the code-to-video renderer
- [docs/WALKTHROUGHS.md](docs/WALKTHROUGHS.md) - Walkthrough scenarios, sessions and the page bridge
- [docs/THEME.md](docs/THEME.md) - Theme system, CSS variables, Tailwind classes
- [docs/UX.md](docs/UX.md) - Loading, empty, unavailable, stale and error states; toasts, confirm dialogs, touch targets, narrow screens
- [docs/DATA.md](docs/DATA.md) - Data directory structure
- [docs/FEDERATION.md](docs/FEDERATION.md) - Federation network and peer connections
- [docs/DISCIPLES.md](docs/DISCIPLES.md) - Disciple verification guide

## Key Rules

- **No hardcoded colors** - use CSS variables or Tailwind theme classes
- **No `window.alert`** - use `toast` from react-hot-toast
- **No try/catch** where avoidable
- **Functional components** - prefer functions over classes
- **All user data in `./data/`** - single source of truth for persistence
- **No shell strings** - `execFile`/`spawn` with argument arrays

## Git Workflow

- Don't push automatically: commit, then let the user review.
- Log each change as a fragment in `.changelog/` ([.changelog/README.md](.changelog/README.md)), never by editing `CHANGELOG.md`.
- Install the hooks once with `bash .githooks/install-hooks.sh`: secret scan, leak check, client format and lint on commit; leak check on commit messages and pushes.
- CI runs on PRs to `main` (lint, build, unit tests, boot smoke) and on version tags (release); there is none on direct pushes to `main`, so test locally. The full check list, commit and PR conventions and the release steps are in the [ship](.claude/skills/ship/SKILL.md) skill.
