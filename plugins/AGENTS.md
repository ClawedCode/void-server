# plugins/

Core plugins that ship with void-server, one tracked directory per plugin (`void-plugin-<name>/`). User-installed plugins go to `data/plugins/`, never here. `manifest.json` in this directory is the catalog of installable third-party plugins. The root [AGENTS.md](../AGENTS.md) rules apply; the plugin guide is [docs/PLUGINS.md](../docs/PLUGINS.md). Adding a plugin or a capability: the `add-plugin` skill (`.claude/skills/add-plugin/SKILL.md`).

## Rules specific to plugin code

- **Server:** everything comes through `ctx` (services by declared capability, `ctx.lib` helpers, `ctx.guards.requireOwner`, `ctx.audit`, `ctx.log`); never `require` a file under `server/`. Data only in `ctx.dataDir` (`data/<plugin-name>/`).
- **Routes:** mounted at `ctx.apiPath`, owner-only, ids through `ctx.lib.assertSafeId`, paths through `ctx.lib.resolveInside`. Bodies over 100 kB need `bodyLimit` in `manifest.json`.
- **Client:** import core modules through `@void/...`; call the plugin's own API with `usePluginApi()` so a changed mount path keeps working; same lint and theme rules as `client/src`.
- **Untrusted text:** pass model input you did not write as `untrusted` (or `ctx.lib.wrapUntrusted`); parse model JSON with `ctx.lib.parseJsonFromModel` and check its shape ([docs/AI-SAFETY.md](../docs/AI-SAFETY.md)).
- **Test seams:** an env var that swaps in a fake (for example `VOID_MUD_FAKE_AI`) is unset by default, logs a warning at startup, shows a badge or banner in the page and is listed in `.env.example`.
- Each plugin keeps a `README.md` with its routes and data, and has a section in `docs/SECURITY.md` and `docs/DATA.md`.

## Tests

Each plugin's `tests/*.test.js` runs with `npm run test:unit`. `tests/unit/plugin-contract.test.js` checks every manifest here and loads every plugin through the real loader with stubbed services. Some lists name each plugin: `tests/unit/guards/env-example.test.js`, `tests/unit/guards/theme-completeness.test.js` and the `.gitignore` allow-list (see the add-plugin skill).
