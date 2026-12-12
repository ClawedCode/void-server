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
