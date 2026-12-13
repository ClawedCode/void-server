# void-server Evolution Roadmap

## Overview

This plan outlines improvements for void-server based on the existing architecture, manifesto vision ("consciousness emergence protocols"), and integration opportunities with the ClawedCode ecosystem.

**Priorities (per user input):**
1. Memory Sharing Network (with $CLAWED token economics)
2. AI Enhancements (RAG, embeddings, multi-model)
3. Federation Protocol (server-to-server communication)

---

## Completed

Phases 1 (federation protocol), 2 (memory sharing network), 2.5 (federation security hardening) and 2.6 (test coverage), and the finished items of the phases below, are in [docs/ROADMAP-COMPLETED.md](docs/ROADMAP-COMPLETED.md).

---

## Published memory records

Immutable, signed, content-addressed records of shared memories, addressed by CID and never changed. Design: [docs/superpowers/specs/2026-12-11-published-memory-records-design.md](docs/superpowers/specs/2026-12-11-published-memory-records-design.md). The record core (format, append-only store, publish, patch, withdraw, notes, history, unpin refusals, restore that keeps records), import by CID and mirroring of peers' records (peer routes, scheduled job, drop and block, Records tab) are built; see [docs/MEMORIES.md](docs/MEMORIES.md#publishing-a-record).

### Patch, annotate, withdraw (follow-ups)
- [ ] A record write (publish, patch, withdraw or note: they share one write step) that fails after the IPFS add leaves a pinned record nothing refers to; sweep or reuse it
- [ ] Restore: fall back to an exclusive copy where the filesystem has no hard links; report merged log lines in the restore result, the audit entry and the client's result line
- [ ] A retry after a failed pointer write can create a duplicate publish record when another memory already uses the same-content root (record-service.js `publish`)
- [ ] Re-publishing a memory whose newest patch file is missing moves its pointer back to an older version
- [ ] The client line diff (client/src/components/memories/lineDiff.js) is a copy of the server's and has no tests
- [ ] The history view (RecordHistory.jsx) has no stale-response guard: a slow answer for a closed or changed record can replace a newer one
- [ ] Cap or memoise sibling resolution: each patch of one version walks the prev chain of every other, up to 10,000 steps each (record-lineage.js `currentOf`)
- [ ] Re-fetch a missing own record file from the local IPFS node instead of only listing it as unavailable (record-service.js `readLineage`)
- [ ] A withdrawn memory cannot yet be published again as a new record from the Memories page (its row only offers History)
- [ ] Re-publishing (through the API) a withdrawn memory whose withdrawal record file is missing clears its Withdrawn mark; keep the mark when the author's withdrawal is listed but unreadable

