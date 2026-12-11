---
section: Added
---
- **Memory hygiene** - A Hygiene tab on the Memories page finds near-duplicate memories (identical normalised text, or embeddings above a similarity threshold via the vector index) and merges a group into the memory you keep: relationships and the highest importance move onto it, merged ids are recorded in `mergedFrom`, and the rest are deleted in one transaction. It also lists memories with no source and backfills a source label you choose on the selected ones. Routes: `GET /api/memories/hygiene/duplicates`, `POST /api/memories/hygiene/merge`, `GET /api/memories/hygiene/missing-source`, `POST /api/memories/hygiene/backfill-source` and `GET /api/memories/hygiene/index-status`; merges and backfills are audited (`memory.merge`, `memory.source.backfill`)
