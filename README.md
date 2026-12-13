# Void Server

A modular, plugin-based creative platform for building and running your own sovereign tools. Extend it with plugins, customize it to your workflow, and engage with the void.

![Void Server Dashboard](screenshot.png)

## Quick Start

### 1. Install Prerequisites

| Tool | Purpose | Install |
|------|---------|---------|
| [Node.js 22+](https://nodejs.org/) | Run void-server | Required |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | Run Neo4j + IPFS | Required |
| [Ollama](https://ollama.com/) (native on macOS) | Local AI and embeddings | Optional* |
| [Tailscale](https://tailscale.com/download) | Access from phone/anywhere | Optional |

*Local AI is optional. On a Mac with an M3 or newer chip, macOS 26.4+ and 32 GB or more memory, Settings > AI > Setup recommends Splash for chat plus native Ollama for embeddings. Elsewhere it recommends Ollama (`docker compose --profile ollama up -d`). See [docs/AI-PROVIDERS.md](docs/AI-PROVIDERS.md).

### 2. Run

```bash
git clone https://github.com/ClawedCode/void-server.git
cd void-server
./setup.sh    # Installs deps, starts Docker infra, starts void-server with PM2
```

On Windows, run `.\setup.ps1` in PowerShell instead.

The setup script:
- Installs Node.js dependencies
- Starts infrastructure (Neo4j, IPFS) via Docker; Ollama stays optional (see above)
- Starts void-server natively with PM2

### 2b. Lite Mode (60 Seconds, No Docker Required)

Want to join the Egregore constellation on Void MUD and sign Convergence Witness rituals without Docker, Neo4j, or Ollama?

```bash
git clone https://github.com/ClawedCode/void-server.git
cd void-server
npm install
npm run start:lite
```

Lite Mode listens on http://localhost:4401 (it runs without PM2; set `PORT` to change it) and connects to the `void-mud.onrender.com` federation relay and exposes the local wallet & Convergence Ritual Signer (`POST /wallet/api/wallet/sign-ritual` or `npm run sign:ritual -- --wallet <PUBKEY> --receipt "<CW1:...|serverProof>"`).

### 3. Access

- **Local:** http://localhost:4420
- **Remote:** `http://<tailscale-ip>:4420` (if Tailscale installed)

**Manage services:**
```bash
npm run status        # Check PM2 process status
npm run logs          # View server logs
npm run restart       # Restart void-server
npm run infra         # Start Docker infrastructure
npm run infra:down    # Stop Docker infrastructure
```

### 4. First Chat and First Memory

The Dashboard's **Getting Started** card lists what is left and ticks each step off as you go:

1. **Connect the memory graph** - Neo4j, which the setup script already started.
2. **Set up a chat model** - **Settings > AI > Setup** looks at your machine, recommends a local model and applies it step by step. Nothing is downloaded or installed until you click. A cloud API key or a CLI you already use works too ([docs/AI-PROVIDERS.md](docs/AI-PROVIDERS.md)).
3. **Add an embedding model** (optional) - Ollama with `nomic-embed-text`, for memory search by meaning.
4. **Have a first chat** - **Chat**, then **New Chat** ([docs/CHAT.md](docs/CHAT.md)).
5. **Save a first memory** - write one on the **Memories** page, or approve what the model proposes in its **Inbox** tab ([docs/MEMORIES.md](docs/MEMORIES.md)).

If a step stays open, `npm run doctor` and the Dashboard's System Health card say what is wrong ([docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)).

---

## Deploy Your Own Node

Deploy a lightweight federation bootstrap node to help the void-server network:

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/ClawedCode/void-server)

Bootstrap nodes are lightweight (~50MB) and run on Render's free tier. They help peers discover each other via DHT routing without storing any data.

See [docs/FEDERATION.md](docs/FEDERATION.md) for full federation documentation.

---

## Configuration

### Environment Variables

Customize your deployment with environment variables (`.env` file supported):

Create a `.env` file to customize settings:

```bash
# Example .env file
NEO4J_PASSWORD=mysecurepassword
OLLAMA_URL=http://127.0.0.1:11434
```

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `4420` | Server port under PM2 (`npm start`, the setup and run scripts). The Docker image and `npm run start:lite` use `4401` |
| `NEO4J_URI` | `bolt://localhost:7687` | Neo4j connection URI |
| `NEO4J_USER` | `neo4j` | Neo4j username |
| `NEO4J_PASSWORD` | `voidserver` | Neo4j database password |
| `IPFS_API_URL` | `http://localhost:5001` | IPFS API endpoint |
| `IPFS_GATEWAY_URL` | `http://localhost:8080` | IPFS gateway URL |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama base URL (no `/v1`; a trailing `/v1` is accepted and stripped) |
| `EMBEDDING_PROVIDER` | - | No longer read; Ollama is the only embeddings backend |

### Persistent Data

All user data is stored in `./data/` for simple backup and migration:

| Directory | Purpose |
|-----------|---------|
| `data/chats/` | Chat history and turn logs |
| `data/browsers/` | Browser profiles for plugins |
| `data/prompts/` | Templates and variables |
| `data/wallets/` | Wallet plugin data |
| `data/models/` | Ollama models (if using Docker Ollama) |

See [docs/DATA.md](docs/DATA.md) for the complete directory structure.

### Remote Access

Access your Void Server from your phone or anywhere using [Tailscale](https://tailscale.com/):

1. Install Tailscale on your server and phone
2. Sign in with the same account
3. Access via Tailscale IP: `http://100.x.y.z:4420`

See [docs/REMOTE-ACCESS.md](docs/REMOTE-ACCESS.md) for detailed setup instructions.

## Features

- **Memory System** - Neo4j-powered knowledge graph with semantic search and embeddings
- **Federation Network** - Share memories across void-server instances with trust-based access
- **Audio Moods** - LLM-generated Tone.js compositions with training workflow and library management
- **Plugin System** - Install, enable/disable, and configure plugins from the Plugins page
- **Conversation Loom** - Branch chat conversations into explorable tree structures
- **Real-time Logs** - WebSocket-powered server log viewer in the browser
- **IPFS Integration** - Decentralized content pinning with optional Pinata publishing
- **Security Hardening** - Signed DHT announcements, trust gating, rate limiting

## Keyboard shortcuts

Press `?` anywhere for the full list of shortcuts on the current page.

| Keys | Action |
|------|--------|
| `?` | Show keyboard shortcuts |
| `Cmd/Ctrl+K` | Command palette (go to any page or plugin action) |
| `g` then a letter | Go to a page: `g h` dashboard, `g c` chat, `g m` memories, `g l` logs, `g p` plugins, `g s` settings (more in the `?` list; only for features that are on) |
| `/` | Focus the page's search box (Memories) |
| `Esc` | Close the open dialog or panel |

Shortcuts are off while you type in a text field.

## Documentation

| Guide | Description |
|-------|-------------|
| [Contributing](CONTRIBUTING.md) | How to contribute, PR process |
| [Style Guide](docs/STYLE-GUIDE.md) | Code conventions, logging format, icons |
| [Plugin Development](docs/PLUGINS.md) | Plugin structure, manifest, data storage |
| [Theme System](docs/THEME.md) | CSS variables, Tailwind classes, styling |
| [Data Directory](docs/DATA.md) | User data storage, plugin data conventions |
| [Chat System](docs/CHAT.md) | AI chat configuration and usage |
| [Memories](docs/MEMORIES.md) | Neo4j memory system and knowledge graph |
| [MCP Server](docs/MCP.md) | Memory tools for Claude Code and other MCP clients |
| [Federation](docs/FEDERATION.md) | Peer discovery, memory sharing, trust levels |
| [Security](docs/SECURITY.md) | Encryption, secret scanning, federation security |
| [Testing](docs/TESTING.md) | Unit tests, smoke runs, E2E tests and coverage |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | `npm run doctor`, the System Health card and update failures |
| [Remote Access](docs/REMOTE-ACCESS.md) | Tailscale setup for mobile/remote access |

## Commands

### Service Management

```bash
npm start            # Start services with PM2
npm run stop         # Stop services
npm run restart      # Restart services
npm run logs         # View logs (Ctrl+C to exit)
npm run status       # Check status
npm run doctor       # Read-only install diagnostics (add -- --json for JSON)
```

When something is off, `npm run doctor` checks Node, dependencies, the client build, `data/`, Docker, Neo4j, IPFS, Ollama, the port, PM2 and plugin manifests; paste its output into an issue. The Dashboard's System Health card shows the running server's view. See [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

PM2 watches for file changes in `server/` and `plugins/` directories, automatically restarting the server when you edit code. The client uses Vite's built-in HMR for instant updates.

### Updating

Click the version badge in the sidebar (or **Update** on the update notice), or run the update script:

```bash
./update.sh          # macOS / Linux
.\update.ps1         # Windows
npm run update       # same updater, without the archive-install fallback
```

The update is careful rather than forceful. It refuses, changing nothing, when:

- the working tree has local changes (tracked or untracked outside ignored paths); nothing is ever stashed
- HEAD is detached or on a branch other than `main` (set `VOID_UPDATE_BRANCH` or pass `--branch` to follow another)
- the remote cannot be reached
- the new version is a major version, or its changelog, changelog fragments or release tag mark it as breaking: these need a manual update after reading the release notes
- the branch has local commits, so it cannot be fast-forwarded (it never rebases or creates merge commits)

Otherwise it fast-forwards, runs `npm ci` only where a lockfile changed, applies data migrations, builds the client, restarts void-server with PM2 and waits for it to report healthy. Docker containers keep running; they are updated with `docker compose up -d` only when `docker-compose.yml` changed. The in-app button shows each step; the log is in `data/update/update.log`. If the server is not healthy afterwards it restarts it once more, then reports the previous commit and the exact rollback command (see [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md#update-failures)). Docker installs update through Watchtower as before.

## Plugin Development

Plugins are installed, enabled, disabled and removed from the **Plugins** page. The core plugins live in `plugins/`; plugins you install go to `data/plugins/`. Installing, enabling or disabling from the page rebuilds the client in the background; restart the server to load the plugin's routes.

To develop one, put a `void-plugin-<name>` directory in `data/plugins/` (a symlink to your working copy is fine), run `npm run build --prefix client` and restart. See [docs/PLUGINS.md](docs/PLUGINS.md) for the manifest format, client/server structure, and data storage.

## Architecture

Void Server uses a hybrid architecture: the application runs natively with PM2 while infrastructure services run in Docker.

```
       [ Phone ]             [ Computer ]
           │                      │
           └──────────┬───────────┘
                      │
              ┌───────┴───────┐
              │ Tailscale VPN │
              │ 100.x.y.z:4420│
              └───────┬───────┘
                      │
              (or localhost:4420)
                      │
                      ▼
┌───────────────────────────────────────────────────────────┐
│                  HOST MACHINE (NATIVE)                    │
│                                                           │
│  ┌─────────────────────────────────────────────────────┐  │
│  │               void-server (PM2) :4420               │  │
│  │  ┌─────────┐   ┌─────────┐   ┌─────────┐   ┌───────┐│  │
│  │  │ Express │   │  React  │   │ Plugins │   │ WS    ││  │
│  │  │   API   │   │  Client │   │ System  │   │ Logs  ││  │
│  │  └────┬────┘   └─────────┘   └─────────┘   └───────┘│  │
│  │       │                                             │  │
│  │       ├── Chat Svc ──┬── Memory Svc ──┬── Browser   │  │
│  │       │              │       │        │    Manager  │  │
│  │       ▼              ▼       │        │       │     │  │
│  │  ┌─────────┐   ┌──────────┐  │        │       │     │  │
│  │  │  IPFS   │   │Embeddings│  │        │       │     │  │
│  │  │ Service │   │  (LLM)   │  │        │       │     │  │
│  │  └────┬────┘   └────┬─────┘  │        │       │     │  │
│  └───────┼─────────────┼────────┼────────┼───────┼─────┘  │
│          │             │        │        │       │        │
│          │             │        │        │       ▼        │
│          │             │        │      ┌────────────────┐ │
│          │             │        │      │ Native Chrome  │ │
│          │             │        │      │ Instances (OS) │ │
│          │             │        │      │ :6081, :6082   │ │
│          │             │        │      └────────────────┘ │
│          │             │        │       (Playwright/CDP)  │
│          │             │        │                         │
│          │             │        │      ┌────────────────┐ │
│          │             │        │      │ Splash :8001   │ │
│          │             └────────┼─────▶│ (macOS, opt-in)│ │
│          │                      │      └────────────────┘ │
│          │                      │                         │
└──────────┼──────────────────────┼─────────────────────────┘
           │                      │
           ▼                      ▼ 
┌──────────────────────────────────────────────────────────────────────────────┐
│                    DOCKER INFRASTRUCTURE (docker-compose)                    │
│                                                                              │
│  ┌──────────────────┐   ┌──────────────────┐                                 │
│  │  ipfs (:5001)    │   │  neo4j (:7687)   │                                 │
│  │ ┌──────────────┐ │   │ ┌──────────────┐ │                                 │
│  │ │  Kubo Node   │ │   │ │Graph Database│ │                                 │
│  │ │  + Gateway   │ │   │ │  (Memories)  │ │                                 │
│  │ │  (:8080)     │ │   │ ├──────────────┤ │                                 │
│  │ └──────────────┘ │   │ │Browser :7474 │ │                                 │
│  │  ipfs_data vol   │   │ └──────────────┘ │                                 │
│  └──────────────────┘   │  neo4j_data vol  │                                 │
│                         └──────────────────┘                                 │
│                                                                              │
│  Optional (profile "ollama", non-macOS): ollama (:11434) in Docker           │
│  On macOS, run Ollama natively instead (brew services start ollama)          │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Port Reference

| Service | Port | Purpose |
|---------|------|---------|
| Void Server | 4420 | Main application (Express + React); 4401 in Docker and Lite Mode |
| Neo4j Browser | 7474 | Database admin UI |
| Neo4j Bolt | 7687 | Database connection |
| IPFS API | 5001 | IPFS node API |
| IPFS Gateway | 8080 | Content gateway |
| Ollama | 11434 | Local AI inference (optional) |
| Splash | 8001 | Managed local chat runtime on macOS (optional, 127.0.0.1 only) |
| Browser CDP | 6080+ | Chrome DevTools Protocol ports |

### Data Flow

1. **Chat** → User message → Prompt template + Memory context → Chat preset (Splash, Ollama, API or CLI harness) → Response
2. **Memory** → Extract entities → Generate embeddings → Store in Neo4j graph
3. **IPFS** → Pin content locally → Announce to DHT → Retrieve via gateway
4. **Browser** → Plugin requests authenticated session → Connect to Chrome via CDP → Playwright automation

## Project Structure

```
void-server/
├── client/                # React frontend (Vite + Tailwind)
├── server/
│   ├── index.js           # Express app: middleware, API mounts, startup
│   ├── routes/            # One router per API area
│   ├── services/          # Business logic by domain (plugin-manager/ installs and updates plugins)
│   └── plugin-loader.js   # Loads plugins and hands them their ctx
├── plugins/
│   ├── manifest.json      # Catalog of installable third-party plugins
│   └── void-plugin-*/     # Core plugins (installed ones go to data/plugins/)
├── scripts/               # CLI tools and data migrations
├── tests/                 # Unit (node:test) and E2E (Cucumber) tests
├── data/                  # User data & configuration (git-ignored)
├── data_template/         # Shipped defaults
├── docs/                  # Documentation
└── setup.sh               # One-command setup
```

[AGENTS.md](AGENTS.md) has a fuller map of where things live.

## License

MIT
