---
section: Fixes
---
- **Memories saved without an embedding are found by vector search again** - A memory saved while the embedding model was down had no vector and stayed out of vector search for good. The Hygiene tab now counts these with the memories a model change left behind, and Re-embed embeds them. Memories with no text are not counted
- **Memory responses no longer carry embedding vectors** - The list, filter, get, related, create, update, search and maintenance responses under `/api/memories` leave out each memory's `embedding`, which made them much larger. The vector stays in the graph: editing a memory keeps it, a vector in an update body is ignored, and backups, federation sharing and the MCP tools are unchanged
- **The memory graph is bounded** - `GET /api/memories/graph` now returns the 2,000 most recent memories with only the fields the Visualization tab shows, not every full node, and sets `truncated` when there are more. The tab shows a notice when it does. User names, mention counts and relationship counts in the graph now display correctly. The maintenance summary counts in the graph instead of loading up to 10,000 memories
