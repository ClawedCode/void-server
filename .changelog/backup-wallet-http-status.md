---
section: Fixes
---
- **Backup and wallet failures answer with a real HTTP status** - the backup and wallet APIs answered most failures with HTTP 200 and `{ success: false }`, so the request log counted them as successes. They now answer 404 for an unknown wallet, address or backup file, 400 for an invalid seed phrase, 409 when the addresses already exist, 503 when Neo4j is down or Jupiter is not configured, 502 when Jupiter or the Solana RPC refuses a swap and 500 for a failed backup. The Backup and Wallet pages show the same messages as before. A restore that ran but could not restore every item still answers 200 with its errors
- **Backup health check reports failed queries and counts relationships once** - a count query that failed showed as 0 on a healthy-looking card; the check is now marked unhealthy with the query's error. The relationship count used an undirected match that counted each relationship twice
