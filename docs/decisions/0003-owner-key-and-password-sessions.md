# 0003. Owner key and password sessions, deny-by-default API

**Status:** Accepted

## Context

The server listens on every IPv4 interface, so other devices on the LAN or tailnet can reach it. Trusting callers by network address is fragile (proxies, forwarded headers, DNS rebinding). When routes were guarded one by one, `docs/SECURITY.md` had to keep a list of known unguarded routes, and the PM2 log route, which had no owner check, let any caller that reached the port run shell commands (fixed, see `CHANGELOG.md`).

## Decision

- One per-install **owner key** (256 random bits in `data/.owner-key`, mode 0600) identifies the owner. The browser on the server machine gets it automatically only for genuine loopback requests with a local `Host` and `Origin`; other devices paste it.
- An optional **owner password** gives each remote device its own session token (stored only as hashes); sessions can do everything except rotate the key.
- `server/middleware/owner-gate.js` requires the owner for every `/api/*` and `/wallet/api/*` request, core and plugin alike. Only owner sign-in, `GET /api/version` and the federation API (which has its own auth) are public. A new route is owner-only unless it is added to that list.
- Socket.IO broadcasts go to the owner room only.

## Consequences

- No route can be forgotten: the gate covers it before any router runs, and `tests/unit/guards/route-prefixes.test.js` fails on routes registered outside the gated prefixes.
- Plugins get the same guard as `ctx.guards.requireOwner` and cannot opt out of the gate.
- Media that must load without a header (`<img src>`, `<audio src>`) is fetched with the credential and shown through an object URL.
- The MCP endpoint is the one exception with a different credential (its own key, loopback only).

Sources: [SECURITY.md](../SECURITY.md#owner-key), [REMOTE-ACCESS.md](../REMOTE-ACCESS.md), `server/middleware/owner-gate.js`, `server/services/owner-key-service.js`, `server/services/owner-password-service.js`.
