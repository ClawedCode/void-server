# 0002. `data/` is the single source of truth for user data

**Status:** Accepted (since v0.8.0)

## Context

Before v0.8.0, configuration, chats, prompts, memories, wallets and backups were spread over `config/`, `backups/` and plugin directories. Updates, Docker volume mounts and backups each had to know every location, and code and user data were mixed.

## Decision

- Everything the owner creates or configures lives under one directory, `data/` by default, resolved only through `server/utils/data-dir.js` (`DATA_DIR`, `dataPath(...)`). `VOID_DATA_DIR` moves it (tests and smoke runs point it at a temp directory).
- Plugins write only to `data/<plugin-name>/` (`ctx.dataDir`), never inside their own directory; user-installed plugins themselves live in `data/plugins/`.
- `data/` is gitignored except `data/.gitkeep`; shipped defaults live in `data_template/` and services copy what they need into `data/` (moods, the audio library, the IPFS settings).
- Layout changes are made by numbered data migrations (`scripts/migrations/`, `npm run migrations`), run at startup and by the updater.

## Consequences

- One volume mount for Docker, one directory to back up: full snapshots copy `data/` ([DATA.md](../DATA.md#snapshots)), including the keys, so snapshots get the same 0700/0600 protection.
- Secrets (owner key, encryption key, wallets, named secrets) are in `data/` too, so protecting `data/` protects them ([SECURITY.md](../SECURITY.md#sensitive-data-protection)).
- If a migration fails, the server starts in degraded mode and refuses data APIs with 503 rather than create fresh defaults over data that has not moved yet.
- Code must never build data paths from `__dirname` or `process.cwd()`; reviews and the plugin guide check for it.

Sources: [DATA.md](../DATA.md), [PLUGINS.md](../PLUGINS.md#plugin-data-storage), `.gitignore`.
