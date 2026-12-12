---
section: Changed
---
- **One version comparer, one capped body reader, one Neo4j number helper** - Update checks, plugin update checks and `minServerVersion` now share one comparer that ranks a prerelease below its release (`1.2.0-beta.1` is older than `1.2.0`). The capped response reader and JSON parser live in `server/lib/http-client.js`, and Neo4j integer conversion in `server/lib/neo4j-number.js`.
