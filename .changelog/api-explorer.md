---
section: Added
---
- **API explorer** - Settings › API lists every route the running server answers, core and plugin, read from its live router so it never drifts from the code: method, path, source, the access it needs (derived from the owner gate, `requireOwner` and the federation gates), its JSON body cap and the summary from the route file's header comment. Search and filter by source, method and access; each route has a copyable curl example that uses a `$VOID_OWNER_KEY` placeholder, never the real key. The same graph is served at `GET /api/system/routes` and as an OpenAPI 3.1 document at `GET /api/system/openapi.json` (both owner-only). A unit test boots the server and fails when a route file's header comment names a route that does not exist. See docs/API.md.
