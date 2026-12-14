# 0017. Every memory records the model that embedded it

**Status:** Accepted

## Context

Memory search compares a query's embedding with each memory's. Vectors from two models live in different spaces: comparing them gives a number, not a similarity. Until now the server only noticed a model change when the vector size changed ([ADR 0010](0010-ollama-only-embeddings.md)): it re-created the vector index and counted memories of the old size as needing re-embedding. A switch between two models of the same size, such as `nomic-embed-text` and `embeddinggemma` (both 768), went unseen, and search went on ranking memories with vectors the new model never made ([#287](https://github.com/ClawedCode/void-server/issues/287)). The same issue asks for more models, shorter vector sizes per model, and batch embedding for large imports, all still on Ollama only.

## Decision

1. **The model is recorded with the vector.** Every write of `m.embedding` also writes `m.embeddingModel`, the model's name without Ollama's `:latest` tag (`server/services/embedding-service.js` `modelKey()`). A memory needs re-embedding when it has no embedding, one of another size, or one recorded as another model's (`NEEDS_EMBEDDING` in `server/services/memory-indexes.js`). Updates never take the field from a request, and a vector answered after the model was switched is dropped instead of being recorded under the new name.
2. **Model changes are announced.** The embedding service tells listeners when the endpoint, model or size changes; the index service then sizes the vector index for the new model and counts again, so the Hygiene tab shows the work at once and names the models the old vectors came from.
3. **Old vectors are attributed once, not relabelled.** Memories embedded before this have no recorded model. The first time Neo4j connects with this version, the configured model is stored once in the graph (`(:EmbeddingVersioning {key: 'legacy'})`, `MERGE ... ON CREATE`), and every embedding without a recorded model counts as that model's from then on: the best evidence available, since a same-size switch could not be noticed before. It is decided once, whether or not Ollama answered at that start, so a later switch can never relabel old vectors as the new model's. No memory is rewritten; re-embedding records the model on each. A numbered data migration could not do this, because those run before Neo4j is reachable. A restore brings each embedding back with its model, and clears the model on the node for an embedding from an export made before models were recorded.
4. **Shorter vectors only where the model was trained for them.** A small catalog (`server/services/embedding-models.js`) lists known Ollama embedding models with their native size, context and Matryoshka sizes. The owner can pick one of those sizes per model (`embeddingModels` in `data/ai-providers.json`); the server truncates each vector and scales it back to unit length, so the result does not depend on the Ollama version. Models outside the catalog work at their native size; truncating a model that was not trained for it would quietly ruin recall, so it is refused.
5. **Large imports write first and embed in batches.** A bulk approval in the memory inbox saves its memories without embeddings and hands them to the existing resumable re-embed job, which sends 32 texts per model request. A failed batch is retried text by text, so one text the model refuses does not stop the rest.

## Consequences

- A model switch, of any size, now leaves a visible count on Memories › Hygiene until the owner re-embeds. Re-embedding stays an explicit click: it can take a while on a large graph and the owner may be trying a model out.
- Between a same-size switch and the re-embed, memories embedded by the old model are left out of vector search and of near-duplicate detection (`memory-indexes.sameModel`, [#340](https://github.com/ClawedCode/void-server/issues/340)); full-text search and the graph still find them. The vector index picks its nearest neighbours before that filter, so while part of the index is the old model's a query asks it for proportionally more (`memory-indexes.vectorCandidates`: the wanted count times indexed ÷ current-model memories, at most 2000).
- A backup restored from an older version is handled by the same rules, and a restore counts again. A graph cleared by a restore loses the `EmbeddingVersioning` node, and the next start takes the model configured then.
- Adding a model to the catalog is one line; the catalog's sizes are suggestions, the server always measures the real size with a probe.

Sources: [#287](https://github.com/ClawedCode/void-server/issues/287), [MEMORIES.md](../MEMORIES.md#embedding-models).
