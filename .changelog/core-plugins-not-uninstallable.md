---
section: Fixes
---
- **Core plugins can no longer be uninstalled** - Every plugin under `plugins/` now counts as built-in (it ships with and updates with void-server), so the Plugin Manager no longer offers Uninstall for mud, discord, finetune or animation and the server refuses to uninstall or update any of them. Only plugins in `data/plugins/` can be uninstalled or updated. The stale hardcoded list (which named a wallet plugin that no longer exists) is gone.
- **Federation advertises the wallet again** - The `wallet` capability now follows the Wallet feature (Settings › Features) instead of looking for the removed wallet plugin directory.
- **Catalog installs fetch the latest release** - Installing a plugin from the catalog uses its latest GitHub release, falling back to the catalog's pinned version when the lookup fails.