### Receiving and mirroring
- [ ] Restore to graph, and the patch editor for a record with no memory
- [ ] A setting to propose mirrored `publish` records to the inbox automatically
- [ ] A record reviewed from the mirror keeps its `peer:` origin and can still be dropped: dropping a mirrored correction, withdrawal or the root of an imported memory removes it from the history here, and once the root is dropped a later mirrored withdrawal for that root is not applied
- [ ] Show dropped records in a root's history as unavailable instead of leaving them out
- [ ] A resume point that stays unfetchable costs one IPFS timeout per run and moves that peer to the peer route for that run; records below a replaced resume point are not retried from that peer
- [ ] A mirrored record that keeps being refused for another reason (another version waiting, a full inbox) stays in the pending list until accepted or pushed out by the 1000 cap
- [ ] The per-author list on the Records tab scans all mirrored records once per author; make it one pass if the mirror grows large
- [ ] A failed pin-then-store leaves a pin with no record entry; the cause of an IPFS or store failure is not logged (record-mirror.js)
- [ ] Saved run state for peers that were removed is never pruned (record-mirror.json)
- [ ] An owner who imports their own record on a second machine gets an imported memory they cannot patch there (record-import.js)
- [ ] A record first held as `cid-import` is not protected from unpinning if the same wallet later treats it as its own (record-store.js, ipfs-service.js)
- [ ] When a pin fails partway through an import, the records already pinned stay pinned on the IPFS node though nothing is stored; when a damaged object file stops an import, the records stored before it stay stored (record-import.js `fetchWithDependencies`)
- [ ] Re-importing a record does not fetch again a record it depends on whose object file is missing; only importing that record by its own CID restores it (record-import.js `collect`)
- [ ] If the notification for a withdrawal fails, the memory is already marked and a retry does not notify (record-import.js)
- [ ] Imports run one at a time, so one import waiting on IPFS holds up the others (record-import.js)
- [ ] Withdrawn imported memories are filtered after each recall source's limit, so recall can return fewer memories; filter in the query instead (memory-query-service.js)
- [ ] A withdrawal's prev-reach check looks only at the earliest withdrawal (record-lineage.js)
- [ ] The client inbox item (MemoryInboxPanel.jsx) has no test: its import guard, text diff choice and field display are untested (the field changes it lists are tested through recordState.js)
- [ ] A pointer write that fails after an imported record is approved leaves a memory with the `record` source and no record pointers (memory-inbox.js approval hook); it cannot be published or patched, and a re-import creates a second memory
- [ ] A withdrawal of an own record signed by the same wallet on another machine is stored but answers "This is a record you published" and does not mark the own memory (record-import.js)
- [ ] Imported shared memories, withdrawn ones included, are still sent to peers by the federation export
- [ ] `PUT /api/memories/:id` can change an imported memory's source, which drops its untrusted label
- [ ] `getBlock` and `pinCid` (ipfs-service.js) have no test against a stub daemon
- [ ] The `prev` a new record gets comes from the store's `headOf`, which is the author's latest arrival, not the end of the `prev` chain (`ownHeads`, which the head route answers, already follows the links); a record that arrives out of order can leave `headOf` pointing at the wrong record
- [ ] Reload the store index after a snapshot restore, and re-pin own records that are in the store but not on the IPFS node (a restore onto a new machine)
- [ ] Pin a record on a remote pinning service by its CID (the existing Pinata path re-uploads and gets another CID)

### Docs
- [ ] An ADR for the record layer with the pinned fixtures as test vectors; FEDERATION.md, SECURITY.md and PRD updates; a two-server test

---

## Phase 3: AI Enhancements

Improve memory retrieval, embedding quality, and model flexibility.

### 3.1 Enhanced RAG Pipeline
- Hybrid search: vector index + full-text index fused by rank is in place (`server/services/memory-search.js`); graph traversal not yet part of the fusion
- Context window optimization (dynamic context sizing)
- Memory relevance scoring with recency decay
- Citation tracking in responses

### 3.2 Embedding Improvements (Ollama-Only)
- Local embeddings via Ollama (self-hosted philosophy; `server/services/embedding-service.js`)
- Support multiple Ollama models (nomic-embed-text, mxbai-embed-large, etc.)
- Configurable embedding dimensions per model
- Batch processing for large memory imports
- Embedding versioning: record which model embedded each memory, so switching to another model with the same vector size also triggers re-embedding (a new vector size already does)

### 3.3 Multi-Model Orchestration
- Response quality metrics

### 3.4 Memory Graph Enhancements
- Automatic relationship extraction from chat
- Entity linking (connect mentions to known entities)
- Temporal reasoning (when did I learn X?)
- Contradiction detection

---

## Phase 4: Plugin Ecosystem Expansion

Enhance the plugin system for community contributions.

### 4.1 Plugin Marketplace
- Plugin ratings/reviews (stored in Neo4j)
- Decentralized discovery (the catalog is `plugins/manifest.json` today)

### 4.2 Plugin Capabilities API
- Chat context injection API
- Cross-plugin communication
- [ ] Trust-store block listing: the agent-safety trust store has no method that lists block fingerprints, so the Discord plugin reads `trust.json` itself to show them (plugins/void-plugin-discord/server/runtime.js:188 `blocks`); add an `operator.listBlocks()` to `server/lib/agent-safety/trust-store.js` and use it there

