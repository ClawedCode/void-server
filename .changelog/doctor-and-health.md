---
section: Added
---
- **`npm run doctor`** - Read-only install diagnostics to paste into an issue: Node version against `engines` (now `>=20` in `package.json`), dependencies, client build freshness, `data/` seeding, owner key and wallet file modes, Docker and compose services, Neo4j, IPFS, Ollama and the embedding model, the server port, PM2 and plugin manifests. Works before `npm install`, prints `~` for the home directory, supports `--json`, and exits 1 on any failure. See `docs/TROUBLESHOOTING.md`
- **System Health card and `GET /api/system/health`** - Owner-only report with a status per subsystem (Neo4j, IPFS, Ollama, embedding model, plugin load failures, disk space, PM2 restarts), the public API route list and the running version and git commit. Probes run concurrently with per-probe timeouts. Warnings can be dismissed from the Dashboard (`POST`/`DELETE /api/system/health/dismiss/:id`, stored in `data/health/dismissed.json`) and come back when their message changes
