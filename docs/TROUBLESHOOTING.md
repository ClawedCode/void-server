# Troubleshooting

Two tools tell you what is wrong with an install: `npm run doctor` on the command line, and the **System Health** card on the Dashboard (backed by `GET /api/system/health`).

## `npm run doctor`

A read-only report on this checkout, meant to be pasted into an issue. It needs only Node.js, so it works before `npm install` and while the server is down.

```bash
npm run doctor              # human-readable report
npm run doctor -- --json    # machine-readable report
```

Each check prints `OK`, `WARN` or `FAIL` with a one-line detail, and a hint for anything that is not OK. The command exits 1 when any check fails (warnings alone exit 0). Your home directory is shown as `~` in every path, and file contents (the owner key, wallets) are never printed, only their file modes.

| Check | What it looks at |
|-------|------------------|
| Node.js version | `process.versions.node` against `engines.node` in `package.json` |
| Dependencies | `node_modules` and `client/node_modules` exist, and `package-lock.json` is not newer than the last install |
| Client build | `client/dist/index.html` exists and no file in `client/src` (or `client/index.html`, the Vite config) is newer |
| Data directory | `data/` (or `VOID_DATA_DIR`) has every top-level entry of `data_template/` |
| Owner key file | `data/.owner-key` exists with mode `0600` |
| Wallet file | `data/wallets/wallets.json`, when present, has mode `0600` |
| Docker | `docker version` answers (installed and running) |
| Compose services | `docker compose ps --format json` shows every non-optional service in `docker-compose.yml` running and healthy |
| Neo4j | The bolt port from `NEO4J_URI`, `data/neo4j.json` or the default accepts a TCP connection |
| IPFS | The API from `IPFS_API_URL`, `data/ipfs.json` or the default answers `/api/v0/version` |
| Ollama | The embeddings endpoint (embeddings preset, `OLLAMA_URL`, the saved Ollama runtime endpoint or the default) answers `/api/tags` |
| Embedding model | The configured model (embeddings assignment, `OLLAMA_EMBEDDING_MODEL` or `nomic-embed-text`) is pulled |
| Server port | `PORT` (default 4420) is free, or held by void-server (warns when the running version differs from this checkout) |
| PM2 | The PM2 home (`$PM2_HOME` or `~/.pm2`), whether its daemon runs and whether a `void-server` app is registered and online |
| Plugin `<name>` | Each plugin in `plugins/` and `data/plugins/`: `manifest.json` parses, the name starts with `void-plugin-`, a server entry exists, capabilities and `bodyLimit` are valid |

Settings come from the same places the server reads them: the process environment, then `.env`, then the files in `data/`, then the defaults.

Doctor changes nothing. It never runs a pm2 command when the PM2 daemon is down (that would start one), runs external commands without a shell, and gives every probe a timeout (3 s for network checks, 8 s for commands).

## System Health card

The Dashboard's **System Health** card shows one row per subsystem of the running server, the overall status, the running version and git commit, and a **Refresh** button. It reads `GET /api/system/health`, which is owner-only like every other `/api/*` route.

| Subsystem | Source | Not OK when |
|-----------|--------|-------------|
| Neo4j | The memory service's connection status | Not connected (fail); OK when memories are turned off |
| IPFS | The IPFS daemon check | Daemon unreachable (fail); OK when IPFS is turned off |
| Ollama | The Ollama runtime status | Not running (warn) |
| Embedding model | The embedding service's model list | Configured model not pulled, or Ollama unreachable (warn) |
| Plugins | Plugins that failed to load, with each reason | Any failure (warn) |
| Disk space | `statfs` on the data directory | Under 5 GiB or 5% free (warn), under 1 GiB (fail) |
| PM2 | This process's restart count | Unstable restarts, i.e. crashes right after start (warn) |

Lite/bootstrap mode reports only Disk space and PM2. Probes run at the same time, each with its own timeout (3 s), so one hung service shows as failing without holding up the rest.

**Incidents.** Below the rows, the card shows how many incidents are open and links to **Logs → Incidents**. An incident is a failure that keeps happening: a scheduler job that throws (peer health checks, DHT refresh, backups, plugin jobs), a plugin that fails to load, or an error thrown in a browser (also listed under **Logs → Browser**). Occurrences of the same error are counted on one incident; the next success of the same job or plugin resolves it. **Dismiss** hides an open incident; it stays quiet until its source succeeds once.

**Dismissing warnings.** A warning row has a **Dismiss** button. A dismissed warning stays listed (dimmed, with **Restore**) but no longer counts toward the overall status. Dismissals are saved in `data/health/dismissed.json` together with a hash of the warning's message: when the message changes (for example a second plugin fails), the warning shows again. Failures cannot be dismissed.

```bash
KEY=$(cat data/.owner-key)
curl -s -H "Authorization: Bearer $KEY" http://localhost:4420/api/system/health
curl -s -X POST   -H "Authorization: Bearer $KEY" http://localhost:4420/api/system/health/dismiss/ollama
curl -s -X DELETE -H "Authorization: Bearer $KEY" http://localhost:4420/api/system/health/dismiss/ollama
```

Both dismissal routes answer `{ success, report }` with the latest report; an unknown id or a row that is not a warning answers 404.