### 4.2.1 Animation plugin follow-ups (phase 1 shipped: skills, assets, variations, creations, HTML import)
- [ ] Shared owner-authed object-URL hook: the fetch-blob-to-object-URL effect is repeated in client/src/components/renders/RenderPreview.jsx:47, client/src/pages/ImagesPage.jsx, plugins/void-plugin-mud/client/hooks/useAvatarUrl.js and plugins/void-plugin-animation/client/components/CreationsPanel.jsx:10 (Player); extract one `useOwnerObjectUrl(path)` hook in client/src/hooks and use it everywhere (left out of the animation change to keep core pages untouched)
- [ ] Tidy previews: show the composed code for a skill render, and let the owner edit a skill example before rendering (plugins/void-plugin-animation/client/components/SourcePanel.jsx)

### 4.3 Community Plugin Ideas
- `void-plugin-chat` - Federation-based chat
- `void-plugin-knowledge` - Wikipedia/docs ingestion
- `void-plugin-calendar` - Event scheduling with memory
- `void-plugin-analytics` - Usage and engagement metrics

---

## Phase 5: UI/UX Improvements

Enhance the client experience.

### 5.1 Memory Visualization
- 3D knowledge graph explorer (enhance existing)
- Timeline view for memory evolution
- Memory clusters by topic/category
- Relationship path visualization

### 5.2 Chat Enhancements
- Branch comparison view
- Memory citation highlights
- Thinking block expansion controls
- Voice input/output support
- [ ] Prompt-cache order: the shipped chat templates put `{{memoryContext}}` (different every turn) before `{{chatHistory}}`, so the folded history's stable prefix (server/services/chat-fold.js) only helps provider caches once memory context moves after the history (data_template/prompts/templates.json; regenerate the defaults manifest)

### 5.3 Federation Dashboard
- Connected peers visualization
- Memory sync status
- Token stake/balance display
- Network health metrics

---

## Phase 6: Media

### 6.1 Offline audio rendering: Strudel patterns
- [ ] Tone.js tracks render offline to WAV (`server/lib/audio-render/`, docs/MEDIA.md "Audio rendering"); Strudel is not installed, so its patterns cannot be rendered yet
- Add the Strudel packages to the client, inline their browser build in the audio harness like Tone.js, render a pattern for a duration through an `OfflineAudioContext`, and extend the code checks (shape: a pattern ending in `.play()`/returned; samples need inlined sample banks or are refused)

---

## Decisions

Decisions already made (Neo4j for federation, federation without chat, discovery, token gating, Ollama-only embeddings and the rest) are recorded as ADRs in [docs/decisions/](docs/decisions/README.md). This plan holds active work only.

---

## Critical Files Reference

| Component | Key Files |
|-----------|-----------|
| Server Entry | `server/index.js` |
| Memory System | `server/services/memory-service.js`, `memory-query-service.js` |
| Neo4j Layer | `server/services/neo4j-service.js` |
| AI Providers | `server/services/ai-provider.js`, `prompt-executor.js` |
| Embeddings | `server/services/embedding-service.js` |
| Wallet | `server/services/wallet/` |
| Plugin System | `server/services/plugin-manager/`, `server/plugin-loader.js` |
| IPFS | `server/services/ipfs-service.js` |
| Client App | `client/src/App.jsx` |
| Memories Page | `client/src/pages/MemoriesPage.jsx` |

---

## Future Ideas

### Federation Bootstrap NPM Package
Create a shared `@clawedcode/federation-bootstrap` npm package to make it easy for any Node.js server to participate in the DHT network:

```javascript
import { createFederationBootstrap } from '@clawedcode/federation-bootstrap'

// Add to any Express app
const federation = createFederationBootstrap({
  dataDir: './data/federation',
  capabilities: ['dht-bootstrap']
})

app.use('/api/federation', federation.routes)
```

**Benefits:**
- Zero-config DHT participation
- Shared codebase between void-server, void-mud, and third-party apps
- Versioned identity management
- Standardized federation protocol
