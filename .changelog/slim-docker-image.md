---
section: Fixes
---
- **Docker image boots out of degraded mode** - The image now ships `scripts/migrate.js` and `scripts/migrations/` (and the MCP stdio entry point), so the core data migrations that run at startup succeed instead of leaving the server in degraded mode with data APIs answering 503
- **Slimmer Docker image and build context** - `.dockerignore` patterns now apply at every depth, so server and plugin test files and plugin screenshots no longer ship, and stale entries are gone; the client's lint/format tooling (ESLint, Prettier, type packages) is dropped from the image while Vite and Tailwind stay for the in-container plugin rebuild
