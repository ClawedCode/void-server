---
name: add-plugin
description: Use when adding a new in-tree core plugin under plugins/void-plugin-<name>, adding a plugin capability (ctx.services.*), or giving a plugin routes, a larger body limit or dashboard widgets. Lists every file an in-tree plugin must be registered in, the manifest fields the contract test checks, and the docs to update.
---

# Add an in-tree plugin

The full guide is [docs/PLUGINS.md](../../../docs/PLUGINS.md). This checklist is what the repo actually needs for a new directory under `plugins/`. User-installed plugins live in `data/plugins/` and need none of the registration steps.

## 1. Layout

```
plugins/void-plugin-<name>/
├── manifest.json          # checked by tests/unit/plugin-contract.test.js
├── package.json           # "main": "server/index.js", same "version" as the manifest
├── README.md
├── server/index.js        # module.exports = async function plugin(app, ctx) { ... }
├── client/index.jsx       # exports routes + componentMap (lazy loaders)
├── client/package.json    # { "type": "module" }
└── tests/*.test.js        # run by npm run test:unit (found by glob)
```

- [ ] Server code uses only what arrives on `ctx` (never `require` anything under `server/`). Data goes in `ctx.dataDir` (`data/<plugin-name>/`), paths through `ctx.lib.resolveInside`, request ids through `ctx.lib.assertSafeId`, JSON through `ctx.lib.writeJsonAtomic` / `updateJson`.
- [ ] Every router starts with `router.use(ctx.guards.requireOwner)` and mounts at `ctx.apiPath`. Owner actions call `ctx.audit(req, '<action>', target, detail)` with ids and changed keys, never text or secrets.
- [ ] Processes only with `execFile`/`spawn` and an argument array; `tests/unit/no-shell-exec.test.js` scans every plugin's `server/`.
- [ ] Client pages call their API through `usePluginApi()` from `@void/contexts/PluginContext` (follows the mount path) and use the kit from `@void/components/ui`.

## 2. manifest.json

Required by the contract test: `name` (equals the directory name, starts with `void-plugin-`), `version` (semver), `minServerVersion` (semver, not newer than the root `package.json` version), `description`, at least one of `server.entry` / `client.entry` (files that exist), `defaultMountPath` (`/` plus one segment), `nav` (`section`, `title`, kebab-case lucide `icon`, optional `items`).

Optional: `capabilities`, `bodyLimit`, `actions` (command palette), `widgets` (dashboard). Malformed `actions` or `widgets` fail the contract test.

- [ ] Pick a `defaultMountPath` whose segment is not in `RESERVED_MOUNT_SEGMENTS` (`server/lib/plugin-config.js`, re-exported by `server/routes/plugins.js`): core pages and `/api/<segment>` prefixes are reserved. The loader does not check the default for you.

## 3. Register the directory (hand-kept lists)

These lists name each in-tree plugin. Recent plugin commits touched each of them:

- [ ] `.gitignore`: add `!plugins/void-plugin-<name>/` next to the others (everything else under `plugins/` is ignored).
- [ ] `tests/unit/guards/env-example.test.js`: add `'plugins/void-plugin-<name>/server'` to `CODE_DIRS` when the plugin has server code; document every `process.env.*` it reads (test seams included) in `.env.example`.
- [ ] `tests/unit/guards/theme-completeness.test.js`: add `'plugins/void-plugin-<name>/client'` to `SOURCE_DIRS` when the plugin has client code.
- [ ] `tests/unit/guards/route-prefixes.test.js` checks the mud and discord plugin servers by name; add yours to that list if it registers routes on `app` directly.

Found by glob, nothing to add: `scripts/test-unit.js` (plugin `tests/`), `npm run lint --prefix client` and `client/eslint.config.js` (plugin `client/`), `npm run lint:server` (`plugins`), `.githooks/pre-commit`, `tests/unit/plugin-contract.test.js`, `tests/unit/no-shell-exec.test.js`, `scripts/leak-check.js` (scans all of `plugins/`), the client build (`client/vite-plugin-discover-plugins.js`).

## 4. Capabilities

A plugin declares what it needs in `manifest.json` `capabilities`; a service whose capability is not declared is `undefined` on `ctx.services`. The current list is `CAPABILITIES` in `server/plugin-loader.js` (documented in the Capabilities table of `docs/PLUGINS.md`).

To add a new capability:

- [ ] Implement it in `server/services/plugin-api/plugin-<capability>.js`, scoped to the calling plugin (its own names, files, secrets or queues only).
- [ ] Add the name to `CAPABILITIES` in `server/plugin-loader.js` and wire it in `buildPluginContext` (`<name>: has('<name>') ? create...(...) : undefined`).
- [ ] Add the same name to `CAPABILITIES` in `scripts/doctor.js`; `tests/unit/doctor.test.js` fails when the two lists differ.
- [ ] Unit test in `tests/unit/plugin-<capability>.test.js`: present only when declared, scoping, limits.
- [ ] If the service is built from a `core.<name>` override, add a stub for it to the `core` object in `tests/unit/plugin-contract.test.js`, which loads every in-tree plugin with external services stubbed.
- [ ] `docs/PLUGINS.md`: the `capabilities` example, the Capabilities table, the `ctx reference` table and a section of its own; `docs/SECURITY.md` for what it can reach.

## 5. Routes and body limits

- [ ] Core parses JSON bodies before any plugin router runs (`server/middleware/body-parser.js`), with a 100 kB default. A plugin that needs more declares `bodyLimit` in its manifest (`"1mb"`, at most `16mb`); its own `express.json({ limit })` cannot raise the cap.
- [ ] `CORE_BODY_LIMITS` in the same file is for core `/api/<segment>` routes only. A new core API prefix also needs its segment in `RESERVED_MOUNT_SEGMENTS`; `tests/unit/plugin-routes.test.js` reads every `/api/<segment>` mounted in `server/index.js` and fails if one is missing.
- [ ] Rate-limit expensive routes with `ctx.lib.rateLimit`.

## 6. Dashboard widgets (optional)

- [ ] `manifest.json` `widgets`: `id` (`^[a-z0-9][a-z0-9-]{0,63}$`), `title`, `component` (a `componentMap` key, never a path), `defaultSize` (`sm`, `md` or `lg`), optional `description`. At most 10; needs a `client.entry`.
- [ ] Export the widget's loader from `componentMap`; it gets one prop, `plugin`. Build API paths with `pluginApiPath(plugin.mountPath)` from `@void/utils/pluginApi` and poll with `useVisibleRefetch`.
- [ ] Covered by `tests/unit/plugin-widgets.test.js` (loader) and the contract test (your manifest).

## 7. Docs and changelog

- [ ] `plugins/void-plugin-<name>/README.md`: what it does, its routes, its data.
- [ ] `docs/SECURITY.md`: a section with its routes (owner-only), limits, what is audited and what is never stored.
- [ ] `docs/DATA.md`: its `data/void-plugin-<name>/` entry in the tree and a section for its files.
- [ ] `docs/PLUGINS.md` only if you changed the plugin API.
- [ ] `.changelog/<branch-or-topic>.md` with section `Added`.

## 8. Check

```bash
npm run test:unit
npm run lint:server
cd client && npx eslint . && npm run build && cd ..   # a new plugin client needs the rebuild
npm run smoke                                         # boot smoke (plugins load)
npm run smoke:client                                  # its pages at desktop and mobile size
node scripts/leak-check.js
```

Then follow the ship skill.
