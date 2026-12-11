---
section: Changed
---
- **Shared server helpers** - new `server/lib` helpers replace hand-rolled copies: in-flight coalescing (`coalesce.js`), a TTL cache with shared loads (`ttl-cache.js`), an async listener guard (`safe-listener.js`), limit/offset parsing (`pagination.js`) and parsing JSON out of a model reply (`fenced-json.js`, now shared by plugin AI calls and staged prompts). See "Shared server helpers" in docs/STYLE-GUIDE.md
- **Request ids** - every response carries an `X-Request-Id` header (a safe incoming one is kept), and route error log lines name it, so a failed request in the browser can be found in the server log
- **Fewer duplicate background calls** - concurrent System Health checks share one probe run, concurrent software status requests share one version check, and concurrent token-gate balance lookups share one RPC call (the balance cache is now capped at 1000 wallets)
- **`GET /api/notifications` adds `hasMore`** to its `{ items, total, limit, offset }` page
- **Model JSON replies wrapped in prose are accepted** - plugin `ai.generate(..., { json: true })` and `json` prompt stages now find the JSON when the model adds a sentence or a fenced block around it, instead of failing (a 502, or a stage retry)
