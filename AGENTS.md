# AGENTS.md

Project context for void-server, a modular plugin-based creative platform.

## Quick Start

```bash
# Infrastructure (Neo4j, IPFS in Docker)
# Ollama: native on macOS (brew services start ollama); elsewhere: docker compose --profile ollama up -d
docker compose up -d

# Application (native Node.js with PM2)
npm install && npm install --prefix client
npm run build --prefix client
pm2 start ecosystem.config.js
pm2 logs                          # View logs
```

### Why Native + Docker?

- **void-server runs native**: Enables direct browser launching for authentication (Docker can't open desktop windows)
- **Neo4j/IPFS run in Docker**: Simplifies database and storage setup
- **Ollama is native on macOS** (Metal GPU); on other platforms it is opt-in via `docker compose --profile ollama up -d`

### Commands

```bash
pm2 restart void-server           # Restart server (applies code changes)
pm2 logs                          # View all logs
docker compose down               # Stop infrastructure
```

`pm2 ...`, `npm start`/`npm run logs` and the setup/update/run scripts all use PM2's default home (`~/.pm2`, or `$PM2_HOME` if set), so they manage the same daemon. Server code runs pm2 only through `server/services/pm2-service.js` (argument arrays, no shell).

## Architecture

```
void-server/
├── client/           # React frontend (Vite + Tailwind)
├── server/           # Express backend
├── plugins/          # Core plugins (tracked directories)
├── data/             # User data directory (v0.8.0+)
│   └── plugins/      # User-installed plugins
└── docs/             # Documentation
```

## Documentation

- [PLAN.md](PLAN.md) - Active roadmap and in-flight work
- [docs/ROADMAP-COMPLETED.md](docs/ROADMAP-COMPLETED.md) - Completed roadmap milestones
- [docs/SECURITY.md](docs/SECURITY.md) - Security practices and controls
- [docs/SECURITY-AUDIT-FEDERATION-2026-01-28.md](docs/SECURITY-AUDIT-FEDERATION-2026-01-28.md) - Federation/memory sharing audit findings
- [docs/STYLE-GUIDE.md](docs/STYLE-GUIDE.md) - Code conventions, logging format, icons
- [docs/TESTING.md](docs/TESTING.md) - E2E workflows and coverage reporting
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) - `npm run doctor`, the System Health endpoint/card, update failures and rollback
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
- [docs/DATA.md](docs/DATA.md) - Data directory structure
- [docs/FEDERATION.md](docs/FEDERATION.md) - Federation network and peer connections
- [docs/DISCIPLES.md](docs/DISCIPLES.md) - Disciple verification guide

## Key Rules

- **No hardcoded colors** - use CSS variables or Tailwind theme classes
- **No `window.alert`** - use `toast` from react-hot-toast
- **No try/catch** where avoidable
- **Functional components** - prefer functions over classes
- **All user data in `./data/`** - single source of truth for persistence

## Git Workflow

### Development
- App runs natively with PM2 - use `pm2 restart void-server` to apply server changes
- PM2 watches server/ and plugins/ directories for auto-reload
- Don't push automatically - only commit, let user review
- Log each change as a fragment in `.changelog/` (see [.changelog/README.md](.changelog/README.md)), not by editing CHANGELOG.md; fragments are folded in at release time

### Pre-commit Hook
Runs automatically on commit:
1. Secret scanning
2. ESLint on client files

Install: `bash .githooks/install-hooks.sh`

### Commits
```bash
git add -A && git commit -m "Description"
# Don't push - let user review
```

### Releases (User-initiated)
```bash
# User tags after local testing
node scripts/changelog.js --release 0.x.x   # fold .changelog/ fragments into CHANGELOG.md
git commit -am "Release v0.x.x" && git tag v0.x.x && git push origin main --tags
```

### CI/CD
| Trigger | Action |
|---------|--------|
| PR to main | Lint + build check |
| Version tag (v*) | Unit + boot smoke tests → Docker build and image smoke test → push → GitHub release |
| Manual dispatch of `docker.yml` | Same build and image smoke test, no push (`dry_run`, default on) |

No CI on direct main pushes - testing done locally.
