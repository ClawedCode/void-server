---
section: Fixes
---
- **Complete memory filter results** - `GET /api/memories/filter` runs every filter (category, stage, tags, minimum importance and the new `scope`) in the Neo4j query instead of filtering a capped page afterwards, so results are no longer silently incomplete, and `stage=0` now filters. It pages with `limit` (default 50, at most 500) and `offset`, accepts `sort`/`order`, and adds `total`, `limit`, `offset` and `hasMore` to the response; a malformed filter answers 400
