# AGENTS.md

Project context for void-server, a modular plugin-based creative platform. `client/`, `server/`, `plugins/` and `scripts/` each have an `AGENTS.md` with what is specific to them; longer procedures are repo skills that load on demand.

## Quick Start

```bash
docker compose up -d                       # Neo4j and IPFS (Ollama: native on macOS, else --profile ollama)
npm install && npm install --prefix client
npm run build --prefix client
pm2 start ecosystem.config.js              # the server runs natively under PM2
pm2 restart void-server                    # apply server changes (PM2 also watches server/, plugins/ and packages/)
pm2 logs
```

All pm2 entry points (CLI, `npm start`, setup/update scripts) share PM2's default home (`~/.pm2` or `$PM2_HOME`); server code runs pm2 only through `server/services/pm2-service.js`. Why native plus Docker: [ADR 0001](docs/decisions/0001-native-server-docker-infrastructure.md).

## Where things live

| Path | What |
|------|------|
| `server/index.js` | App wiring: middleware order, every `/api/<segment>` mount, plugin loading, startup ([server/AGENTS.md](server/AGENTS.md)) |
| `server/routes/` | One router per API area, each opening with a `METHOD /path  summary` header comment ([docs/API.md](docs/API.md)) |
| `server/services/` | Business logic grouped by domain; map in [server/services/README.md](server/services/README.md) |
| `server/lib/`, `server/middleware/` | Shared helpers (errors, atomic JSON, safe paths, queues) and the owner, feature and body-size gates |
| `server/plugin-loader.js`, `server/services/plugin-manager/` | Plugin loading and the capability-scoped `ctx`; install, update and catalog |
| `client/src/` | React app: pages, the UI kit in `components/ui/`, `lib/`, `hooks/` ([client/AGENTS.md](client/AGENTS.md), [client/README.md](client/README.md)) |
| `plugins/` | Core plugins, one `void-plugin-<name>/` each ([plugins/AGENTS.md](plugins/AGENTS.md)) |
| `packages/` | npm workspace packages the server depends on: `federation-bootstrap/` is the federation protocol (identity, DHT, routes) as `@clawedcode/federation-bootstrap` ([README](packages/federation-bootstrap/README.md), [ADR 0024](docs/decisions/0024-federation-bootstrap-package.md)) |
| `data/` | All user data, git-ignored; user-installed plugins in `data/plugins/` ([docs/DATA.md](docs/DATA.md)) |
| `data_template/` | Shipped defaults copied into or read beside `data/` (prompts, moods, walkthroughs) |
| `scripts/`, `scripts/migrations/` | CLI tools behind `npm run` ([scripts/AGENTS.md](scripts/AGENTS.md)); numbered core data migrations |
| `tests/unit/`, `tests/unit/guards/` | `node:test` unit tests (plugins keep theirs in `plugins/<name>/tests/`, packages in `packages/<name>/tests/`); repo-wide rule checks |
| `tests/e2e/` | Cucumber features, steps and mocks ([docs/TESTING.md](docs/TESTING.md)) |
| `UPGRADING.md` | Releases that need manual steps; the self-updater reads it |
| `.github/workflows/` | `pr-checks.yml`, `docker.yml` (release), `e2e-api.yml` (nightly), `publish-federation-bootstrap.yml` (npm, on a `federation-bootstrap-v*` tag) |
| `.githooks/` | `pre-commit`, `commit-msg`, `pre-push`; install with `npm run hooks:install` |
| `docs/decisions/` | Architecture decision records ([README](docs/decisions/README.md)) |

## Skills

| Skill | Use it when |
|-------|-------------|
| [add-page](.claude/skills/add-page/SKILL.md) | Adding or moving a core client page |
| [add-plugin](.claude/skills/add-plugin/SKILL.md) | Adding an in-tree plugin, a plugin capability, plugin routes or widgets |
| [ship](.claude/skills/ship/SKILL.md) | Before committing and before a PR: every local check, commit and PR conventions, merging, releases |

## Documentation

