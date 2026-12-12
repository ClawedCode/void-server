---
section: Removed
---
- **`scripts/migrate-data.js` is gone** - The pre-v0.8 all-in-one data move is done at startup by the core migrations. The one move it alone made, `config/ai-providers.json` to `data/ai-providers.json` (the only path the server reads), is now core migration `010`: it runs once at startup, keeps an existing `data/ai-providers.json`, and keeps the old file as `config/ai-providers.migrated.json`.
