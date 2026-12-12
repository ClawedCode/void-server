---
section: Fixes
---
- **Neo4j connections no longer leak while the database is down** - The Neo4j service keeps at most one driver, concurrent callers share one connection attempt, a failed attempt closes its driver, and while Neo4j is down availability checks reuse the last failure for a few seconds instead of opening a new driver on every call. A query that hits a dead connection now marks the memory system unavailable (so fallbacks and System Health report it honestly), and it reconnects on its own when Neo4j returns. The unused `transaction()` helper, which never rolled back or closed its session, is removed.
