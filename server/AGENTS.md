# server/

Express backend (CommonJS). The root [AGENTS.md](../AGENTS.md) rules apply; this file covers only what is specific here.

## Where things live

| Path | What |
|------|------|
| `index.js` | App wiring: middleware order (owner, degraded and feature gates before the JSON body parser), every `/api/<segment>` mount, plugin loading, startup |
| `routes/` | One router per API area. Each file opens with a header comment listing `METHOD /path  summary` lines; `tests/unit/route-docs-honesty.test.js` boots the server and checks every documented route exists |
| `services/` | Business logic, grouped by domain; the map is [services/README.md](services/README.md) |
| `lib/` | Shared helpers (errors, atomic JSON, safe paths, pagination, queues, caches); the table is in [docs/STYLE-GUIDE.md](../docs/STYLE-GUIDE.md#shared-server-helpers) |
| `middleware/` | `owner-gate.js` (deny by default), `require-owner.js`, `feature-gate.js`, `body-parser.js`, `locality.js`, `request-log.js`, `error-handler.js` |
| `utils/data-dir.js` | `DATA_DIR` (`VOID_DATA_DIR` or `<repo>/data`): build every data path from it |
| `plugin-loader.js` | Plugin discovery, the capability-scoped `ctx`, `CAPABILITIES` |

## Conventions

- **Errors:** `throw new HttpError(status, message)` (`lib/http-error.js`); async handlers need no wrapper. Avoid try/catch unless the code recovers.
- **Data:** only under `DATA_DIR`, written with `lib/atomic-json.js`; ids from requests through `assertSafeId` and paths through `resolveInside` (`lib/safe-path.js`).
- **Processes:** `execFile`/`spawn` with an argument array, never a shell string or `shell: true`; PM2 only through `services/pm2-service.js`.
- **Access:** every `/api/*` route is owner-only unless added to the public list in `middleware/owner-gate.js` (see [docs/SECURITY.md](../docs/SECURITY.md#owner-key)). Owner actions are audited with `services/audit-log.js`, never with secrets or message text.
- **New `/api/<segment>`:** add the segment to `RESERVED_MOUNT_SEGMENTS` in `lib/plugin-config.js`; a body cap other than 100 kB goes in `CORE_BODY_LIMITS` (`middleware/body-parser.js`); routes of an optional feature go in its `routes` in `services/feature-registry.js`; document it in `docs/SECURITY.md`.
- **Logging:** one line with an emoji ([docs/STYLE-GUIDE.md](../docs/STYLE-GUIDE.md#server-logging-format)); don't log requests yourself, `middleware/request-log.js` does.
- **Live updates:** `broadcastToOwner(event, payload)` from `utils/broadcast.js`, small payloads.
- **Env vars:** every `process.env.*` read must be documented in `.env.example`.

## Tests that guard this directory

Unit tests are in `tests/unit/` (a few sit next to their module as `*.test.js`). Guards that fail on a rule break:

| Test | Rule |
|------|------|
| `tests/unit/no-shell-exec.test.js` | No shell command strings in `server/` or plugin servers |
| `tests/unit/guards/route-prefixes.test.js` | Routes register only under the gated API prefixes |
| `tests/unit/plugin-routes.test.js` | Every `/api/<segment>` in `index.js` is a reserved mount segment |
| `tests/unit/guards/import-cycles.test.js` | No new `require()` cycles |
| `tests/unit/guards/env-example.test.js` | `.env.example` lists exactly the env vars the code reads |
| `tests/unit/body-limits.test.js`, `tests/unit/owner-gate.test.js` | Body caps and the owner gate through the real middleware |

Run `npm run test:unit`, `npm run lint:server` (zero warnings) and `npm run smoke`.
