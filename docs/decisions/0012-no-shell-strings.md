# 0012. Processes run with argument arrays, never shell strings

**Status:** Accepted

## Context

The PM2 log route once put a query value into a shell command, so any client that could reach the port could run commands; backup compression built a `gzip` command from a configured path. Shell strings turn request and file values into syntax.

## Decision

- Server, script and plugin code start processes only with `execFile` or `spawn` and an argument array, never `exec` with a built string or `shell: true`.
- Values that become arguments are validated (names against strict patterns, no leading `-`, `--` before user values where the tool supports it), and every external command gets a timeout.
- Tools that read files get them as `file:<absolute path>` with protocol allowlists (ffmpeg) where the tool could otherwise fetch from the network.

## Consequences

- `tests/unit/no-shell-exec.test.js` scans `server/` and every plugin's `server/` and fails on shell strings; its allowlist is empty and must stay justified per entry. Lint enforces the rule as well ([STYLE-GUIDE.md](../STYLE-GUIDE.md)).
- Some tasks need a few more lines (for example zlib instead of `gzip`, `node <pm2 bin>` instead of `pm2` through a shell).

Sources: `CHANGELOG.md` (PM2 log routes, backup compression), [SECURITY.md](../SECURITY.md), `server/services/pm2-service.js`.
