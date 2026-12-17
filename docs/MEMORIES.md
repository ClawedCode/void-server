# Memory System

The Neo4j-powered memory system gives your AI persistent memory across conversations.

![Memories Page](assets/memories-page.png)

---

## Overview

Memories are stored as nodes in a Neo4j graph database, enabling:
- **Persistent context** - Memories survive across sessions
- **Hybrid search** - Find relevant memories by meaning (vector index), by words (full-text index) and by their links to those (graph), fused by rank
- **Relationship traversal** - Discover connected memories
- **Explainable recall** - Every recalled memory says which signals found it and how its relevance was scored; chat replies cite the memories they drew on
- **Entities, supersession and timelines** - Memories link to the people, projects and places they name; a newer memory can supersede an older one without either being deleted; "when did I learn X?" has an answer ([Entities, links and timelines](#entities-links-and-timelines))
- **Category organization** - Group memories by type

---

## Requirements

| Component | Purpose |
|-----------|---------|
| [Neo4j](https://neo4j.com/download/) | Graph database for memory storage |
| [Ollama](https://ollama.com/) (optional) | Embedding model for semantic search (the only embeddings backend) |

**Neo4j Browser Access:** [http://localhost:7474](http://localhost:7474)

`docker compose up -d` (run by the setup script) starts Neo4j; see [CHAT.md](CHAT.md#step-2-start-neo4j-optional-but-recommended).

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
| `timestamp` | When the memory was created. A memory from someone else keeps the date its sender gave it |
| `receivedAt` | When this server wrote the memory (set on create, never by an update). For a memory from someone else this, not `timestamp`, says when it was learned here; memories written before it was recorded have none |
| `embedding` | Vector from the embedding model (its size depends on the model, e.g. 768 for `nomic-embed-text`, or the shorter size chosen for it). Kept in the graph and the backups; API responses leave it out |
| `embeddingModel` | The model that made `embedding` (its name without Ollama's `:latest` tag), so a switch to another model is noticed even when the vector size stays the same ([Embedding models](#embedding-models)). Set by the server, never by an update |
| `source` | Where the memory came from (`manual`, `chat`, `llm-extracted`, `federation`, `marketplace`, `record`, `web`, `calendar`, `calendar-import`, `plugin:<name>`, ...). `federation`, `marketplace`, `record`, `web` and `calendar-import` mark a memory from someone else: see [Memories from someone else](#memories-from-someone-else) |
| `scope` | Where it is recalled: `shared` (default) or `space:<id>` / `person:<id>` / `plugin:<name>`; see [Scopes](#scopes). A memory without the property counts as `shared` |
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

### Inbox Tab

Memories the server did not get from you wait here for review; see [Memory Inbox](#memory-inbox). Below them, the **Graph review** lists what the local model proposes about the graph: new entities, links and contradictions ([Graph review](#graph-review)). The tab's badge counts both, updated live.

### History Tab

- **When did I learn…** - Type a topic: the memories about it in the order they were recorded, with when it was first and most recently recorded, and which memories a newer one superseded ([Timelines](#timelines))
- **Entities** - The people, projects, places and ideas your memories name, with how many memories name each. Pick one for its timeline; rename it, give it other names, unlink a memory (kept as history, with **Link again**) or delete the entity (no memory changes). **Add entity** creates one and links every memory that names it

### Hygiene Tab

Keeps the graph clean. Merges and backfills are recorded in the audit log.

- **Search indexes** - Whether the full-text and vector indexes are ready, the vector dimension, the embedding model, and how many memories need re-embedding and why: embedded by another model (named, even at the same vector size), at another size, or saved with no embedding (while the model was down, or by a bulk approval still being embedded)
- **Re-embed** - Shown when memories need re-embedding: embeds them with the current model, 32 at a time, records the model on each, with a progress bar (live over the socket) and a Cancel button. Each memory is saved with a whole vector of the right size or not at all, so stopping, a failure or a restart never leaves a memory half-done; the next run carries on with the memories still to do. A batch the model does not answer stops the run (the model is down); a single memory the model refuses (the rest of its batch is retried one by one) is counted as "could not embed" and tried again by the next run. A switch to another model or size during a run stops it, so no vector is recorded under the wrong model. If the embedding model is not reachable it says so and changes nothing. Only one run at a time
- **Duplicates** - Groups memories with identical text (after folding case, punctuation and whitespace) or near-identical embeddings (cosine similarity at or above the threshold, 0.95 by default). Only embeddings of the current model are compared; memories left to re-embed are matched by text only, and the scan notes `reembed-needed`. Pick the memory to keep and merge: the others' relationships and the highest importance move onto it, their ids are added to its `mergedFrom` list, and they are deleted, all in one transaction. Links that meet on the same neighbour become one, live if any of them was live (a link you revoked never revokes a live one by being moved). A merge that would make a supersession loop is refused (409) and changes nothing
- **Links and contradictions** - The local model that reads memories for links and contradictions (chosen automatically or picked here, with its tier), **Analyse memories saved from chat** (on by default) with counts of what was analysed, proposed and failed, and **Scan for contradictions** over the whole graph with a progress bar and Cancel ([Finding links and contradictions](#finding-links-and-contradictions))
- **Memories without a source** - Memories with no `source` property (federated memories record their origin and are not listed). Select some, choose a label such as `manual` or `imported`, and backfill; memories that already have a source are never overwritten, and `record` is refused (400): only importing a record sets it

**Scope filter:** the Memories tab has a scope selector (all scopes, shared, or each space and person in use with its count), and the edit dialog has a Scope field. Searching with a scope selected searches shared memories plus that scope.

### Visualization Tab

Three views of the memory graph, on the **Graph**, **Timeline** and **Clusters** sub-tabs. All of it is computed on this server and in the browser: nothing leaves the machine.

**Graph** - an interactive 3D explorer of the newest memories (2,000 by default; **Load 5,000** or the Memories selector raises it to 5,000, the most the route serves). When there are more, a bar above the graph says how many it shows of how many, and opens the overview.

- **Overview** - every memory, however many, grouped **by category** or **by period** (months, or years once there are more than 120 months): one sphere per group, sized by how many memories it holds, with lines for the live relationships between groups (links you revoked are left out). Selecting a group (in the scene or the list beside it) shows its size, dates, relationships within it and the groups it relates to most; **Open** loads that group into the explorer: all of its memories, or its newest 5,000. The bar then names the open group (**All memories** goes back), and the clusters cover that group too. A bucket on the Timeline opens the same way (**Open these memories in the graph**), so any week or month of a large graph can be explored. The 120 largest categories are drawn; smaller ones, and categories over 1,000 characters, are counted below the overview. Dates are UTC everywhere (overview periods, the timeline, opened periods and the memory list's `from`/`to`), so a memory falls in the same month in each; a timestamp that cannot be read (a string with an offset or a typo, from an old graph or a restored backup) is in no period and no date filter, and the overview counts such memories. The last month or year of 9999 opens without an end date. A group that fails to open says why and offers **All memories**; only a group that opened is remembered for the session. The overview's links between groups are counted again only when a group's size or dates, the number of live or revoked relationships, or the latest revocation change.

- **Nodes** - Spheres are memories, sized by importance; cubes are users; diamonds are entities (the people, projects and places memories name, [Entities, links and timelines](#entities-links-and-timelines)). A memory that a newer one supersedes is dimmed: kept, but no longer current.
- **Lines** - Each kind of link has its own theme color, with a legend under the graph: plain relations (muted), **supports / elaborates**, **supersedes** (fading from the newer memory toward the older), **contradicts**, user mentions and entity mentions. Links you revoked are hidden, and do not pull the layout; a memory counts as superseded only by a live link from a memory that is not a withdrawn import, as in recall; **revoked links** under the graph shows them, faded. All memories are one instanced mesh and all edges one line buffer, so thousands of nodes stay smooth; the force layout runs in a Web Worker (repulsion only between nearby nodes, through a spatial hash) and the graph settles in a few seconds while you watch.
- **Layout** - **Free** (relationships pull memories together), **By category**, or **By topic** (each group pulled toward its own anchor, labelled in the scene). Filters never re-run the layout: switching a category off only hides its nodes.
- **Color** - by **Category**, **Topic** (the topic clusters below), or **Age** (from the text-tertiary theme color for the oldest to the primary color for the newest).
- **Filter** - text, tag, category, username or entity name; the chips under the graph switch categories, users and entities on and off, with shown/total counts.
- **Entities** - lists the entities memories name, most named first (the graph holds the 500 most named; a note says how many more there are). An entity or user named only by links you revoked is left out until **revoked links** shows them. Choosing one (or **Show only the memories that name it** on a selected entity) narrows the graph to that entity and the memories that name it; **Clear** shows the whole graph again. The other filters still apply.
- **Time** - the slider shows the graph as it stood on a date; **Play** sweeps from the first memory to the newest, so you watch the graph grow.
- **Select** - a node shows its details (category, stage, importance, date, tags, whether it is published, an imported record, withdrawn, superseded, or has duplicates merged into it) and highlights its neighbours; **Focus** flies the camera to it. Click empty space to clear.
- **Relationship path** - pick two memories (type part of their text, or use **Path from here** / **Path to here** on a selected node) and **Find path**: the shortest chain of `RELATES_TO` relationships and shared `MENTIONS` between them, at most 2 to 8 steps (6 by default). The path is drawn as a thick line in the graph, the camera flies to it, and the panel lists each memory and step (a step through a user reads "mentions" / "is mentioned by"). When there is no path within the limit it says so, and shows how similar the two memories' embeddings are, since two memories can be close in meaning without a link. Memories on the path that are older than the graph holds are listed but not drawn.
- **Users** - lists the users memories mention, most mentioned first; choosing one flies to it.

**Timeline** - how the whole graph grew and changed, over every memory (not only the newest).

- Memories created per day, week, month or year (**Auto** picks days for up to about three months, weeks up to two years, then months; at most 400 buckets), stacked by category, with the running total as a line.
- Markers under the bars count the changes in each bucket: **published** records, **patches** (each one supersedes the version before it), **withdrawals**, **notes** and Hygiene **merges** (the latest merge into each memory). Record changes are the records held for each published record ([Publishing a record](#publishing-a-record)) as its history accepts them: the patches and the withdrawal of the record's author (a patch signed after the withdrawal changes nothing and is left out), and notes from anyone, each labelled with its signer. A patch or withdrawal someone else signed is held but never shown. Each is dated when it reached this server; the current version is marked current, earlier ones superseded. Nothing is removed by any of these: the full history stays.
- Click or tap the chart (or use the arrow keys, or the previous/next buttons) to select a bucket: it lists the memories created in it (`GET /api/memories?from=&to=`) and its changes, each with **History** for a published record, and **Open these memories in the graph** opens the bucket in the explorer. **Zoom in** narrows the chart to the selected bucket at a finer scale; **Zoom out** goes back.
- **Latest changes** lists the newest 20 changes; the route returns at most 200.

**Clusters** - the memories the graph holds (of the open group, when one is open), grouped two ways.

- **Topics** - k-means over the memories' embeddings (cosine, a fixed seed so the same graph gives the same topics), computed on this server: **Auto** picks about √(n/2) topics, at most 12, or choose 4 to 24. Each topic is named by the tags that set it apart from the rest (or, when its memories have no telling tags, the words), and shows its size, its cohesion (mean cosine similarity of its memories to its centre), its category mix and the three memories nearest its centre. Vectors from two models do not compare, so only memories embedded by the most common model (and size) count; memories without an embedding, or embedded by another model, are left out and counted (run Hygiene → Re-embed). **Show in graph** switches the Graph to that grouping and flies to the topic.
- **Categories** - each category's size, most used tags and a few memories, with **Show in graph**.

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

Memory search runs two queries, follows the graph from the best of their results, and merges three ranked lists:

1. **Vector search** - the message is embedded (Ollama) and the Neo4j vector index `memory_embedding_vector` returns the memories with the most similar embeddings (cosine)
2. **Full-text search** - the Neo4j full-text index `memory_text_fulltext` (over `content`, `context` and `impact`) matches the words. Query-syntax characters are escaped, so a message is always searched as plain words
3. **Graph** - the best results of the first two (5 by default) are followed one step (or two) along `RELATES_TO`, `CITES`, `SUPERSEDES` and `CONTRADICTS` relationships, in either direction, leaving out links you revoked. Each linked memory scores the seed's share of the best fused score times the path's edge scores (a `RELATES_TO` edge's own `score`, 0.5 when it has none; 1 for `CITES` and `SUPERSEDES`; 0.5 for `CONTRADICTS`; a two-step path multiplies both). A match on an old understanding so brings in the memory that superseded it, and they are ranked by that score. Each step keeps only the 20 best neighbours of a seed (several links to one memory count once, by the best) and a second step starts from those alone, so a memory with thousands of links costs one pass over them, not one per pair. A memory can come in through the graph alone, even when neither index found it. Every memory on a path must pass the same scope and withdrawn filters as a result, so a memory recall would leave out never links two others
4. **Weighted reciprocal rank fusion** - each memory scores `weight / (k + rank)` for every list it appears in (rank 1 is best), and the sums decide the order. Vector and text weigh 1; the graph list weighs 0.5 by default, so a memory linked to the best result ranks below one an index found directly. `k` is 60 by default; set `MEMORY_RRF_K` to change it (a larger k flattens the difference between top and lower ranks)

Every result records where it matched: `provenance: { sources, vectorRank, vectorScore, textRank, textScore, graphRank, graphScore, graphVia, fusedScore }`. `vectorScore` is the cosine similarity; `textScore` is the full-text relevance score; `graphVia` is `{ id, hops, relations }`, the seed the memory was reached from and the relationship types along the way. The search also reports its `weights` and `graph: { hops, seeds, neighbours }` (null with the graph off). The Memories page search shows these as badges under each result (hover the graph badge for the link).

### How Memories Are Retrieved for Chat

When you send a message in chat, the system gathers:

| Source | Match | Description |
|--------|-------|-------------|
| Hybrid search on the message | 0.67-1, by fused score | Vector + full-text + graph, as above |
| Memories mentioning the user | 0.83 | `MENTIONS` relationships |
| Same category as the template | 0.5 | |
| Recent important memories | 0.42 | importance ≥ 0.7 |

Duplicates are removed and each memory gets a **relevance score** from 0 to 1: its match, less what recency decay takes. A memory a newer one [supersedes](#supersession-and-contradictions) (counting only newer memories recall could show: in the active scopes and not withdrawn imports) keeps half its score (`scoring.superseded: 0.5`) and its line in the prompt ends with `(superseded on DATE by newer understanding)`: it is still there to show how the understanding changed, below a current memory of the same match. Each line carries the day it was recorded, so the model can answer questions about when.

**Recency decay.** `recency = 0.5 ^ (age in days / half-life)` (1 today, 0.5 one half-life ago; the half-life is 180 days by default) and `score = match × (1 − strength × (1 − recency) × (1 − importance))`. Importance shields a memory from decay: a memory of importance 1 never fades, and one of importance 0 loses at most `strength` (0.3 by default) of its match, however old. Nothing is ever dropped for being old, only outranked by a fresher memory of the same match and importance. A memory without a readable timestamp does not decay. Each memory carries the parts as `scoring: { match, importance, ageDays, recency, decay }`.

**Context budget.** Chat sends as many of the best memories as fit a token budget (1200 tokens by default, estimated as characters / 4; the headings, the untrusted-data wrapper and the citation line are paid for first, then each memory's line) instead of a fixed count. It searches for twice the count cap, then takes memories best first; a memory whose line does not fit is skipped and a shorter one below it can still go in. It stops at the count cap (12 by default) and leaves out memories scoring under a share of the best one (0.4 by default), so a weak match does not fill the prompt just because there is room. With conversation folding on, the budget grows while the history is short: half the room the history leaves in its own budget, up to the base budget again, is lent to memories (a new chat has up to 2400 tokens of memories by default). `GET /api/memories/context` and the MCP recall tool return a fixed `limit` instead.

With **Debug** on, the message's Debug Info shows each recalled memory, its label, why it matched (vector, text, graph, with ranks and scores), how its relevance was scored, its tokens, the search mode and the budget (used, base and borrowed, and what was left out: over budget, over the count cap, or below the relevance floor).

### Citations

The memories sent with a chat message are labelled in the prompt (your own first, then those shared by others, in score order). Each label is the memory's ref, `M1`, `M2`, ..., with a tag drawn at random for that message, such as `[M1-k3f9]`. A line after them asks the model to put a label in square brackets after a sentence that uses that memory, for example `[M1-k3f9]` or `[M1-k3f9, M3-k3f9]`. The reply is stored as the model wrote it.

Only labels with the message's own tag count. A memory's text cannot forge a citation: it cannot know the tag, and label-like brackets in memory text (`[M2]`, `[P1]`) are shown to the model as `(M2]`, `(P1]`. Plugin context blocks are labelled the same way with `P` refs and the same tag ([CHAT.md](CHAT.md#plugin-context)).

The assistant message then keeps `citations`, one entry per memory that was in the prompt:

```json
{
  "ref": "M1",
  "label": "M1-k3f9",
  "memoryId": "mem_042",
  "cited": true,
  "spans": [[14, 23]],
  "preview": "The void hums below hearing",
  "category": "void",
  "source": "manual",
  "scope": "shared",
  "untrusted": false,
  "relevanceScore": 0.91,
  "matchSource": "hybrid"
}
```

`spans` are `[start, end)` character offsets into the message's stored `content`, one per bracket that names the label (the whole bracket, so `[M1-k3f9, M3-k3f9]` gives M1 and M3 the same span). Any other label is ignored. `preview` is the memory's text (at most 280 characters) when the reply was written, so the chat still shows what the reply drew on after the memory is edited, superseded or deleted: that snapshot stays in the chat's file (`data/chats/<id>/chat.json`, and the turn log) until the chat is deleted. Chats are owner-only and never federated, so a preview leaves the server only in a backup you make. In the reply itself each cited bracket is drawn as a chip naming its memories (`M1 · M3`, amber when one was shared by others); hover it for the memory's text, click it to open the list with those memories marked. Under each reply the chat shows **N memories in context · M cited**; open it for the list, cited first. The same list is in the turn log (`memory.json`, [DATA.md](DATA.md#chats)) and in the chat API's reply. With citations off, the prompt carries no labels and every memory is listed with `cited: false`. Messages from before citations have none.

Models do not always cite. A memory listed as in context but not cited may still have shaped the reply; a cited one was at least named by the model.

### Recall settings

**Memories › Settings › Recall** tunes all of this; a change applies to the next search or message. Stored in `data/memories/retrieval.json` ([DATA.md](DATA.md#memory-recall-settings-datamemoriesretrievaljson)).

| Setting | Default | Range | What it does |
|---------|---------|-------|--------------|
| `graph.enabled` | on | | Follow links from the best results |
| `graph.hops` | 1 | 1-2 | Steps along `RELATES_TO` / `CITES` |
| `graph.seeds` | 5 | 1-20 | Best first-pass results to follow |
| `graph.weight` | 0.5 | 0-2 | Weight of the graph list against a vector or text list (0 turns it off) |
| `recency.enabled` | on | | Apply recency decay |
| `recency.halfLifeDays` | 180 | 1-36500 | Age at which recency halves |
| `recency.weight` | 0.3 | 0-1 | The most of a score age can take (`strength` above) |
| `context.budgetTokens` | 1200 | 100-16000 | Chat's base memory budget |
| `context.maxMemories` | 12 | 1-50 | Memories per message at most |
| `context.minRelativeScore` | 0.4 | 0-1 | Share of the best score a memory needs |
| `citations.enabled` | on | | Label memories and ask the model to cite them |

### Indexes and Fallbacks

The indexes are created when Neo4j connects (`CREATE ... INDEX ... IF NOT EXISTS`, so this is safe to repeat). Besides the vector and full-text indexes there is a range index on `Memory.id` (`memory_id`), which the graph step starts its lookups from; it is not created when an index or uniqueness constraint on `Memory.id` already exists under another name. The vector index is sized to the embedding model: the server embeds a probe text to learn the dimension, or, when Ollama is down or does not answer the probe within 10 seconds, uses the most common size among stored embeddings. If neither is available the vector index waits until the first search with an embedding.

| Situation | What search does | Reported as |
|-----------|------------------|-------------|
| Normal | Vector + full-text, fused | mode `hybrid` |
| Ollama unreachable, or the query embedding fails or takes longer than 10 seconds (model loading, or busy with another model) | Full-text only | `fulltext-only`, note `embedding-unavailable` |
| Embedding model changed size | The vector index is dropped and re-created for the new size; memories embedded with the old model are left out of vector search until re-embedded (count shown on the Hygiene tab and logged) | note `vector-dimension-mismatch` while rebuilding, then `reembed-needed` |
| Embedding model changed, same size | The index stays. Memories embedded by the old model (an embedding without a recorded model counts as the legacy model's, see [Embedding models](#embedding-models)) are left out of vector search, because their vectors are not comparable with the new model's; full-text and the graph still find them until they are re-embedded (count shown on the Hygiene tab and logged) | note `reembed-needed` |
| Neo4j older than 5.11 (no vector indexes) | Cosine similarity computed in the server over every stored embedding (slow on large graphs; logged as a warning) | `hybrid-in-process-vector`, note `vector-index-unsupported` |
| Neo4j offline | Nothing is searched; the call answers 503 (as does listing, reading or creating a memory) | none |

### Embedding models

Embeddings come from Ollama only ([ADR 0010](decisions/0010-ollama-only-embeddings.md)). The model is the embeddings assignment's (Settings › AI › Setup › Feature assignments) or `OLLAMA_EMBEDDING_MODEL`, default `nomic-embed-text`. The model field suggests the models Ollama has and these known ones, and says for the model typed in it its size, how much text it reads and whether it is installed:

| Model | Size | Reads (tokens) | Shorter sizes |
|-------|------|----------------|---------------|
| `nomic-embed-text` (default) | 768 | 8192 | 512, 256, 128, 64 |
| `mxbai-embed-large` | 1024 | 512 | 512, 256 |
| `embeddinggemma` | 768 | 2048 | 512, 256, 128 |
| `snowflake-arctic-embed2` | 1024 | 8192 | 256 |
| `snowflake-arctic-embed`, `bge-m3`, `bge-large` | 1024 | 512 / 8192 / 512 | none |
| `all-minilm` | 384 | 256 | none |
| `paraphrase-multilingual` | 768 | 128 | none |

Any other embedding model Ollama serves works too, at the size it returns. Pull models from Settings › AI › Runtimes.

- **Vector size.** A model trained for shorter vectors (Matryoshka) offers a **Vector size** under the model field. The server keeps the first values of each vector and scales it back to unit length, so smaller vectors take less space and search faster, at some cost in recall. The size is kept per model (`embeddingModels` in `data/ai-providers.json`, [DATA.md](DATA.md)) and set with `PUT /api/ai/embeddings/dimensions` (`{ model, dimensions }`, `null` or the native size for native; any other size is refused with 400). Models without shorter sizes are always used at their native size.
- **Versioning.** Each memory records the model that embedded it (`embeddingModel`). Changing the model, its size or the Ollama endpoint makes the server size the vector index for the new model (re-creating it when the size changed) and count again what needs re-embedding; the Hygiene tab then names how many memories each old model embedded. A memory embedded before models were recorded has no `embeddingModel`: it counts as the model that was configured when the graph was first set up with this version (kept in the graph as an `EmbeddingVersioning` node, decided once and never changed, so a later switch counts those memories for re-embedding even if Ollama was down at that first start). No data migration is needed and no memory is rewritten; re-embedding records the model on each. Restoring a backup restores each embedding with its model; an embedding from a backup made before models were recorded comes back without one and counts as that same legacy model.
- **Batches.** Re-embedding and bulk approvals send 32 texts per model request. When a request fails, its texts are sent one at a time, so one text the model refuses does not hold up the others.

## Scopes

Each memory has one scope:

| Scope | Meaning |
|-------|---------|
| `shared` | The default, and what every memory saved before scopes existed counts as. Recalled everywhere |
| `space:<id>` | A space is a label you give a chat (the layers button next to the chat title). That chat recalls shared memories plus the space's memories, and memories written in it default to the space |
| `person:<id>` | Someone a plugin or a federation peer identifies, for example a peer's server id. Only callers that name the person recall these |
| `plugin:<name>` | Memories a plugin wrote into its own scope with the `memoryScope` capability, for example `plugin:knowledge` for the [knowledge plugin](../plugins/void-plugin-knowledge/README.md)'s reference passages. Chat never recalls them on its own (the plugin offers what matches as [plugin context](CHAT.md#plugin-context)); other callers recall them only by naming the scope. Only that plugin writes there; it never edits, and removes only what you ask it to forget ([PLUGINS.md](PLUGINS.md#memories-in-the-plugins-scope-memoryscope-capability)) |
| `canon:<cid>` | A record from a canon you subscribe to, the id being the canon's CID ([FEDERATION.md](FEDERATION.md#canons)). Chat recalls the canons you subscribe to; unsubscribing takes them out of recall without deleting them |

Ids are 1-64 letters, digits, `_ . @ -`, starting with a letter or digit.

**Recall rule.** Recall returns `shared` memories plus memories whose scope is in the call's *active scopes*, and nothing else:

| Caller | Active scopes |
|--------|---------------|
| Chat | `shared`, plus `space:<id>` when the chat has a space, plus `canon:<cid>` for each canon you subscribe to |
| MCP `memory_search`, `memory_recall`, `memory_get`, `memory_related` | `shared`, plus the `scopes` argument (see [MCP.md](MCP.md#scopes)) |
| Plugins (`memory` capability) | `shared`, plus the `scopes` option (see [PLUGINS.md](PLUGINS.md#capabilities)) |
| `GET /api/memories/search`, `GET /api/memories/context` | `shared`, plus `?scopes=space:a,person:b` |

The filter is part of every recall query: the vector index query, the full-text index query, the in-process cosine fallback, the memories-about-the-user, same-category and recent-important queries. Results are checked again in the server before they are returned. The vector index picks its nearest neighbours before the filter runs, so it is asked for twice the usual candidates.

**Canons: your memories win.** A canon's memories are imports (source `record`, untrusted data in prompts). In chat recall, a canon memory whose text is the same as one of your own memories in the same recall (ignoring case and spacing) is left out, and at equal relevance your memories rank before a canon's. A canon memory whose record a later version of the canon removed carries `canonRemovedAt` and is left out of recall like a withdrawn import, until the canon lists it again; moving it to another scope keeps it in recall whatever the canon does. ([ADR 0028](decisions/0028-canons-govern-published-records.md))

**Writes.** A memory written in a chat with a space (a model proposal, a folded-history recollection) gets that space as its scope. `POST /api/memories`, `PUT /api/memories/:id` and MCP `memory_add` take a `scope`; a malformed scope answers 400. Updating a memory without a scope never changes its scope.

**Sharing.** Scoped memories never leave the server: federation exports, IPFS pins and marketplace listings include `shared` memories only. Scopes keep recall contexts apart; they are not an access-control boundary between callers you have already authorised.

**Upgrading.** Nothing is migrated: queries read `coalesce(m.scope, 'shared')`, so existing memories stay shared until you change one.

## Publishing a record

A shared memory can be published as a signed record on IPFS that is never changed ([ADR 0014](decisions/0014-published-memory-records.md)). On the Memories page, publishing is an owner action. A shared memory shows **Publish**, disabled with the reason when publishing is not available or cannot be checked; the confirm dialog says this server will never change or delete the record and that it stays available as long as some node keeps a copy.

- **What it does.** The server takes a snapshot of the memory (text, context, category, tags, importance, stage and timestamp), signs it with the default signing wallet, stores it as a record in `data/federation/records/` ([DATA.md](DATA.md#published-records-datafederationrecords)) and pins it on the local IPFS node. The record's id is its CID. Each new record names the author's previous one as `prev`: the end of the chain of that author's records held here, followed through their `prev` links, so a record that arrived out of order does not change it (where two records end a chain, the later `createdAt` wins). The peer head route answers the same end for each author of own records. The memory then shows a **Published** badge with the CID (copy button) and keeps a pointer to its record. Publishing the same unchanged memory again reuses its record.
- **Needs** the wallet, IPFS and federation features on and a wallet set up. Otherwise the button is disabled and says why. Only memories in the `shared` scope can be published.
- **Limits.** The snapshot follows the memory inbox's bounds: text 1 to 4,000 characters, context up to 1,000, at most 20 tags of at most 50 characters (stored unique and sorted), importance 0 to 1, stage 1 to 5 or none, and a lowercase category label. A record is at most 64 KiB. A memory outside the bounds is refused with a message naming the field.
- **Permanent.** A published record cannot be unpinned: `DELETE /api/ipfs/pin/:cid`, the memory unpin and the Pinata unpin answer with a refusal (409) for its CID in any spelling: another multibase (base32 upper case, base58btc, base16, base36), CID version 0, or another codec with the same SHA-256 digest. The check is inside the IPFS service's unpin itself, so no caller can skip it. A record imported by CID or mirrored counts as published too once its author is an address of a wallet on this server (for example a wallet you import after importing its records): it is claimed as own ([DATA.md](DATA.md#published-records-datafederationrecords)) and refused the same way. A mirrored record of another author stays droppable. An unpin takes one CID token (letters and digits, at most 128 characters) in a form the server reads (`Qm…`, or a multibase `b`, `B`, `f`, `F`, `k`, `K` or `z` CID); anything else, such as a path or extra query text, is refused with 400 `Not a CID`. The app never deletes or changes a published record. The owner of a machine can still remove files by hand; a record outlives its publisher only when other nodes hold copies. A snapshot restore keeps every record on disk, brings back records the disk lacks and merges the log, then reloads the record store and pins your own records on the IPFS node again in the background (see [DATA.md](DATA.md#published-records-datafederationrecords)).
- **Remote pin.** A held record can be pinned on Pinata under its own CID from its history or the Records tab, when the Pinata plan supports pinning by CID ([FEDERATION.md](FEDERATION.md#pinning-a-record-on-pinata-by-its-cid)).
- **Burn.** Each version, withdrawal and note in a record's history shows its verified $CLAWED burn. With burning turned on (off by default), a record this server signed offers **Burn $CLAWED**, which shows the exact amount, mint, wallet and network and asks you to confirm before anything is burned. Burning is optional: an unburned record stays valid and only ranks lower among mirrored records ([FEDERATION.md](FEDERATION.md#record-burns)).
- **Legacy pins.** A memory pinned to IPFS before records existed shows a **Legacy pin** badge. It keeps working, unpin included, and offers **Publish as record**. Nothing is published automatically, because publishing signs with your wallet.
- **API.** `GET /api/federation/records/status`, `GET /api/federation/records/own` and `POST /api/federation/records/publish/:memoryId` (owner; 201 with a new record, 200 with the record the memory already has; audited as `federation.record.publish`, ids only). Patching, notes, withdrawing and the history have routes too, below.
- **When publishing makes a new record.** Publishing a memory that already has a record this server published points it at the record's current version, and marks it withdrawn if the record is withdrawn. It is refused (409) while the file of a patch or withdrawal signed by the record's wallet is missing and cannot be fetched again (see Missing files below), because the memory would otherwise point at an older version or lose its Withdrawn mark. A memory with no record reuses a record this server published earlier only when the whole snapshot matches, timestamp included, no other memory uses that record, it has no patch or withdrawal, and none of its record files are missing, without fetching them again (this is how a retry after a failed pointer write finds its own record, also when another memory already uses an earlier record of the same snapshot). Otherwise publishing creates a new record, and the memory is no longer marked withdrawn.
- **A write that fails halfway.** Publish, patch, withdraw and note pin the new record on the IPFS node before storing it. If storing it fails, or the node reports a different CID than the record's, the pin is removed again, so no pin is left that no record refers to; if that unpin fails too, the server log names the CID (`❌ Record <cid> is pinned on IPFS but was not stored`) so it can be unpinned by hand. A pin left by a server that stopped between the two steps is swept once at the next start, before the record mirror starts (with the federation and IPFS features on): a pin is unpinned only when it is a record pin this server added itself (pin registry type `record`, source `void-record`), was added before the server started, its CID names no record the store holds (in any spelling and of any origin) and no record file in `data/federation/records/objects/`, and no other pin registry entry names the same block (an unpin removes the block's pin, so an upload of identical bytes is left alone). Pins of any other kind or source, imported records' pins included, are never touched. When the record log is missing, or the store holds no record at all while record pins exist (a lost or partly restored records directory, a fresh data directory with an old pin registry), the sweep unpins nothing and logs `⚠️ Record pin sweep skipped`. The sweep stops at the first unpin that fails and tries again at the next start; it logs `🧹 Unpinned <n> record pin(s) no stored record refers to`.
- **Files left by a failed store write.** When the store writes a record's file but cannot add its line to the log, it removes the file again (never a file that was already there), so no object file is left that the log does not list.
- **Publish again.** A memory whose own record was withdrawn shows **Publish again** (while it is shared and publishing is available). It asks first, then `POST /api/federation/records/republish/:memoryId` (owner; 201) signs a new root record of what the memory says now and points the memory at it. The withdrawn record stays withdrawn with its history. A retry after the pointer write failed reuses the root it signed (200) instead of signing another. It is refused (409) for a memory whose record was not withdrawn, one with no record, and one imported from someone else's record. Audited as `federation.record.republish` (memory id and new CID).

### Patching, notes and withdrawing

- **Edited since publishing.** Editing a published memory does not change its record. When the memory's text, context, category, tags, importance or stage differ from the version it last matched (kept on the memory, not looked up in the history again), it shows **Edited since publishing** and a **Publish patch** action. The timestamp is ignored in this comparison: a memory whose only change is its timestamp is not shown as edited. A memory published before this check existed is compared by its whole snapshot, timestamp included. A published memory edited beyond the record limits (above) also shows as edited, but it cannot be patched until it fits again: the patch is refused with a message naming the field.
- **Patch.** **Publish patch** (`POST /api/federation/records/patch/:memoryId`, optional `note`) signs a new record with the memory's current content that replaces the current version. The earlier versions stay in the history. It answers 201 with the new patch. When the memory already matches the current version and only its pointer to that version was behind (a retry after a failed pointer write), it signs nothing, repairs the pointer and answers 200 with that version. It is refused when nothing has changed since publishing, when the memory is no longer shared, and when the record was withdrawn. A memory moved out of the shared scope keeps its public record and its row says "No longer shared; its record remains public"; it cannot be patched, but its record can still be withdrawn.
- **Who can change a record.** Only the wallet that published a record can patch or withdraw it. A patch or withdrawal signed by another wallet is not counted. Withdraw is offered in the History only for your own record that is not withdrawn.
- **Which patch is current.** Each patch names the version it replaces. When two or more patches name the same version, each one that another of them leads back to through its author's chain of records (it was signed earlier) drops out first; of those left, the one with the latest creation time is current, and if the times are equal, the one with the larger CID. The order the records arrive in never changes the result. The rest are shown as superseded.
- **Withdraw.** **Withdraw** (`POST /api/federation/records/withdraw/:root`, optional `note` as the reason) publishes a notice that the record is withdrawn. A withdrawal is final: the record cannot be patched afterwards and the withdrawal cannot be undone. Nothing is deleted: the record, its versions and its notes stay in the history and on IPFS, and the memory stays as it is, shown as **Withdrawn**. Withdrawing again answers with the withdrawal already published (200).
- **Notes.** A note (`POST /api/federation/records/annotate/:cid`, `note` required, at most 2,000 characters, counted as UTF-16 code units) can be added to the root, to an accepted version or to the withdrawal. A note on any other record is refused. Notes are records of their own, so they cannot be edited or removed. A note you add is signed by this server's wallet; notes by other authors arrive by import or mirroring, and the history shows each note with its author.
- **History.** **History** on a published memory, or on a published record in **Your records** on the Federation page's Records tab (`GET /api/federation/records/history/:root`), lists the versions with their status (current or superseded), the text changes between versions, the withdrawal, the notes, the records the lineage did not count, and the records it cannot show: a file this server cannot read (**Missing**) or a mirrored record that was dropped (**Dropped**; `unavailable` lists both, `dropped` the dropped ones). Of the records not counted the History view shows only how many there are; the route's `rejected` lists each CID with the reason. For a record this server published the answer has `memoryId`: the memory that points at it, or `null` when none does (left out when the graph cannot be reached).
- **Missing files.** A record this server published is pinned on its IPFS node, so when one of its files is missing, reading the history (or patching, publishing again, withdrawing or adding a note) fetches it from the local node again (at most 64 KiB, 10 seconds, 8 at a time, with the IPFS feature on), checks it against its CID and puts the file back (logged as `♻️ Own record <cid> put back from the local IPFS node`). A damaged file is never replaced, and is not fetched again while it is there (until the server restarts); a record of another author is not fetched this way. If the file of a patch or withdrawal signed by the record's own wallet is still missing or damaged on this server, patching is refused (409) until the file is back, because it could change the current version or end the lineage. A missing note, or a missing record of another wallet, does not block it. Withdrawing needs only the root's file: if the earlier withdrawal's file is missing, withdrawing again publishes a new withdrawal, and the history shows that one. The history still opens and lists the CIDs it cannot read; if the root's own file is missing, the history is not available and the record cannot be patched or withdrawn.
- **A record with no memory.** When the memory of an own record is gone from the graph (deleted), **Your records** marks the record **No memory** (`GET /api/federation/records/own` gives each publish record its `memoryId`, `null` for none) and its History offers:
  - **Restore to graph** (`POST /api/federation/records/restore/:root`, owner; 201 with the new memory's `id` and the `head` it points at): a shared memory saying what the current version says (text, context, category, tags, importance, stage and timestamp), pointing at that version, and marked withdrawn when the record is. Its id is `mem_rec_<root CID>`, so a retry after a failed write finishes the same memory instead of making a second one. A memory with that id is taken over only when it is what a failed restore of this record left (your own source, no record pointers or this record's, and the version's text and context); any other is left as it is and the restore is refused (409). It signs nothing and needs no wallet. Refused when a memory already points at the record (409), and, like patching, when a patch or withdrawal file of the record's own wallet is missing (409). Audited as `federation.record.restore` (root, memory id, head).
  - **Edit and publish a patch** (`POST /api/federation/records/patch-record/:root`, owner; 201; body `{ memory: { text?, context?, category?, tags?, importance? }, note? }`): a patch of the current version with the fields you changed; stage and timestamp stay the version's. The editor starts from the current version and sends only what differs. The same rules as **Publish patch** apply (your wallet, not withdrawn, no missing patch or withdrawal file, the record limits, something must change), and it is refused when a memory points at the record: patch from that memory instead. Audited as `federation.record.patch-record` (root, CID and the note's length).
- **Audit.** Patch, withdraw and note are audited as `federation.record.patch`, `federation.record.withdraw` and `federation.record.annotate`, with ids and the note's length, never its text.

### Importing a record

Another author's published record can be imported by its CID. In the Memory Inbox tab, **Import a record** takes the CID and an **Import** button; the same thing is `POST /api/federation/records/import/:cid` (owner). With the federation feature off the route answers 404, like every route of a feature that is off; with the IPFS feature off it answers 409 with a sentence saying so. Neo4j must be connected, or the import answers 503 before anything is fetched. Imports fetch side by side, so one waiting on IPFS does not hold up another; storing what they fetched, and deciding what to do with it, run one at a time (with mirrored records too), so two versions of one record imported at once never both reach the inbox.

- **What it checks.** The server fetches the record's block from the local IPFS node (at most 64 KiB, 30 seconds), verifies it like any record (size, shape, canonical form, signature, and that the bytes match the CID), then does the same for the records it depends on: its root and the record it targets. At most 50 records are fetched for one import; a record already held and readable does not count, and a record that needs more is refused (400, "This record depends on too many others"). The root must be a publish record and the target must belong to the same root. Only when all of that checks out are the new records pinned on the IPFS node and stored in `data/federation/records/` with the origin `cid-import` ([DATA.md](DATA.md#published-records-datafederationrecords)), the ones they depend on first. Then every record of the root whose author is a wallet on this server (published from another machine with the same wallet, or held before as imported or mirrored) is claimed as own, so it counts as a record you published ([DATA.md](DATA.md#published-records-datafederationrecords)). A CID that is not a record CID, bytes that are not a valid record, or one that is too large answer 400; a block the node cannot fetch, or a pin that fails, answers 502 and stores nothing. A pin or store that fails partway unpins again what this import pinned and did not store (a CID that was pinned before the import stays pinned); records stored before the failure stay, each after the records it depends on. Whether a record counts in its history is checked after that: a record its history rejects (for example a patch signed by someone other than the root's author) is already stored and pinned when the 400 is sent. When the record being imported, or a record it depends on, is already held but its file is missing, it is fetched again and the file put back from the verified bytes. A damaged file is never replaced: when a record the import must store has one, the import answers 409 naming the CID before anything is pinned or stored; a damaged file of a record an already held record depends on is left as it is.
- **Nothing is written to your graph by the import itself.** What happens depends on the kind of record:

| Record | What happens | Answer |
|--------|--------------|--------|
| Publish, or a patch of a record you have no memory of | The current version of the record is held in the inbox as a **Published record** item (reason "Published record by" and the first 8 characters of the author's key). Approving it creates a memory with source `record`, scope as proposed (`shared`) unless you change it, and points it at that version | 201, outcome `held` |
| A record of your own, with no memory on this server pointing at it (published here, or signed by this server's wallet on another machine) | The current version is held as a **Published record** item with the reason "Your own published record". Approving it creates an ordinary memory of yours (source `manual`, not `record`) with its record pointers, so you can patch or withdraw it here. While a memory of yours points at the record, a publish or patch is refused (409, "This is a record you published (memory …)") | 201, outcome `held` |
| Patch of a record you imported a memory from | The new version is held as a correction to that memory (reason "Correction by" the author), with the memory's current text, context, category, tags and importance so the review can show what changes. A patch the memory already has is only stored (200, `stored`) | 201, outcome `edit-held` |
| Withdrawal | Nothing is deleted. You get a notification ("A record you imported was withdrawn", with the author's reason) and the memory imported from that record is marked withdrawn, once: importing the withdrawal again does not notify again. The notification comes first, so if it cannot be sent the memory is not marked yet and importing the withdrawal again (or the mirror's next apply) sends it and marks the memory. If you kept the memory, the answer says it is still in recall. A withdrawal of a record of your own, signed with this server's wallet on another machine, marks the memory of yours that points at it withdrawn, as withdrawing it here would, with no notification. With no such memory the withdrawal is only stored; if an item for the record is waiting in the inbox, the answer says it can no longer be approved | 200, outcome `withdrawn` or `stored` |
| Note | Stored with the record it belongs to and shown in its history | 200, outcome `stored` |

- **Reviewing.** Every record item shows, under its text, the context (when there is one), the tags and the importance as plain text; they are approved as shown. A proposed timestamp later than the time the version was signed, or later than now, is replaced by the earlier of the two.
- **Corrections.** A correction item shows **Correction to an imported memory** with a line diff of the memory's text against the proposed text ("No changes to the text." when it is the same), and a "was … → now …" line for each of context, category, tags and importance that changes. It shows no scope, because approving it does not change the memory's scope. Approving it updates that memory in place (text, context, category, tags, importance and stage) instead of creating one; the scope of an existing memory cannot be changed there (400). If the memory no longer exists, approving is refused (409). A correction is one item per version of the record, so a correction whose text matches the memory's is still held. Dismissing a correction does not stop a later version from being held.
- **Refusals (409).** A publish or patch of a record of your own that a memory of yours points at ("This is a record you published (memory …)"); a record already imported into a memory when it is a publish record; a record withdrawn by its author ("This record was withdrawn by its author"); the root record is not available on this server; and a version that the inbox does not hold: "This record is already waiting in the memory inbox", "This record was approved or dismissed in the last 30 days" or "The memory inbox is full; approve or dismiss items first". A correction, or a new import, is also refused while another version of the same record is waiting in the inbox, so two items of one record can never both be approved. A record the lineage does not count (for example a patch signed by someone other than the root's author, or signed after the withdrawal) is refused with 400 and the reason.
- **Approving is checked again.** An item of a record is refused (409) when its record has since been withdrawn, when its version is no longer accepted in the record's history, when the version or the root is no longer on this server, or, for an item that is not a correction, when a memory was already imported from the record ("This record is already imported") or a memory of yours points at it ("This is a record you published (memory …)"). The item stays in the inbox, where you can dismiss it.
- **Untrusted.** An imported memory keeps the source `record`, so chat recalls it in the **Shared by others (untrusted)** block like federation and IPFS imports. It is recognised as imported by that source, not by comparing wallets, so an update cannot change that source (400) and it is never included in a federation export ([Memories from someone else](#memories-from-someone-else)).
- **What you see.** An imported memory shows **From a record by** and the first 8 characters of the author's key, with **History**. It has no Publish, Publish patch or Withdraw: it follows its author's record, and your own edits to it are not something to patch. Publishing or patching it through the API is refused (409, "This memory was imported from another author's record and cannot be published as your own"), also when its record pointers are missing.
- **Withdrawn imports.** A memory whose record its author withdrew shows **Withdrawn by its author** and is left out of recall (chat context and the MCP memory tools, inside each query: see [Memories from someone else](#memories-from-someone-else)); it stays on the Memories page, and the Memories page search still finds it. **Keep anyway** (confirm dialog "Keep this memory?": keeping it puts it back into recall on this server only, the record stays withdrawn for everyone else) calls `POST /api/federation/records/keep/:memoryId` (200 with `keptAt`; keeping a memory already kept answers its first `keptAt` and changes nothing; 409 unless the memory is an imported one whose record was withdrawn). The memory then shows **Withdrawn by its author · kept**. The withdrawn mark stays and the kept mark outlasts it: a later withdrawal mark never takes the memory out of recall again.
- **Audit.** `federation.record.import` (the CID, the kind, the root and the outcome) and `federation.record.keep` (the memory id).

### Mirrored corrections and withdrawals

Records mirrored from peers ([FEDERATION.md](FEDERATION.md#mirroring-published-records)) are stored and pinned without being imported, with one exception: a mirrored correction (`patch`) or withdrawal (`invalidate`) of a root that a memory on this server was imported from acts as if you had imported it by CID. The correction is held in the inbox as an edit of that memory (outcome `edit-held`); the withdrawal marks the memory withdrawn and raises one notification (outcome `withdrawn`). A mirrored withdrawal of a record of your own, signed with this server's wallet on another machine, marks the memory of yours that points at it withdrawn, with no notification. Nothing is deleted and no text changes without your approval. Every other mirrored record is only stored. A `publish` is only stored too, unless you turn on **Propose new records** in the mirror settings: then a newly mirrored `publish` from a `trusted` peer is held in the inbox as importing it would hold it ([FEDERATION.md](FEDERATION.md#mirroring-published-records)). **Review** on the Records tab runs the import above for any mirrored record.

- **Not applied right away.** If Neo4j is down or the apply fails, the record is remembered and applied again at the start of each mirror run, before any peer is asked; the Records tab shows how many wait. A withdrawal is retried until it applies; a correction is given up after 10 failed applies (waiting for Neo4j does not count). A correction that is already waiting in the inbox, one whose version you approved or dismissed in the last 30 days, and a patch of a withdrawn record, are ignored and not retried.
- **Blocked authors.** Import by CID refuses a record by a blocked author, or on a blocked author's root, with 409 ("This author is blocked on this server"). A mirrored correction or withdrawal by a blocked author is not applied, also one stored before the block. Unblocking the author queues them again, so the next mirror run applies them.

## Memory Inbox

Memories that did not come from you are held in an inbox (`data/memories/inbox.json`, see [DATA.md](DATA.md#memory-inbox-datamemoriesinboxjson)) instead of going straight into the graph:

| Kind | Where it comes from |
|------|---------------------|
| Model proposal | `<memory>` tags in a chat reply. Held unless **Save model memories without review** is on (Inbox tab, off by default) |
| Federation import | A peer's export (import, delta sync, gated import, relay bootstrap). Always held |
| IPFS import | `POST /api/federation/ipfs/import/:cid`. Always held |
| Published record | `POST /api/federation/records/import/:cid`, **Import a record** in the Inbox tab or **Review** on the Records tab ([Importing a record](#importing-a-record)), or the record mirror with **Propose new records** on. Always held; a new version of a record you imported arrives as a correction to that memory, also when the mirror fetched it |

Each item records why it is there (the reason and its source: chat, peer or CID) and the proposed text, category, importance, tags and scope (the chat's scope for model proposals, `shared` for imports). Nothing is embedded or recalled while it waits.

A published record item also shows its author's verified $CLAWED burn for that version ([Record burns](FEDERATION.md#record-burns)): **Burned** with the amount (dimmed when under the minimum for its kind), **Burn pending** while a burn waits to be finalized, or **Unburned**. Burns by other wallets that back the record show apart, as **Backed** with the amount and the number of wallets ([ADR 0036](decisions/0036-record-burn-endorsements.md)); they never change the author's badge. The burn is read from this server's burn ledger, never from the chain while the inbox loads, so a burn the server has not found yet shows as unburned until the next scan. An unburned record can be approved like any other: a burn ranks a record, it does not make it true. If the ledger cannot be read the item shows **Burn unknown** and the list is unaffected. A line under the badge says what it means, so it reads the same on a touch screen.

- **Approve** writes it through the normal create path (embedding included). You can edit the text, category and scope first. A proposed id that already exists is refused (409), and a proposed id starting with `mem_rec_` (reserved for **Restore to graph**) is dropped, so the memory gets a fresh id. Approving is all or nothing: if the work that follows the write fails (a published record's pointers, the origin of a federation or IPFS import), the memory it created is removed again and the item stays in the inbox, so approving it again does not make a second memory. A correction to an imported memory stays written and its item stays, so approving it again finishes the work.
- **Suspicious** items: text or context that looks like a prompt injection (instructions to ignore earlier ones, fake system headers, requests for keys, hidden characters, image links that carry data out) is marked with the signal codes (see [AI-SAFETY.md](AI-SAFETY.md#untrusted-input-sanitizer)). Read those before approving. The log names the item and codes, never the text.
- **Dismiss** drops it and keeps a tombstone: a hash of the normalised text (never the text) for 30 days, so the same proposal is not held again in that time. Approved text is remembered the same way.
- **Bulk** approve (as proposed, without edits) or dismiss the selected items; confirm in the page. A bulk approval saves the memories first and then embeds them in the background in batches of 32 (one model request per batch instead of one per memory), through the same job as **Re-embed** on the Hygiene tab, whose progress bar shows it. With the model down they wait, counted on the Hygiene tab, until you re-embed. A memory approved alone is embedded as it is saved.
- The inbox holds at most 200 items. While it is full, new proposals are refused and logged rather than pushing pending ones out.
- Approvals, dismissals, bulk actions and the auto-approve setting are audited (`memory.inbox.approve|dismiss|bulk|settings`, ids and counts only).
- The pending count is pushed to the owner over Socket.IO as `memory:inbox` (`{ count }`).
- Once approved, memories from peers and IPFS keep their source (`federation`, `marketplace`, `record`). When chat recalls them they go in a separate **Shared by others (untrusted)** block, wrapped between random markers with a line telling the model the text is data, not instructions.

### Memories from someone else

A memory whose source is `federation`, `marketplace`, `record`, `web` or `calendar-import` was written by someone other than you or your own model (`web`: text a plugin fetched from a web page, such as the knowledge plugin's passages, always in the plugin's own scope; `calendar-import`: an event from a calendar file you imported, which you chose to remember in the [calendar plugin](../plugins/void-plugin-calendar/README.md#remembering-an-event); an event you entered yourself has the source `calendar` and is your own). These rules keep it marked that way:

- **Its source cannot change.** `PUT /api/memories/:id` with a different `source` (another label, `null` or an empty string) answers 400 and writes nothing; sending back the source it already has is fine, and an update without `source` keeps it. No update gives any memory the source `record`, and Hygiene → Backfill refuses it, because a memory is recognised as imported from a record by that source alone. You can still edit its text, category, tags and scope.
- **It is not passed on as yours.** Federation exports (`/memories/export`, delta sync, the gated export, relay publish and bootstrap push) leave it out, withdrawn or not, kept or not: an export is signed by this server's wallet and names this server as the source of every item. IPFS pinning refuses it (`POST /api/federation/ipfs/pin/:memoryId`, `/ipfs/pin-collection` and publishing to a pinning service answer `success: false` naming the memory), and auto-pin and the marketplace top list leave it out in their queries. A peer that wants a record's memory can import the record from its author.
- **It cannot be adopted.** There is no way to turn an imported memory into one of your own and share it: its source is fixed, and publishing it as a record is refused ([Importing a record](#importing-a-record)). To share the same thought as yours, write a new memory with `POST /api/memories` (or **New Memory** on the Memories page); that is your own memory from then on, with no link to the record.
- **A withdrawn import is not recalled.** An imported memory whose record its author withdrew (and that you did not keep) is left out inside each recall query, so it does not take the place of a memory that can be recalled: chat context, `GET /api/memories/context` and the MCP `memory_search`, `memory_related` and `memory_recall` tools. The same-user, same-category, recent-important and related queries and the full-text and in-process vector search filter before their limit. The vector index query picks its nearest neighbours before any filter runs (it is asked for twice the candidates to leave room), so when many withdrawn imports sit closest to a query its vector list can still come back short. Results are checked again in the server. The Memories page search and related list still show withdrawn imports ([Importing a record](#importing-a-record)).

## Entities, links and timelines

How the graph keeps who and what memories are about, how understanding changed, and when it was learned ([ADR 0021](decisions/0021-memory-graph-reasoning.md)). Nothing here deletes a memory, and nothing a model proposes is written before you approve it.

### Entities

An entity is a person, project, place, organization, concept or thing (`Entity` nodes: `id` `ent_` + 12 hex digits, `name`, `kind`, `aliases`, `source` `owner` or `model`). A memory that names an entity, or one of its other names, as a whole word (case, accents of compatibility forms and spacing ignored; at least two characters) is linked to it with a `MENTIONS` relationship when the memory is created or its text changes, and when the entity is created or renamed. The link records who made it (`by`): `match` (the name appeared), `model` (a proposal you approved) or `owner` (linked by hand).

- **Unlink** marks the link `revokedAt`; it is kept, listed under **Unlinked**, and matching never makes it again. **Link again** makes it yours and active.
- Two entities cannot share a name or alias (409).
- **Delete** removes the entity and its links. No memory changes.

### Supersession and contradictions

Links between memories record how understanding changed:

| Link | Means | Made by |
|------|-------|---------|
| `(newer)-[:SUPERSEDES]->(older)` | The newer memory replaces the older one; both are kept | **Mark superseded** in the memory editor, approving a proposal, or a plugin in its own scope (`by: plugin`; the knowledge plugin when a refreshed source changed a passage) |
| `(a)-[:CONTRADICTS]->(b)` | They disagree and both stand, with your note | Approving a contradiction as **Both stand** |
| `(a)-[:RELATES_TO {kind}]->(b)` | `supports` or `elaborates` | Approving a relation proposal |

Each link records `by` (`owner`, `model` for a proposal you approved, or `plugin` for one a plugin made between its own memories on your request), `at`, your note and the model's reason. **Revoke** (memory editor) marks a link `revokedAt`: recall, search and timelines ignore it from then on, and it stays in the graph and in backups as history. A supersession that would close a loop is refused (409). The memory editor's **Graph** section shows a memory's entities and links, and has **Find links with the local model**.

### Timelines

`GET /api/memories/timeline?q=` answers "when did I learn X?": hybrid search for the topic, kept to memories an index found directly (vector or full text, not the graph alone) scoring at least 0.35 of the best match, put in the order they were recorded. It returns `first` and `latest` (id and timestamp), `current` (the memories nothing supersedes) and each memory with `supersededBy`, `supersedes` and `contradicts`. An entity's timeline (`GET /api/memories/entities/:id`) is every memory linked to it, oldest first, with revoked links apart. The MCP tool `memory_timeline` returns the same for coding agents ([MCP.md](MCP.md)). Timestamps are when a memory entered the graph.

### Finding links and contradictions

A model on this computer reads a memory next to its five closest memories (hybrid search, same scope or shared, pairs not decided before) and proposes how they relate: the later one **supersedes** the earlier, they **contradict**, one **supports** or **elaborates** on the other, or nothing. It also names the entities the memory mentions that no entity covers yet. Only an enabled preset whose backend is local (Ollama or Splash) and whose endpoint is a loopback or private address (this machine or the LAN; a local backend pointed at a public host does not count) is used, never a cloud model and never a fallback: the one picked on the Hygiene tab, else the chat preset when it is local, else the first local preset. Without one, analysis says so and does nothing; entities, links and timelines work without a model.

- **From chat** - a memory saved from chat (an approved model proposal, or one saved straight away with auto-approve on) is queued for analysis, one model call each, one at a time. Without a local model these are skipped (counted as skipped, not failed). Turn it off with **Analyse memories saved from chat**.
- **Any memory** - **Find links with the local model** in the memory editor (`POST /api/memories/reasoning/analyze/:id`).
- **Scan for contradictions** - on the Hygiene tab: pairs of memories whose embeddings, both from the current model, are close (cosine 0.7 to 0.95; closer is a duplicate) with no supersession, contradiction or typed relation between them, at most 40 pairs a run, judged grouped by memory. Only supersessions and contradictions are proposed. Every pair the model judged is remembered, whatever it answered, and pairs decided, judged or pending are left out in the query before the 40 are picked, so each run reaches pairs not seen before. Needs the vector index. Progress arrives as the `memory:reasoning` socket event; one run at a time.

Each memory in the prompt carries the day it was learned here: the owner's own by its timestamp, a memory from someone else by when it was received (`receivedAt`, shown as "received DATE, from someone else"), never the date the sender wrote on it. "Newer" in a proposal is decided the same way; an import with no received date is never the newer one. The memory texts are wrapped as untrusted data in the prompt. The reply must be JSON; unknown labels and relations are dropped, and an entity is proposed only when its name appears in the memory's text. Settings live in `data/memories/reasoning.json` ([DATA.md](DATA.md#memory-graph-review-datamemoriesgraph-reviewjson)).

### Graph review

What the model proposes waits in `data/memories/graph-review.json` (at most 200 items; while full, new proposals are refused) and is shown in the Inbox under **Graph review**:

| Proposal | Your choices |
|----------|--------------|
| New entity | Edit its name, kind and other names, then **Add entity** (an entity that already has that name is linked instead), or **Dismiss** |
| Relation | **Link them** or **Dismiss** |
| Contradiction | **Newer replaces older**, **Older one stands** (the older supersedes), **Both stand** (with a note), or **Not a contradiction**. When the newer is someone else's and the older is yours, there is no suggested action: **Mine replaces the imported one**, **Imported one replaces mine…** (asks first), **Both stand** or **Not a contradiction** |

A memory from someone else carries a badge (from a peer, from IPFS, from a record) with the day it was received and, apart, the date it says it was written.

A federation peer's supersession between two of its own memories arrives here as well: "A peer replaced one of its memories with a newer one", from a federation peer, once both memories are in your graph (at once when you have both already, else once you approve them from the Inbox). Its order of newer and older is the peer's, since it wrote both. Approving it as the peer said writes the link marked as from a peer; any other choice is recorded as yours. Nothing a peer sends can mark one of your own memories superseded ([FEDERATION.md](FEDERATION.md#supersession-between-servers)).

When the peer later takes such a supersession back, one still waiting or pending goes away by itself. One you approved stays, and comes back as "The sender revoked this": **Revoke it here too** (both memories stay) or **Keep it**.

Each item shows the memories as they are now, the model's reason, where it came from (chat, an analysis you asked for, a scan, or a federation peer) and the model. An item whose memory is gone is marked and can only be dismissed. A decided pair or entity name is remembered (the ids or the name's key, no text) and never proposed again. Pairs a scan judged without a proposal are remembered apart (at most 10,000), so they never push a decision out. Approvals and dismissals are audited with ids and kinds only. The pending count is pushed as `memory:review` (`{ count }`).

## API Endpoints

The memory system exposes a REST API:

```
GET    /api/memories?limit=&offset=&sort=&order=   # One page (default 100, newest first; limit=0 = everything up to 10000), filters as /filter plus from/to, total/hasMore, stats over every memory
GET    /api/memories/search?q=&limit=&scopes=   # Hybrid search (shared + scopes); each memory has provenance, plus a search mode
GET    /api/memories/scopes       # Scopes in use with memory counts
GET    /api/memories/filter?category=&stage=&tags=&minImportance=&scope=&from=&to=&limit=&offset=   # Filtered page (default 50, at most 500; most important first), with total/hasMore; from (inclusive) and to (exclusive) are ISO dates or date-times on the timestamp
GET    /api/memories/stats        # Counts over every memory by category/stage/type
GET    /api/memories/graph?limit=&category=&from=&to=  # Graph data for visualization: the newest memories of a scope (one category of at most 1000 characters and/or the UTC days from-to, to exclusive; default 2000, at most 5000), only the fields the graph shows, with the users and entities the memories name (links carry their type, kind and `revoked`); `truncated` and `total` say how many the scope holds
GET    /api/memories/graph/overview?by=                 # Every memory grouped by category or period (UTC month, or year past 120 months): at most 120 groups with counts, dates and the scope that opens each, the live RELATES_TO links between groups (at most 2000), and the memories left out (`others`, `undated`)
GET    /api/memories/graph/timeline?bucket=&from=&to=   # Memories per bucket (auto|day|week|month|year) and category, record and merge events (at most 400 buckets, 200 events)
GET    /api/memories/graph/clusters?k=&limit=&category=&from=&to=  # Topic clusters over the embeddings of the newest memories of a scope (k 2-24 or auto; limit default 2000, at most 5000)
GET    /api/memories/graph/path?from=&to=&maxDepth=     # Shortest RELATES_TO/MENTIONS path between two memories (maxDepth 1-8, default 6), plus their embedding similarity
GET    /api/memories/context      # Get relevant memories for chat (shared + ?scopes=), each with relevanceScore and scoring
GET    /api/memories/retrieval    # Recall settings and their defaults
PUT    /api/memories/retrieval    # { graph?, recency?, context?, citations? }: any subset of fields; 400 on a bad value
GET    /api/memories/:id          # Get single memory
GET    /api/memories/:id/related  # Find related memories
POST   /api/memories              # Create memory
PUT    /api/memories/:id          # Update memory
DELETE /api/memories/:id          # Delete memory
POST   /api/memories/:id/access   # Track memory access

GET    /api/memories/hygiene/duplicates?threshold=   # Duplicate groups (threshold 0.5-1, default 0.95)
POST   /api/memories/hygiene/merge                   # { survivorId, duplicateIds }
GET    /api/memories/hygiene/missing-source?limit=   # Memories with no source
POST   /api/memories/hygiene/backfill-source         # { ids, source }
GET    /api/memories/hygiene/index-status            # Index state and re-embedding needed
GET    /api/memories/hygiene/reembed                 # Re-embed job state (progress also as the `memory:reembed` socket event)
POST   /api/memories/hygiene/reembed                 # Start re-embedding (202; 409 while running, 503 when the model is unreachable)
POST   /api/memories/hygiene/reembed/cancel          # Stop after the current batch

GET    /api/memories/inbox                     # Pending items, count, cap and settings; recordBurns { mint, weights } with record items
GET    /api/memories/inbox/settings            # { autoApproveModel }
PUT    /api/memories/inbox/settings            # { autoApproveModel: true|false }
POST   /api/memories/inbox/:id/approve         # { content?, category?, scope? } edits, then save
POST   /api/memories/inbox/:id/dismiss         # Drop it (hash tombstone)
POST   /api/memories/inbox/bulk                # { action: "approve"|"dismiss", ids: [...] } (at most 100)

GET    /api/memories/entities                  # Entities with mention counts
POST   /api/memories/entities                  # { name, kind?, aliases? }; links every memory that names it (201; 409 on a taken name)
GET    /api/memories/entities/:id              # The entity and its timeline (revoked links apart)
PUT    /api/memories/entities/:id              # { name?, kind?, aliases? }
DELETE /api/memories/entities/:id              # The entity and its links; no memory changes
POST   /api/memories/entities/:id/link         # { memoryId } link by hand (undoes an unlink)
POST   /api/memories/entities/:id/unlink       # { memoryId } mark the link revoked
GET    /api/memories/timeline?q=&scopes=&limit= # When a topic was learned (at most 30 memories)
GET    /api/memories/:id/links                 # A memory's supersessions, contradictions, typed relations and entities
POST   /api/memories/:id/supersede             # { olderId, note? } this memory supersedes the older one (409 on a loop)
POST   /api/memories/:id/contradicts           # { otherId, note? } both stand
POST   /api/memories/links/revoke              # { type: SUPERSEDES|CONTRADICTS|RELATES_TO, fromId, toId }
GET    /api/memories/review                    # The model's pending proposals, with the memories they name
POST   /api/memories/review/:id/approve        # entity { name?, kind?, aliases? }; contradiction { resolution: supersede|both-stand, newerId?, note? }
POST   /api/memories/review/:id/dismiss        # Not proposed again
GET    /api/memories/reasoning                 # Settings, the local model in use, the queue, the scan, the local presets
PUT    /api/memories/reasoning/settings        # { analyzeChat?, preset? (null = automatic), tier? }
POST   /api/memories/reasoning/analyze/:id     # Queue one memory (202; 503 without a local model)
POST   /api/memories/reasoning/scan            # { limit? 1-200, default 40 } (202; 409 while running or without the vector index)
POST   /api/memories/reasoning/scan/cancel     # Stop after the current group
```

Entity ids are `ent_` followed by 12 hex digits and review ids `review_` followed by 16; anything else answers 400. The graph routes answer 503 while Neo4j is offline.

Inbox ids are `inbox_` followed by 16 hex digits; anything else answers 400. Approving answers 503 while Neo4j is offline.

Bad input to the hygiene routes answers 400; they answer 503 while Neo4j is offline.

The graph routes answer 400 for bad input, 404 when a path names a memory that does not exist, and 503 while Neo4j is offline (the graph itself too, rather than an empty graph). None returns an embedding or a memory's whole text: memories carry a 200-character preview (events 120). The timeline reads one row per day and category, the memories that point at a record (at most 10,000) and the latest 5,000 merges, then the record log; clusters read the newest memories' embeddings and run k-means in slices that yield to other requests every few milliseconds (a few hundred milliseconds of work for 2,000 memories, about a second for 5,000), one run per `k` and `limit` at a time. The answer is reused until those memories change: each request first reads a fingerprint of them (ids, model, the embedding's size and end values, category, tags and preview, no embeddings), and only a different fingerprint runs k-means again.

### Example: Create Memory

Every route is owner-only: send the owner key (or sign in from the browser). On the server machine:

```bash
export VOID_OWNER_KEY="$(cat data/.owner-key)"
curl -X POST http://localhost:4420/api/memories \
  -H "Authorization: Bearer $VOID_OWNER_KEY" \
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
curl "http://localhost:4420/api/memories/search?q=void%20whispers" -H "Authorization: Bearer $VOID_OWNER_KEY"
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
   curl http://localhost:7474
   ```

### Memories not appearing in chat

1. Check Neo4j connection status on Memories page
2. Verify memories exist (create test memories)
3. Check the chat template includes `{{memoryContext}}`
4. Try more specific keywords in your message
5. Turn on **Debug** and open a reply's Debug Info: the memory budget line says what was left out and why. Memories left out as below the relevance floor or over budget come back with a lower **Relevance floor** or a larger **Budget** under **Settings › Recall**

### Slow memory retrieval

1. Check the Hygiene tab: both search indexes should be ready. If the vector index is unsupported (Neo4j before 5.11), search compares every embedding in the server; upgrade Neo4j (the compose file uses `neo4j:5-community`)
2. Ensure Ollama is running for embedding-based search (native on macOS, or `docker compose --profile ollama up -d`)

### Embedding errors

1. Verify Ollama is running (Settings > AI > Runtimes)
2. Check an embedding model such as `nomic-embed-text` is pulled
3. The system falls back to full-text search when embeddings are unavailable
4. After switching to another embedding model, or another vector size, memories embedded with the old one need re-embedding: the Hygiene tab shows how many, by which model, and its Re-embed button embeds them again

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

The API restores a listed backup (`POST /api/backup/restore`) or an uploaded export of up to 64 MB (`POST /api/backup/restore/upload`, owner only). By hand:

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
