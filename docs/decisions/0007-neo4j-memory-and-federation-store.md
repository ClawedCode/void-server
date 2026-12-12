# 0007. Neo4j is the memory and federation store

**Status:** Accepted

## Context

Memories are a graph: memories link to each other, to people and to the peers they came from, and federation needs peer relationships and trust queries. Federation could have added a second store for peers, or kept memories in files.

## Decision

- Neo4j is the only memory store (`server/services/memory-service.js`; there is no file fallback). Hybrid search fuses its vector index and full-text index (`server/services/memory-search.js`).
- Federation keeps peers, trust relationships and trust scores in the same database (`server/services/federation/peer-service.js`).
- Neo4j runs in Docker ([0001](0001-native-server-docker-infrastructure.md)); its exports and backups go to `data/backups/neo4j/`.

## Consequences

- One database to run, back up and restore; graph traversal is available for relationship and trust-graph queries.
- Without Neo4j, memory calls answer 503 (`Neo4j is not connected: ...`) instead of returning empty data; pages show the error with a retry ([UX.md](../UX.md)), and `npm run doctor` and System Health report the connection.
- Tests never touch a real graph: unit tests use a fake driver and the E2E suite only the throwaway test instance (`scripts/lib/test-neo4j-guard.js`).

Sources: `PLAN.md` (former "Why Neo4j for Federation?"), [MEMORIES.md](../MEMORIES.md), [TESTING.md](../TESTING.md#neo4j-test-guard).
