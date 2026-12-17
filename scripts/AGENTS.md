# scripts/

Command-line tools behind the `npm run` scripts in `package.json` (CommonJS, Node built-ins first). The root [AGENTS.md](../AGENTS.md) rules apply; this file covers only what is specific here.

## What is here

| Script | npm script | What |
|--------|-----------|------|
| `test-unit.js` | `test:unit` | One parallel `node --test` over `tests/unit`, `server`, every `plugins/void-plugin-*/tests` and every `packages/*/tests`, offline endpoints, throwaway data dir, clean-tree guard |
| `smoke-boot.js` | `smoke` | Boots the server in lite mode with a temp data dir on a random port |
| `smoke-client.js` (+ `lib/client-smoke.js`) | `smoke:client` | Every built client route in headless Chrome at desktop and mobile size |
| `test-e2e.js`, `test-e2e-api.js`, `test-env.sh`, `test-coverage.sh`, `seed-test-data.js` | `test:e2e*`, `test:docker*`, `test:env:*`, `test:coverage`, `test:seed` | E2E and coverage ([docs/TESTING.md](../docs/TESTING.md)) |
| `leak-check.js` | `leak-check` | Private literals, home paths, git identity and remote ([docs/SECURITY.md](../docs/SECURITY.md#leak-check-public-boundary)) |
| `scan-diff.js` | `scan` | Hidden-content scan of a diff, a tree or every tracked file |
| `check-package-release.js` | | Before a workspace package is published: the tag names its version and the tarball holds only `src/`, `README.md`, `LICENSE`, `package.json` (`publish-federation-bootstrap.yml`) |
| `doctor.js` | `doctor` | Read-only install diagnostics ([docs/TROUBLESHOOTING.md](../docs/TROUBLESHOOTING.md)) |
| `update.js` (+ `lib/updater.js`) | `update` | The self-updater |
| `migrate.js`, `migrations/` | `migrations` | Data migrations ([docs/DATA.md](../docs/DATA.md)) |
| `mcp-stdio.js` | | MCP server over stdio ([docs/MCP.md](../docs/MCP.md)) |

## Conventions

- Run commands with `execFile`/`spawn` and argument arrays, never a shell string; give external commands a timeout.
- Scripts that start a throwaway server give it a temp `HOME`, `VOID_DATA_DIR` and `VOID_MIGRATIONS_APP_DIR`, so they never touch the owner's data (`smoke-boot.js` also runs it in lite mode; `smoke-client.js` also points Neo4j, IPFS and Ollama at a closed port, sets `FEDERATION_MODE=none` and makes `PM2_HOME` a plain file so no PM2 daemon starts). Test code must not connect to a Neo4j other than the test instance (`lib/test-neo4j-guard.js`).
- `doctor.js`, `leak-check.js` and `scan-diff.js` only read; the leak check fails closed (a check that cannot run blocks the commit or push).
- `npm run lint:server` lints this directory with zero warnings allowed; env vars read here must be in `.env.example`.

## Tests

`tests/unit/doctor.test.js`, `leak-check.test.js`, `scan-diff.test.js`, `client-smoke.test.js`, `clean-tree.test.js`, `unit-runner-offline.test.js`, `update-cli.test.js`, `updater.test.js`, `migrate-cli.test.js`, `test-neo4j-guard.test.js`, `check-package-release.test.js` (all in `tests/unit/`).
