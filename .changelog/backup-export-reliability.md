---
section: Fixes
---
- **Neo4j backups fail loudly and export the whole graph** - A failed read during a Neo4j export now fails the backup (and skips pruning older archives) instead of saving an empty "successful" one. A backup that throws no longer leaves snapshots, restores and deletes answering 409 until restart, and a second backup or restore started while one runs is refused with 409. Exports now include federation peers, contributors, voters, memory sync state and the `TRUSTS`, `SHARED`, `VOTED` and `CITES` relationships; exports from earlier versions still restore. Backups use the shared Neo4j connection instead of opening their own.
