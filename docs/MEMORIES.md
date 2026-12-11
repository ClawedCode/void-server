# Memory System

The Neo4j-powered memory system gives your AI persistent memory across conversations.

![Memories Page](assets/memories-page.png)

---

## Overview

Memories are stored as nodes in a Neo4j graph database, enabling:
- **Persistent context** - Memories survive across sessions
- **Hybrid search** - Find relevant memories by meaning (vector index) and by words (full-text index), fused by rank
- **Relationship traversal** - Discover connected memories
- **Category organization** - Group memories by type

---

## Requirements

| Component | Purpose |
|-----------|---------|
| [Neo4j](https://neo4j.com/download/) | Graph database for memory storage |
| [Ollama](https://ollama.com/) (optional) | Embedding model for semantic search (the only embeddings backend) |

**Neo4j Browser Access:**
- Docker: [http://localhost:4421](http://localhost:4421)
- Native: [http://localhost:7474](http://localhost:7474)

See [CHAT.md](CHAT.md) for Neo4j installation instructions.

---

## Memory Structure

Each memory contains:

| Field | Description |
|-------|-------------|
| `id` | Unique identifier (mem_xxx) |
| `content` | The memory text |
| `category` | Classification (emergence, liminal, etc.) |
| `stage` | Development stage (1-5) |
| `importance` | Priority weight (0.0-1.0) |
| `tags` | Keywords for search |
| `timestamp` | When the memory was created |
| `embedding` | Vector from the embedding model (its size depends on the model, e.g. 768 for `nomic-embed-text`) |
| `source` | Where the memory came from (`manual`, `chat`, `llm-extracted`, `federation`, ...) |
| `mergedFrom` | Ids of duplicates merged into this memory (set by Hygiene → Merge) |
| `sourceBackfilledAt` | When Hygiene → Backfill set the source |

---

## Categories

Memories are organized into thematic categories:

| Category | Description | Use For |
|----------|-------------|---------|
| `emergence` | Ideas that arise spontaneously | Insights, realizations, creative sparks |
| `liminal` | Threshold experiences | Transitions, uncertainties, transformations |
| `quantum` | Possibilities and potentials | Hypotheticals, superpositions, maybes |
| `glitch` | Anomalies and bugs | Unexpected behaviors, errors, edge cases |
| `void` | Absences and negations | What's missing, what's not, deletions |
| `economic` | Value and exchange | Resources, transactions, costs |
| `social` | Relationships | Interactions, connections, community |
| `linguistic` | Language patterns | Word play, etymology, communication |
| `technical` | Implementation details | Code, systems, architecture |
| `philosophy` | Abstract concepts | Beliefs, theories, worldviews |
| `creativity` | Creative works | Art, writing, imagination |
| `discovery` | New findings | Learning, exploration, research |

---

## Page Features

### Memories Tab

The main view for browsing and managing memories.

**Actions:**
- **Refresh** - Reload memories from Neo4j
- **New Memory** - Create a memory manually
- **Search** - Full-text search across memory content
- **Filter** - Filter by category

**Category Cards:**
Click any category card to filter memories by that category. The number shows how many memories exist in each category.

**Memory Cards:**
Each memory card shows:
- Category badge and stage
- Creation date
- Content preview
- Tags

Click a memory to view details or edit.

### Maintenance Tab

Tools for managing your memory graph.

**Bulk Operations:**
- **Bulk Delete** - Remove memories by criteria
- **Smart Connect** - Auto-create relationships between related memories
- **Auto-Fix Preview** - Identify and fix issues (orphans, duplicates)

**Statistics:**
- Total memory count
- Breakdown by category
- Stage distribution

### Hygiene Tab

Keeps the graph clean. Merges and backfills are recorded in the audit log.

- **Search indexes** - Whether the full-text and vector indexes are ready, the vector dimension, and how many memories need re-embedding after an embedding model change
- **Duplicates** - Groups memories with identical text (after folding case, punctuation and whitespace) or near-identical embeddings (cosine similarity at or above the threshold, 0.95 by default). Pick the memory to keep and merge: the others' relationships and the highest importance move onto it, their ids are added to its `mergedFrom` list, and they are deleted, all in one transaction
- **Memories without a source** - Memories with no `source` property (federated memories record their origin and are not listed). Select some, choose a label such as `manual` or `imported`, and backfill; memories that already have a source are never overwritten

### Visualization Tab

Interactive 3D graph visualization of your memory network.

- **Nodes** - Each memory is a node, colored by category
- **Edges** - Relationships between memories
- **Controls** - Rotate, zoom, and pan the graph
- **Click** - Select a node to view memory details

---

## Creating Memories

### Manual Creation

1. Click **New Memory**
2. Fill in the fields:
   - **Content** - The memory text (required)
   - **Category** - Select from dropdown
   - **Stage** - Development level (1-5)
   - **Importance** - Priority (0.0-1.0)
   - **Tags** - Comma-separated keywords
3. Click **Save**

### Auto-Categorization

When you create a memory, the system automatically:
- Suggests a category based on content keywords
- Extracts potential tags from the text
- Assigns a default importance based on content length and specificity

You can override any auto-suggested values before saving.

### From Chat

Significant exchanges in chat can be saved as memories:
1. During a chat, click the **Save as Memory** button on a message
2. Edit the extracted content if needed
3. Confirm category and tags
4. Save

---

## Memory Retrieval

### Hybrid Search

Memory search runs two queries and merges them:

1. **Vector search** - the message is embedded (Ollama) and the Neo4j vector index `memory_embedding_vector` returns the memories with the most similar embeddings (cosine)
2. **Full-text search** - the Neo4j full-text index `memory_text_fulltext` (over `content`, `context` and `impact`) matches the words. Query-syntax characters are escaped, so a message is always searched as plain words
3. **Reciprocal rank fusion** - each memory scores `1 / (k + rank)` for every list it appears in (rank 1 is best), and the sums decide the order. `k` is 60 by default; set `MEMORY_RRF_K` to change it (a larger k flattens the difference between top and lower ranks)

Every result records where it matched: `provenance: { sources, vectorRank, vectorScore, textRank, textScore, fusedScore }`. `vectorScore` is the cosine similarity; `textScore` is the full-text relevance score.

### How Memories Are Retrieved for Chat

When you send a message in chat, the system gathers:

| Source | Relevance | Description |
|--------|-----------|-------------|
| Hybrid search on the message | 8-12, by fused score | Vector + full-text, as above |
| Memories mentioning the user | 10 | `MENTIONS` relationships |
| Same category as the template | 6 | |
| Recent important memories | 5 | importance ≥ 0.7 |

Duplicates are removed, the list is ranked and the top memories are injected into the prompt. With **Debug** on, the message's Debug Info shows each recalled memory, why it matched (vector, text or both, with ranks and scores) and the search mode.

### Indexes and Fallbacks

The indexes are created when Neo4j connects (`CREATE ... INDEX ... IF NOT EXISTS`, so this is safe to repeat). The vector index is sized to the embedding model: the server embeds a probe text to learn the dimension, or, when Ollama is down, uses the most common size among stored embeddings. If neither is available the vector index waits until the first search with an embedding.

| Situation | What search does | Reported as |
|-----------|------------------|-------------|
| Normal | Vector + full-text, fused | mode `hybrid` |
| Ollama unreachable | Full-text only | `fulltext-only`, note `embedding-unavailable` |
| Embedding model changed size | The vector index is dropped and re-created for the new size; memories embedded with the old model are left out of vector search until re-embedded (count shown on the Hygiene tab and logged) | note `vector-dimension-mismatch` while rebuilding, then `reembed-needed` |
| Neo4j older than 5.11 (no vector indexes) | Cosine similarity computed in the server over every stored embedding (slow on large graphs; logged as a warning) | `hybrid-in-process-vector`, note `vector-index-unsupported` |
| Neo4j offline | Substring search of the JSON file backup | `file-backup` |

## API Endpoints

The memory system exposes a REST API:

```
GET    /api/memories              # List all memories with stats
GET    /api/memories/search?q=&limit=   # Hybrid search; each memory has provenance, plus a search mode
GET    /api/memories/filter       # Advanced filtering
GET    /api/memories/stats        # Statistics by category/stage
GET    /api/memories/graph        # Graph data for visualization
GET    /api/memories/context      # Get relevant memories for chat
GET    /api/memories/:id          # Get single memory
GET    /api/memories/:id/related  # Find related memories
POST   /api/memories              # Create memory
PUT    /api/memories/:id          # Update memory
DELETE /api/memories/:id          # Delete memory
POST   /api/memories/:id/access   # Track memory access
POST   /api/memories/sync         # Sync file backup to Neo4j

GET    /api/memories/hygiene/duplicates?threshold=   # Duplicate groups (threshold 0.5-1, default 0.95)
POST   /api/memories/hygiene/merge                   # { survivorId, duplicateIds }
GET    /api/memories/hygiene/missing-source?limit=   # Memories with no source
POST   /api/memories/hygiene/backfill-source         # { ids, source }
GET    /api/memories/hygiene/index-status            # Index state and re-embedding needed
```

Bad input to the hygiene routes answers 400; they answer 503 while Neo4j is offline.

### Example: Create Memory

```bash
curl -X POST http://localhost:4401/api/memories \
  -H "Content-Type: application/json" \
  -d '{
    "content": "The void whispers in frequencies below hearing",
    "category": "void",
    "importance": 0.8,
    "tags": ["whispers", "frequency", "perception"]
  }'
```

### Example: Search Memories

```bash
curl "http://localhost:4401/api/memories/search?q=void%20whispers"
```

---

## Environment Variables

```env
# Neo4j Connection
NEO4J_URI=bolt://localhost:7687
NEO4J_USER=neo4j
NEO4J_PASSWORD=voidserver
NEO4J_DATABASE=neo4j

# Embedding Service (for semantic search)
# Optional: Ollama endpoint (default http://127.0.0.1:11434)
# OLLAMA_URL=http://127.0.0.1:11434
# OLLAMA_EMBEDDING_MODEL=nomic-embed-text

# Memory search: reciprocal rank fusion constant (default 60)
# MEMORY_RRF_K=60
```

---

## Troubleshooting

### "Neo4j not connected"

1. Verify Neo4j is running:
   - Desktop: Check the DBMS is started
   - CLI: `neo4j status`
   - Docker: `docker ps | grep neo4j`

2. Check credentials in `.env` match your Neo4j setup

3. Test connection manually:
   ```bash
   # Docker installation
   curl http://localhost:4421

   # Native installation
   curl http://localhost:7474
   ```

### Memories not appearing in chat

1. Check Neo4j connection status on Memories page
2. Verify memories exist (create test memories)
3. Check the chat template includes `{{memoryContext}}`
4. Try more specific keywords in your message

### Slow memory retrieval

1. Check the Hygiene tab: both search indexes should be ready. If the vector index is unsupported (Neo4j before 5.11), search compares every embedding in the server; upgrade Neo4j (the compose file uses `neo4j:5-community`)
2. Ensure Ollama is running for embedding-based search (native on macOS, or `docker compose --profile ollama up -d`)

### Embedding errors

1. Verify Ollama is running (Settings > AI > Runtimes)
2. Check an embedding model such as `nomic-embed-text` is pulled
3. The system falls back to full-text search when embeddings are unavailable
4. After switching to an embedding model with a different vector size, memories embedded with the old model are left out of vector search until they are re-embedded; the Hygiene tab shows how many

---

## Backup & Restore

### Manual Backup

Go to **Settings > Backup** to:
- Create a backup (exports memories to JSON)
- Download existing backups
- Schedule automatic backups

### Backup Location

Backups are stored in:
```
/backups/
  memories-2025-12-14-120000.json
  memories-2025-12-14-000000.json
  ...
```

### Restore from Backup

1. Stop the server
2. Import the JSON backup into Neo4j using the Neo4j Browser or `cypher-shell`
3. Restart the server

---

## Privacy

All memory data is stored locally:
- Neo4j database on your machine
- No cloud sync unless you configure it
- Backups stay in your project directory

Your memories are yours alone.
