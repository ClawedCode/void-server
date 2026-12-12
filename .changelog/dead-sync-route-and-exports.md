---
section: Removed
---
- **Dead memory sync route, HTTP client doc and unused exports** - Removed `POST /api/memories/sync` (it imported a `memories.json` that nothing has written for a long time), the unlinked `docs/HTTP-CLIENT.md` (its still-true parts moved to the shared helpers table in `docs/STYLE-GUIDE.md`), the unused `postJson` helper in `server/lib/http-client.js`, and about twenty server exports and functions with no caller.
