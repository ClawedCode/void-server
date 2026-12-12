---
section: CI and tooling
---
- **Wallet e2e scenarios run nightly** - The wallet feature no longer looks for a removed wallet plugin and only its two UI scenarios are tagged `@ui`, so its 13 API scenarios now run in the nightly API profile
- **Leak check scans every plugin** - `scripts/leak-check.js` scans all of `plugins/` instead of a hand-kept list that missed the ascii and verify plugins
- **Orphaned scripts removed** - Deleted `scripts/migrate-chats.js` (covered by core migration 003) and the unused `scripts/test-browser-download.js`; dropped an unused `loadPluginManifest` re-export from `server/plugin-loader.js`
