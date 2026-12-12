---
section: Changed
---
- **Dead service code removed** - Deleted service functions nothing called (unused chat-tree, Neo4j, peer, signing, IPFS, audio, mood, embedding, Ollama and endpoint-validation helpers), stopped exporting about 40 helpers that are used only inside their own file, and removed the unused e2e Neo4j mock. No behaviour change.
- **Memory API answers 503 when Neo4j is down** - Listing, reading, searching and related-memory calls no longer fall back to a `memories.json` file nothing writes anymore: they answer 503 like creating a memory does, and the Memories tab shows its load error (the server message) instead of an empty list. `POST /api/memories/sync` still imports a leftover `memories.json` from an older install.
