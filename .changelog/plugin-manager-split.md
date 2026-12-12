---
section: Fixes
---
- **Plugin installs no longer block the server** - Installing a plugin from a git URL cloned it synchronously, freezing every request until git finished. The clone now runs in the background with a timeout and `--` before the URL, and the URL and branch are validated first, so neither can be read as a git option.
- **Plugin downloads and update checks have a deadline and size cap** - Release downloads (5 minutes, 200 MB) and GitHub release lookups (15 seconds, 1 MB) can no longer hang or grow without limit, and a garbled GitHub reply no longer crashes the server. A plugin whose `manifest.json` does not parse is refused at install, and its update check reports the error instead of failing the request.
- **Plugin manager split into `server/services/plugin-manager/`** - `server/plugins.js` is now config, catalog, releases, install and updates modules. The plugin loader and manager share one `manifest.json` reader, the Plugins page lists plugins with one directory scan, and unused helpers and git-submodule checks are gone.
