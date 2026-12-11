---
section: Removed
---
- **Git-submodule plugin scripts** - `scripts/plugin-{add,remove,update,status,dev-setup,prod-setup}.sh`, `scripts/lib/plugin-utils.sh` and the `npm run plugin:add|remove|update|status` aliases are gone. There is no `.gitmodules`: core plugins are tracked directories and user plugins install into `data/plugins` from the Plugins page, which is unchanged. `plugins/README.md`, `docs/PLUGINS.md`, `README.md`, `AGENTS.md` and two plugin READMEs now describe how plugins are actually discovered and loaded (entry from `package.json` `main`, client rebuild requirement, no per-plugin `npm install`)
