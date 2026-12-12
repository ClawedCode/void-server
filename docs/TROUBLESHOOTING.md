# Troubleshooting

Two tools tell you what is wrong with an install: `npm run doctor` on the command line, and the **System Health** card on the Dashboard (backed by `GET /api/system/health`). For a refused or failed update, see [Update failures](#update-failures).

## Common symptoms

| Symptom | Cause | What to do |
|---------|-------|------------|
| Another device keeps showing the sign-in dialog, or owner actions answer 401 | That browser has no owner credential (only the server machine unlocks automatically) | Set an owner password in **Settings → Owner access** and sign in with it, or paste the contents of `data/.owner-key` ([REMOTE-ACCESS.md](REMOTE-ACCESS.md#owner-key-unlocking-owner-only-actions)) |
| Every page's data answers 503 with "degraded mode", and `/health` says `"status": "degraded"` | Startup data migrations failed, so data APIs are off until they succeed | Read the server log, fix the cause, run `npm run migrations`, then `pm2 restart void-server` ([DATA.md](DATA.md#when-a-migration-fails)) |
| Memories show "Neo4j is not connected" | The Neo4j container is not running or not reachable | `docker compose up -d`, then check the Neo4j row of `npm run doctor` and the System Health card |
| A plugin page shows "Client Rebuild Required", or a dashboard widget says to rebuild the client | The plugin was added after the client was built | `npm run build --prefix client && pm2 restart void-server` (the page shows the right command for Docker and the dev server) |
| A plugin is missing entirely | It failed to load (bad manifest, missing entry, `minServerVersion` too new) | The **Plugins** row of System Health names the reason; `npm run doctor` checks each manifest |
| "This page could not be loaded" after an update | The browser still runs the previous build and asked for a file that no longer exists | **Reload page** in the message |
| A page or API answers `404 Feature disabled` | The feature is switched off | See [Disabled features](#system-health-card) |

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
| Secret files | Every credential file under `data/` that exists (wallets, federation identity, relay session, API-key configs, secrets store, MCP key; the list is `server/lib/secret-files.js`) has mode `0600`, and browser profiles and `data/mcp/` are `0700`. The server repairs these modes when it starts. Not checked on Windows |
| Docker | `docker version` answers (installed and running) |
| Compose services | `docker compose ps --format json` shows every non-optional service in `docker-compose.yml` running and healthy |
| Neo4j | The bolt port from `NEO4J_URI`, `data/neo4j.json` or the default accepts a TCP connection |
| IPFS | The API from `IPFS_API_URL`, `data/ipfs.json` or the default answers `/api/v0/version` |
| Ollama | The embeddings endpoint (embeddings preset, `OLLAMA_URL`, the saved Ollama runtime endpoint or the default) answers `/api/tags` |
| Embedding model | The configured model (embeddings assignment, `OLLAMA_EMBEDDING_MODEL` or `nomic-embed-text`) is pulled |
| Server port | `PORT` (default 4420) is free, or held by void-server (warns when the running version differs from this checkout) |
| PM2 | The PM2 home (`$PM2_HOME` or `~/.pm2`), whether its daemon runs and whether a `void-server` app is registered and online |
| Plugin `<name>` | Each plugin in `plugins/` and `data/plugins/`: `manifest.json` parses, the name starts with `void-plugin-`, the server entry it names exists (none: a client-only plugin), `minServerVersion` is met, capabilities and `bodyLimit` are valid |

Settings come from the same places the server reads them: the process environment, then `.env`, then the files in `data/`, then the defaults.

Doctor changes nothing. It never runs a pm2 command when the PM2 daemon is down (that would start one), runs external commands without a shell, and gives every probe a timeout (3 s for network checks, 8 s for commands).

## System Health card

The Dashboard's **System Health** card shows one row per subsystem of the running server, the overall status, the running version and git commit, and a **Refresh** button. It reads `GET /api/system/health`, which is owner-only like every other `/api/*` route.

| Subsystem | Source | Not OK when |
|-----------|--------|-------------|
| Neo4j | The memory service's connection status | Not connected (fail); OK when memories are turned off |
| IPFS | The IPFS daemon check | Daemon unreachable (fail); OK when IPFS is turned off in its settings; `disabled` when the IPFS feature is off |
| Ollama | The Ollama runtime status | Not running (warn) |
| Embedding model | The embedding service's model list | Configured model not pulled, or Ollama unreachable (warn) |
| Plugins | Plugins that failed to load, with each reason | Any failure (warn) |
| Disk space | `statfs` on the data directory | Under 5 GiB or 5% free (warn), under 1 GiB (fail) |
| PM2 | This process's restart count | Unstable restarts, i.e. crashes right after start (warn) |

**Disabled features.** A subsystem that belongs to an optional feature you turned off in **Settings › Features** shows as **Disabled** (greyed, with "turned off in Settings › Features"). Its probe is not run, it never counts against the overall status and it cannot be dismissed. If a page or an API call answers `404 Feature disabled`, that is the same switch: turn the feature back on there (or delete its entry from `data/config/features.json`). The feature's data was never removed.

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

## Network exposure and Tailscale HTTPS

The Dashboard's **Network exposure** card (`GET /api/system/exposure`, owner-only) shows where the server listens (`0.0.0.0:<port>`, every IPv4 interface), which non-loopback addresses that reaches (LAN, tailnet or public), whether an HTTPS front end is in place (Tailscale HTTPS, or a reverse proxy declared with `TRUST_PROXY`), the sign-in state (owner password set, devices signed in, whether `ADMIN_TOKEN` is set) and federation. Its warnings:

| Warning | Meaning | What to do |
|---------|---------|------------|
| Listening on the LAN without HTTPS | A password sign-in (or a pasted owner key) from another device crosses the LAN in plain text | Turn on Tailscale HTTPS below, or put an HTTPS reverse proxy in front and set `TRUST_PROXY=loopback` |
| HTTPS is available, but plain HTTP still answers (info) | HTTPS is on, yet the LAN address still works over HTTP | Sign in from other devices through the `https://` address only |
| Listening on a public address | An interface has an internet-routable address | Block the port in your firewall or router; reach the server through Tailscale |
| `TRUST_PROXY` is a hop count | A client that can reach the port directly can forge `X-Forwarded-For` | Use `TRUST_PROXY=loopback` or firewall the port |
| Federation peer API answers unauthenticated callers | `FEDERATION_AUTH_MODE=off` with federation on and the server reachable | Set `FEDERATION_AUTH_MODE` ([FEDERATION.md](FEDERATION.md)) or turn federation off in Settings › Features |
| Tailscale Funnel publishes this server | Funnel was turned on outside void-server | `tailscale funnel` to turn it off, unless you mean it |

Addresses in `100.64.0.0/10` (and `fd7a:115c:a1e0::/48`) count as the tailnet: that traffic is already encrypted by Tailscale, so tailnet-only reach is not a plain-HTTP warning.

**Settings › General › Tailscale HTTPS** turns `tailscale serve` on or off for this server: `https://<machine>.<tailnet>.ts.net` on port 443, proxied to `http://127.0.0.1:<port>`, visible to devices on your tailnet only. Funnel (public internet) is never offered. void-server looks for the CLI in the macOS app (`/Applications/Tailscale.app/Contents/MacOS/Tailscale`), then on `PATH`, then in `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin` and `/usr/sbin`; it reads `tailscale status --json` and `tailscale serve status --json` (5 s timeout each) and picks the `serve` syntax from `tailscale serve --help` (the current `--bg --https=443` form, or the older `https:443 / <target>` form). It never installs anything. Turning HTTPS on asks for confirmation first; both directions are audited (`tailscale.serve.enable` / `tailscale.serve.disable`). The serve setting belongs to Tailscale, so it stays on after void-server stops until you turn it off here or with `tailscale serve --https=443 off`.

| State | Shown as | Next step |
|-------|----------|-----------|
| `missing` | Not installed | Install Tailscale from tailscale.com/download and sign in, then **Refresh** |
| `stopped` | Not running | Open the Tailscale app (or start `tailscaled`) |
| `turned-off` | Turned off | Connect in the app, or `tailscale up` |
| `logged-out` | Logged out | Sign in from the app, or `tailscale up` |
| `needs-approval` | Awaiting approval | Approve the machine in the admin console's Machines page |
| `needs-https` | HTTPS not enabled | Admin console › DNS: turn on MagicDNS and HTTPS Certificates |
| `conflict` | Port 443 in use | Something else is already served at `https://<machine>/`; void-server will not replace it. Check `tailscale serve status` |
| `timeout` | No answer | The CLI did not answer within 5 s; check the app and refresh |
| `error` | Unreadable | The CLI's output could not be parsed; update Tailscale |
| `off` | Off | **Turn on HTTPS** |
| `on` | On | Open or copy the `https://` address; **Turn off HTTPS** |

If turning it on fails with "did not finish within 20 s", the CLI was most likely waiting for HTTPS to be enabled for the tailnet (newer versions print a link and wait): enable it in the admin console and try again. A "syntax void-server does not recognize" refusal means the installed CLI's `serve` help matches neither known form: update Tailscale.

```bash
KEY=$(cat data/.owner-key)
curl -s -H "Authorization: Bearer $KEY" http://localhost:4420/api/system/exposure
curl -s -H "Authorization: Bearer $KEY" http://localhost:4420/api/system/tailscale
curl -s -X POST   -H "Authorization: Bearer $KEY" http://localhost:4420/api/system/tailscale/serve
curl -s -X DELETE -H "Authorization: Bearer $KEY" http://localhost:4420/api/system/tailscale/serve
```

Signing in through the `https://` address works like any other device: the request's `Host` is the `ts.net` name, not this machine's loopback name, so the owner key is never auto-unlocked there; sign in with the owner password. No `TRUST_PROXY` setting is needed for Tailscale HTTPS.

## Update failures

Updates run through one updater, `scripts/update.js`, whether you click **Update** in the sidebar, run `./update.sh` / `.\update.ps1`, or run `npm run update`. It writes its progress to `data/update/status.json` (what the in-app panel shows) and everything it runs, with the command output, to `data/update/update.log` (the run before is kept as `update.prev.log`).

```bash
cat data/update/status.json        # steps, current step, from/to version and commit, result
tail -100 data/update/update.log   # the full log of the last run
KEY=$(cat data/.owner-key)
curl -s -H "Authorization: Bearer $KEY" http://localhost:4420/api/version/update/status
```

### Steps

| Step | What it does | When it stops the update |
|------|--------------|--------------------------|
| Preflight | Checks the working tree, branch and remote, fetches (`git fetch --tags`), compares versions | Refuses (nothing changed): see below |
| Fast-forward | `git merge --ff-only <remote>/<branch>` | Refuses when the branch has commits the remote does not |
| Install | `npm ci` (root) and `npm ci --prefix client`, each only when its lockfile changed or `node_modules` is missing | `npm` fails |
| Migrations | `node scripts/migrate.js` (core and plugin data migrations) | A migration fails |
| Build client | `npm run build --prefix client` | The build fails |
| Restart | `docker compose up -d` only if `docker-compose.yml` changed (a failure here is a warning), then `pm2 startOrRestart ecosystem.config.js` | - |
| Health | Polls `/health` until it answers `ok` with the new version; with the owner key also `/api/system/health`, which must show the new commit and no subsystem failing that was fine before the update. Waits up to 120 s (`--health-timeout`), then restarts void-server once more and waits again | Still unhealthy after the recovery restart |

The updater runs as its own detached process, so it keeps going while it restarts the server; closing the browser tab does not stop it. Only one update runs at a time: `data/update/update.lock` holds the updater's pid, and a lock whose process has died (or that is older than an hour) is taken over. A status that still says "running" while its process is gone is shown as failed with the code `interrupted`.

### Refusals: nothing was changed

| Code | Meaning | What to do |
|------|---------|------------|
| `dirty-tree` | Tracked changes or untracked files (outside ignored paths such as `data/`) | Commit, move or discard them (`git status` lists them). The updater never stashes |
| `detached-head`, `wrong-branch` | HEAD is not on the update branch (default `main`) | `git checkout main`, or follow another branch with `VOID_UPDATE_BRANCH` / `--branch` |
| `remote-unreachable`, `branch-not-on-remote`, `fetch-failed` | `git ls-remote` / `git fetch` failed | Check the network and `git remote -v` |
| `not-fast-forward` | The branch has local commits | Move them to another branch, or rebase them yourself |
| `major-version` | The new version's major number is higher | Manual update required: read the release notes, then update by hand |
| `breaking-change` | The new release lists entries under **Breaking Changes** in `CHANGELOG.md` or in a `.changelog/` fragment that your checkout does not have, or an annotated release tag between your version and the new one has a line starting with `BREAKING:` or `MANUAL UPDATE:` | Manual update required: read those entries, then update by hand |

A manual update of a git checkout is the same sequence the updater runs, done by hand after reading the notes:

```bash
git fetch --tags origin && git merge --ff-only origin/main
npm ci && npm ci --prefix client
npm run migrations
npm run build --prefix client
pm2 restart void-server
```

### Failures after the code moved: rolling back

When install, migrations, the build or the health check fail, the code is already on the new commit. The updater does **not** roll git back by itself; the status (and the in-app panel, and the end of the log) shows the previous commit and the exact command to go back, for example:

```bash
git reset --hard 3f2c1a9e5d... && npm ci && npm run build --prefix client && pm2 restart void-server
```

The `npm ci` parts appear only when that lockfile changed. The tree was clean before the update, so `git reset --hard` discards nothing of yours. Data migrations that already ran are not undone: if the previous version cannot read the migrated data, restore a snapshot from before the update (Memories → Maintenance → Snapshots; the updater does not take one, so take a snapshot before updating when a release lists migrations). Alternatively fix the cause and continue forward: `npm run migrations`, `npm run build --prefix client`, `pm2 restart void-server`.

A failed migration stops the update before the build and the restart; its message names the migration and the cause (see [DATA.md](DATA.md#when-a-migration-fails)). In development mode PM2 restarts the server as soon as the new files land (it watches `server/` and `plugins/`), so the server may already run the new code and start its own migrations; the updater waits for that run's migration lock instead of failing.

### Archive installs

Without a `.git` directory, `update.sh` / `update.ps1` download the latest release archive, run the same major/breaking checks on it (`node scripts/update.js --check-archive <dir>`), copy it over the install (keeping `data/` and `.env`), then run the install, migration, build, restart and health steps (`--from-archive`). There is no git rollback for these: keep the previous archive.

### Changes from the old update scripts

- Local changes are no longer stashed and restored: a dirty tree is refused.
- `git pull --rebase` became `git merge --ff-only`: local commits are refused instead of rebased.
- Major and breaking releases are refused instead of installed.
- Docker is no longer taken down at the start (`docker compose down`, and stopping a leftover `void-server` container from the Docker-only days): containers are only updated, with `docker compose up -d`, when `docker-compose.yml` changed. If you still run an old Docker-only `void-server` container, stop it once by hand: `docker stop void-server && docker rm void-server`.
- `npx pm2 update` and `pm2 delete` + `pm2 start` were replaced by `pm2 startOrRestart ecosystem.config.js`.
- The scripts had no options before; they now pass any options to `scripts/update.js` (`./update.sh --help`).
