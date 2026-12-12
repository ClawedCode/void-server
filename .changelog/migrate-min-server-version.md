---
section: Fixes
---
- **`npm run migrations` respects `minServerVersion`** - Data migrations are no longer run for a plugin that needs a newer void-server than the one installed (the server would refuse to load it); it is skipped with a log line
