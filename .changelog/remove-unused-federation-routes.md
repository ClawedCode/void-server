---
section: Removed
---
- **Unused federation routes** - `POST /api/federation/peers/neo4j/health-check`, `POST /api/federation/peers/neo4j/cleanup` and `POST /api/federation/token-gate/clear-cache` are gone: nothing in the app, plugins, scripts or docs called them. The duplicate cleanup still runs when the peer service starts and the peer health checks on their schedule, and `POST /api/federation/peers/neo4j/sync` still reconciles the Neo4j peer copy on request
