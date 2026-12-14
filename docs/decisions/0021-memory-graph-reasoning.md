# 0021. Memory graph reasoning: entities, supersession and contradictions by review, never by deletion

**Status:** Accepted

## Context

The memory graph held memories and untyped `RELATES_TO` links. It could not say who or what a memory was about, when something was first learned, or that a newer memory replaced an older one, and nothing noticed two memories disagreeing. The manifesto asks for a memory that is append-only ("never deleted, only annotated, contextualized, or superseded"), that keeps how knowledge evolved, that runs on the owner's own machine, and whose significant changes are verifiable. A model that silently rewrites or prunes the graph would break all three.

## Decision

- **Entities as an index, linked deterministically.** `(:Entity {id, name, kind, aliases})` with `(:Memory)-[:MENTIONS {by, at, revokedAt}]->(:Entity)`. A memory that names an entity or an alias as a whole word is linked on every write (`by: 'match'`): deterministic, explainable and free. The owner adds entities by hand; the model can only propose new ones. Unlinking marks the link `revokedAt` instead of deleting it, so matching never makes it again and the history stays. Deleting an entity removes the index entry and its links, never a memory.
- **Supersession and contradiction are links, not edits.** `(newer)-[:SUPERSEDES]->(older)` keeps both memories unchanged; `(a)-[:CONTRADICTS]->(b)` records that both stand, with the owner's note; typed `RELATES_TO {kind: supports|elaborates}` records support. Every link carries `by` (owner, or model for a proposal the owner approved), `at`, an optional note, and is revoked by a mark, never removed. Supersession refuses loops.
- **Recall keeps the past and says it is past.** A superseded memory is still recalled, at half its score and marked "(superseded on DATE by newer understanding)" in the prompt; graph search follows `SUPERSEDES` (weight 1) and `CONTRADICTS` (0.5) so a match on an old understanding brings the newer one. Revoked links are never followed. Hiding superseded memories would lose the evolution the manifesto asks to keep; ranking them down keeps the current understanding first.
- **The model proposes, the owner decides.** A local model (a preset whose backend family is `local`, Ollama or Splash, at a loopback or private endpoint; the call chain runs with `fallback: false` so a cloud fallback can never be reached) reads a memory next to its nearest neighbours and proposes relations, supersessions, contradictions and new entities. Memories saved from chat are analysed automatically (on by default, one call each, a serial queue); the owner can analyse any memory and scan the graph for contradictions (pairs at cosine 0.7–0.95 from the vector index: closer is Hygiene's duplicate range). Proposals wait in a review queue (`data/memories/graph-review.json`, shown in the Inbox); a pair or entity name is decided once and tombstoned, and every pair a scan judged is remembered apart so the next scan reaches new pairs. Memory text is untrusted data in the prompt; the reply is parsed strictly and an entity is proposed only when its name is in the text.
- **Someone else's memory is dated by when it arrived.** A memory from a peer, the marketplace or a record carries its sender's timestamp, which can say anything (2099). The server records `receivedAt` on every memory it writes; the model, the review and "which is newer" use it for imported memories, an import with no received date is never the newer one, and the review never suggests that an imported memory replaces the owner's: that takes an explicit, confirmed choice.
- **Time is the recorded timestamp.** "When did I learn X?" is a hybrid search kept to direct matches above a floor and sorted by `timestamp`, with each memory's supersession state; entities get the same timeline. The MCP server exposes it as `memory_timeline`.

## Consequences

- Nothing the model says reaches the graph without an approval, so analysis is safe to run by default but its proposals need the owner's attention; the queue is capped at 200 and refuses new proposals while full rather than dropping pending ones.
- Without a local model the reasoning is unavailable (and says so); entities, links and timelines work without one. A cloud-only setup gets no automatic contradiction detection, by design.
- Revoked links and unlinked mentions accumulate as history. They are exported and restored with backups (export version 1.3), so the record of what was decided and undone survives.
- Timestamps are when a memory entered the graph, not when the fact became true; an imported memory keeps the timestamp it was proposed with.
- Federation and records do not carry entities or links yet: they stay local to the server that made them.

Sources: [#289](https://github.com/ClawedCode/void-server/issues/289), [MEMORIES.md](../MEMORIES.md#entities-links-and-timelines), `server/services/memory-entities.js`, `memory-links.js`, `memory-graph-review.js`, `memory-reasoning.js`, `memory-timeline.js`.
