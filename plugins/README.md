# Plugins

Core plugins that ship with void-server live here as ordinary tracked directories (`void-plugin-*/`). Plugins you install from the Plugins page go to `data/plugins/` instead, so they survive updates. `manifest.json` in this directory is the catalog of installable third-party plugins.

Each plugin is a directory named `void-plugin-<name>` with a `manifest.json`, a server entry and, optionally, a client entry. The full guide covers how plugins are discovered and loaded, the manifest, the `ctx` object, capabilities, data storage and migrations, and the client rebuild that new plugins need:

**[docs/PLUGINS.md](../docs/PLUGINS.md)**

Theme rules for plugin UI (CSS variables, no hardcoded colors) are in [docs/THEME.md](../docs/THEME.md).
