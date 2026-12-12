---
section: Changed
---
- **One request log line per API write** - `server/middleware/request-log.js` logs every write to `/api/*` and `/wallet/*` once it is answered, as `✅ POST /api/backup/run 200 1204ms` (`⚠️` for a 4xx, `❌` for a 5xx), with the path only (never the query string, body or headers) and scrubbed of secret shapes. The 174 hand-written `📋 GET /api/...` lines in the memories, federation, backup, browsers, wallet, jobs, queues, features, memory inbox and hygiene routes are gone, and so are their echoes of search text and chat messages. Reads are not logged, nor are browser error reports, walkthrough progress and MCP tool calls, so the live server log is quieter than before: loading eight common pages wrote 64 lines and now writes 23, all of them one-time start-up messages.
