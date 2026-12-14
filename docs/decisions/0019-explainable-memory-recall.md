# 0019. Memory recall is explainable: graph in the fusion, decay shielded by importance, budgeted context, cited replies

**Status:** Accepted

## Context

Chat recalled a fixed five memories from a vector and full-text search fused by rank, plus a few by user, category and recent importance, merged by fixed relevance bands. The graph's own links between memories played no part in search, age played no part in ranking, the number of memories ignored how long they were, and nothing recorded which memories a reply actually used. The project's memory is append-only and meant to resist decay, and its actions are meant to be verifiable: recall should not quietly bury old memories, and a reply should say what it drew on.

## Decision

- **Graph as a third ranked list.** The best results of the vector and text fusion seed a one- or two-step traversal along `RELATES_TO` and `CITES`. Neighbours are scored by the seed's share of the best fused score times the path's edge scores and fused with the other two lists by weighted reciprocal rank fusion (graph weight 0.5 by default). Rank fusion keeps the three signals comparable without calibrating their raw scores, and the weight keeps a linked memory below a direct hit. Every memory on a path passes the scope and withdrawn filters, not only the endpoint. Each step keeps the best 20 neighbours per seed and a second step expands only those, so a densely linked memory costs one pass over its links; a `Memory.id` index serves the seed lookups.
- **Recency decay shielded by importance.** `score = match × (1 − strength × (1 − recency) × (1 − importance))` with an exponential half-life. Age only lowers a score, by at most `strength`, and an important memory does not fade: nothing is dropped for being old, which keeps decay a ranking signal rather than forgetting.
- **Token budget instead of a count.** Chat sends the best memories that fit a token budget (characters / 4, the estimate chat folding already uses), after the headings and wrappers are paid for, with a count cap and a relevance floor relative to the best memory, and borrows from the history budget while a folded chat's history is short. No model context windows are tracked: the estimate is the same everywhere, which keeps the budgets comparable, and the owner can tune them.
- **Citations by server-issued labels.** Memories in the prompt are labelled `[M1-k3f9]`, ..., with a tag drawn per message so memory text cannot forge a citation; the model is asked to cite labels, and the reply is parsed for that message's labels only, never rewritten. The message stores every memory that was in its prompt with `cited`, the bracket spans and a text preview, so the record of what a reply drew on outlives later edits to the memory.
- **Explainable and tunable.** Each result carries its provenance (ranks and scores per list, the graph path) and each recalled memory its scoring parts; the debug view shows the budget and what it left out. All knobs live in one owner-only settings file (`data/memories/retrieval.json`) edited from Memories › Settings › Recall.

## Consequences

- A memory can be recalled through a link alone, and densely linked memories gain weight; Memories › Maintenance's smart connect and memory-to-memory citations now shape recall.
- Ranking now changes with time even when nothing is written; a memory of importance 1 is the way to keep something always at full weight.
- The number of memories in a prompt varies by turn; long memories cost more of the budget than short ones.
- Citation accuracy depends on the model following the instruction. "In context" and "cited" are recorded separately so the chat never claims more than it knows. Highlighting the cited spans in the chat is left to the client ([#297](https://github.com/ClawedCode/void-server/issues/297)).

Sources: [#286](https://github.com/ClawedCode/void-server/issues/286), [MEMORIES.md](../MEMORIES.md#hybrid-search), `server/services/memory-search.js`, `memory-scoring.js`, `memory-citations.js`.