- [GitHub issues](https://github.com/ClawedCode/void-server/issues) - Open work, follow-ups and roadmap themes (there is no plan file)
- [docs/ROADMAP-COMPLETED.md](docs/ROADMAP-COMPLETED.md) - Completed roadmap milestones
- [docs/PRD.md](docs/PRD.md) - What the product is, who it is for, core capabilities and what it must never do
- [docs/decisions/](docs/decisions/README.md) - Architecture decision records (ADRs): decisions already made and why
- [docs/SECURITY.md](docs/SECURITY.md) - Security practices and controls
- [docs/SECURITY-AUDIT-FEDERATION-2026-01-28.md](docs/SECURITY-AUDIT-FEDERATION-2026-01-28.md) - Federation/memory sharing audit findings
- [docs/STYLE-GUIDE.md](docs/STYLE-GUIDE.md) - Code conventions, logging format, icons
- [CONTRIBUTING.md](CONTRIBUTING.md) - Setup, hooks, checks, PR process and releases for contributors
- [docs/TESTING.md](docs/TESTING.md) - Unit tests and guards, smoke runs, E2E workflows and coverage
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) - Common symptoms, `npm run doctor`, the System Health endpoint/card, update failures and rollback
- [docs/AI-PROVIDERS.md](docs/AI-PROVIDERS.md) - AI harnesses, backends, presets, Splash/Ollama setup, access control
- [docs/AI-SAFETY.md](docs/AI-SAFETY.md) - Untrusted-input sanitizer, output policy (Settings › Policy) and agent-safety helpers
- [docs/PROMPTS.md](docs/PROMPTS.md) - Prompt template syntax, lint, and staged prompts
- [docs/CHAT.md](docs/CHAT.md) - Chat: templates, branching, folding, memory recall
- [docs/MEMORIES.md](docs/MEMORIES.md) - Memory graph: structure, hybrid search, scopes, inbox, hygiene, API
- [docs/PLUGINS.md](docs/PLUGINS.md) - Plugin development guide (`plugins/README.md` is the index)
- [docs/MCP.md](docs/MCP.md) - MCP server exposing the memory graph to coding agents (stdio and HTTP)
- [docs/API.md](docs/API.md) - API explorer (Settings › API): live route graph, OpenAPI document, route header comments
- [docs/IMAGEGEN.md](docs/IMAGEGEN.md) - Image generation: backends (SD WebUI API, ComfyUI, OpenAI Images), parameters, jobs, gallery
- [docs/MEDIA.md](docs/MEDIA.md) - Media quality gates (flash safety, frame checks, quality score, contact sheets, GLSL checks) and the code-to-video renderer
- [docs/WALKTHROUGHS.md](docs/WALKTHROUGHS.md) - Walkthrough scenarios, sessions and the page bridge
- [docs/THEME.md](docs/THEME.md) - Theme system, CSS variables, Tailwind classes
- [docs/UX.md](docs/UX.md) - Loading, empty, unavailable, stale and error states; toasts, confirm dialogs, touch targets, narrow screens
- [docs/DATA.md](docs/DATA.md) - Data directory structure and data migrations
- [docs/FEDERATION.md](docs/FEDERATION.md) - Federation network and peer connections
- [docs/REMOTE-ACCESS.md](docs/REMOTE-ACCESS.md) - Tailscale, network exposure and owner sign-in from other devices
- [docs/DISCIPLES.md](docs/DISCIPLES.md) - Disciple verification guide

## Key Rules

- **No hardcoded colors** - use CSS variables or Tailwind theme classes
- **No `window.alert`** - use `toast` from react-hot-toast
- **No try/catch** where avoidable
- **Functional components** - prefer functions over classes
- **All user data in `./data/`** - single source of truth for persistence
- **No shell strings** - `execFile`/`spawn` with argument arrays

## Git Workflow

- This codebase is worked on autonomously: commit, push, open a PR to `main` and merge it with a merge commit once PR Checks pass. No review is needed first.
- Open work lives in [GitHub issues](https://github.com/ClawedCode/void-server/issues): file follow-ups there, and close the issue a PR resolves (`Closes #N` in the PR description).
- Release notes are generated by GitHub from merged PRs, so write PR titles and descriptions for someone upgrading. A change that needs manual steps on upgrade adds an entry to [UPGRADING.md](UPGRADING.md). `CHANGELOG.md` is history up to 0.18.0; don't edit it.
- Install the hooks once with `npm run hooks:install` (`bash .githooks/install-hooks.sh`). `pre-commit`: secret scan, leak check and git identity, Prettier on staged `client/src/` files, client lint when client or plugin client files are staged. `commit-msg`: leak check of the message. `pre-push`: leak check of every pushed commit, the identity and the remote, plus `npm run test:e2e` when pushing a `v*` tag.
- CI: `pr-checks.yml` on every PR to `main` (lint job: client lint, `npm run lint:server`, hidden-content scan; build job: client build; test job: `npm run test:unit`, `npm run smoke`). `docker.yml` on `v*` tags (unit and boot smoke tests, Docker image build and smoke test, push, GitHub release; manual runs are a dry run). `e2e-api.yml` nightly and on demand (API scenarios against a lite-mode server). Nothing runs on direct pushes to `main`, so test locally. The full check list, commit and PR conventions and the release steps are in the [ship](.claude/skills/ship/SKILL.md) skill.
