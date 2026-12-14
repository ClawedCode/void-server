# 0026. Memory visualization is computed on the owner's machine, bounded, and read-only

**Status:** Accepted

## Context

The Visualization tab drew the newest 2,000 memories as one React mesh and one line object each, and laid them out with an all-pairs force simulation on the main thread: 2,000 nodes cost four million pair checks per step, three hundred steps, and a React re-render of every node on every step. It could not show thousands of memories, and it showed only one picture of the graph: no history of how it grew or changed, no grouping by meaning, no way to ask how two memories connect. The roadmap (issue #296) asked for an enhanced 3D explorer, a timeline of memory evolution including patches and supersessions, clusters by topic or category, and relationship paths.

The manifesto sets the constraints: memory is append-only ("never deleted, only annotated, contextualized, or superseded"), each participant runs their own instance with local embeddings and LLM, and the point of keeping history is to learn "not just what it knows, but how its knowledge evolved". A hosted analytics service, a remote embedding or clustering call, or a view that rewrites the graph would each break one of those.

## Decision

**Everything is computed on the owner's server or in their browser, from data already there, and nothing is written.**

- **Rendering and layout in the browser.** Memories are one instanced mesh, users another, all edges one line-segments buffer, with per-instance colors and sizes. The force layout runs in a Web Worker on typed arrays; repulsion only acts within a cutoff, found through a spatial hash, so a step costs about O(nodes + edges). Positions reach the scene through a ref and are copied into GPU buffers once per change, never through React state. Grouped layouts pull each node toward an anchor on a sphere, one per category or topic. Filters and the time cutoff only hide instances, so they never re-run the layout. Measured on a 5,000-memory fixture in headless Chrome: the graph appears within a second, settles in about four seconds and then renders at 60 fps.
- **Topics from the local embeddings, in the server process.** Spherical k-means (greedy k-means++ start with a fixed seed, so the same graph gives the same topics) over the embeddings of the graph's memories. Embeddings never leave the server, not even to the browser: the client gets cluster labels and assignments. The run yields to the event loop every two million multiplications, in seeding as in the passes (no pause above about 15 ms on the fixture), concurrent requests for the same `k` and size share one run, and the answer is reused until a fingerprint of the clustered memories (ids, model, embedding size and end values, category, tags, preview) changes. A topic is named by the tags, failing those the words, that set it apart (lift over the rest of the graph), not by a language model: naming stays local, instant and deterministic. Only embeddings of the most common model and size are clustered (vectors of two models do not compare, [0017](0017-embedding-model-versioning.md)); the rest are counted so the owner can re-embed them.
- **The timeline reads history that already exists.** Memory creation comes from one Cypher aggregation per day and category; changes come from the records held for each published record, resolved by the same lineage rules as its history ([0014](0014-published-memory-records.md)), and the `mergedAt` mark Hygiene merges leave. Only the root author's patches and withdrawal count, so a record someone else signed never shows a memory as patched or withdrawn; notes from anyone are shown with their signer. A patch is shown as superseding the version before it, and the lineage's current version as current. Record events are dated when they reached this server, since that is when this server's knowledge changed. No new history store was added.
- **Paths are one bounded Neo4j shortest-path query** over `RELATES_TO` and `MENTIONS`, at most 8 steps. When there is no path, the answer still says how similar the two memories are by meaning, since a missing link is not missing kinship.
- **Every route is owner-only, read-only and bounded** (5,000 memories, 400 buckets, 200 events, depth 8), and answers 503 while Neo4j is offline instead of an empty graph.

## Consequences

- No new dependency: three.js, react-three-fiber and drei were already in the client; k-means is about a hundred lines in `server/lib/kmeans.js`.
- The graph still shows only the newest 5,000 memories; the timeline covers all of them. A larger graph would need level-of-detail or server-side aggregation, not more of the same.
- Topic quality follows the embedding model and the tags. Auto k (about √(n/2), at most 12) can merge two small topics; the owner can pick k. Clusters are cached by that fingerprint, so an edit that changes it shows up the next time the topics are opened; one that changes none of those fields (the end of a long text, without re-embedding) does not.
- A merge shows only the latest merge into each memory, because that is what the graph keeps; earlier merges remain in the audit log.

Sources: `client/src/lib/graphLayout.js`, `client/src/lib/memoryGraph.js`, `client/src/components/memories/` (`VisualizationTab.jsx`, `MemoryGraph3D.jsx`, `graphLayout.worker.js`, `MemoryTimeline.jsx`, `MemoryClusters.jsx`, `MemoryPathPanel.jsx`), `server/services/memory-graph-views.js`, `server/lib/kmeans.js`, `server/routes/memory-graph.js`, [MEMORIES.md](../MEMORIES.md#visualization-tab), [SECURITY.md](../SECURITY.md#memory-graph-views).
