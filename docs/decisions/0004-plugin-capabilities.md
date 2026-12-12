# 0004. Plugins get declared capabilities, not raw access

**Status:** Accepted

## Context

Plugins run inside the server process, including third-party plugins installed from a URL. Whatever core module or file a plugin can load, it can use: secrets, every file under `data/`, the AI provider without the core's untrusted-input and output-policy layer. Plugins that load core files directly also break whenever core code is refactored.

## Decision

- A plugin's server entry receives one `ctx` object and must not `require` anything under `server/`.
- Services are opt-in: the manifest lists `capabilities` (the known set is `CAPABILITIES` in `server/plugin-loader.js`), and a service whose capability is not declared is `undefined`. Unknown names are ignored with a warning.
- Each capability is scoped to the calling plugin in `server/services/plugin-api/`: its own secrets namespace, its own queues, its own data directory, read-only memory and dataset access, AI calls through the same untrusted-input and output-policy layer as core.
- Common helpers (safe ids and paths, atomic JSON, errors, rate limiting, safety helpers) come through `ctx.lib`.

## Consequences

- What a plugin can reach is visible in its manifest and shown as badges in the Plugin Manager; `npm run doctor` and `tests/unit/plugin-contract.test.js` reject unknown capabilities.
- Adding a capability means a scoped implementation, an entry in both `server/plugin-loader.js` and `scripts/doctor.js` (a unit test keeps them equal), tests and docs (the add-plugin skill lists the steps).
- Core internals can change without breaking plugins as long as `ctx` keeps its contract.

Sources: [PLUGINS.md](../PLUGINS.md#capabilities), `server/plugin-loader.js`, `server/services/plugin-api/`.
