# 0010. Embeddings come from Ollama only

**Status:** Accepted

## Context

Semantic memory search needs embeddings for every memory. Hosted embedding APIs would send every memory off the machine and make the vector index depend on a paid provider.

## Decision

- Ollama is the only embeddings backend (`server/services/embedding-service.js`; model from the embeddings assignment or `OLLAMA_EMBEDDING_MODEL`, default `nomic-embed-text`).
- Chat can use other harnesses and backends; embeddings cannot.

## Consequences

- Memories stay local; Ollama must be installed for semantic search (chat works without it). `npm run doctor` and System Health check that Ollama answers and the model is pulled.
- A model with a new vector size re-creates the vector index; Memories › Hygiene re-embeds existing memories in batches. Memories also record which model embedded them, so a switch to a model of the same size is caught too ([0017](0017-embedding-model-versioning.md)).

Sources: `PLAN.md` (former "Decisions Made": embeddings), [AI-PROVIDERS.md](../AI-PROVIDERS.md).
