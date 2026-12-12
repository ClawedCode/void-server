# void-server Evolution Roadmap

## Overview

This plan outlines improvements for void-server based on the existing architecture, manifesto vision ("consciousness emergence protocols"), and integration opportunities with the ClawedCode ecosystem.

**Priorities (per user input):**
1. Memory Sharing Network (with $CLAWED token economics)
2. AI Enhancements (RAG, embeddings, multi-model)
3. Federation Protocol (server-to-server communication)

---
## Security Audit (Federation + Memory Sharing)

Latest audit: **2026-01-28**. Full findings in `docs/SECURITY-AUDIT-FEDERATION-2026-01-28.md`.

**Status: ✅ All findings remediated** (Phase 2.5 complete)

### Findings Summary
- Critical: federation routes lack authN/authZ (peer tampering + memory exfil/injection)
- Critical: token-gated endpoints bypassed due to feature-name mismatch
- High: SSRF via peer add + DHT endpoints
- High: DHT nodeId spoofing / routing table poisoning
- Medium: challenge-response replay/signing oracle risk
- Medium: memory sharing ignores trust and allows unsigned content by default
- Medium: potential import/embedding DoS without limits
- Low: wallet format not validated in token-gate middleware

### Phase 2.5: Federation Security Hardening ✅ COMPLETE
- [x] Add federation auth middleware (admin vs peer vs local) for `/api/federation/*`
- [x] Fix token gate feature mapping; fail closed on unknown features
- [x] Validate/allowlist peer endpoints; block private IPs by default (SSRF protection)
- [x] DHT: verify `nodeId == sha256(publicKey)` on announce/push/lookup
- [x] DHT: require signed announcements (with timestamp + signature verification)
- [x] Challenge-response: track issued challenges + TTL; reject replays
- [x] Trust gating: require verified/trusted peers for memory export/import/sync
- [x] Require signed memories by default on import (`FEDERATION_REQUIRE_SIGNATURES`)
- [x] Add payload size limits + rate limiting for federation routes
- [x] Validate wallet format in token gate middleware
- [x] Add federation E2E regression coverage + coverage reporting workflow
- [x] Add hardening-specific E2E tests (SSRF, signatures, trust gating, rate limits)
- [x] `server/middleware/federation-auth.js:15-26`: replace private `safeEqual` (compares string length, so multi-byte input makes `timingSafeEqual` throw) and `isLoopbackAddress` (misses `127.x.y.z`) with `safeEqual` from `server/services/owner-key-service.js` and the loopback regex in `server/middleware/require-owner.js` (now exported as `isLoopbackAddress`)

**Configuration:**
- `DHT_REQUIRE_SIGNED_ANNOUNCEMENTS`: Set to `false` to allow unsigned announcements (default: true)
- `FEDERATION_TRUST_GATING`: Set to `false` to disable trust level checks (default: true)
- `FEDERATION_REQUIRE_SIGNATURES`: Set to `false` to allow unsigned memory imports (default: true)
- `FEDERATION_RATE_LIMIT_WINDOW_MS`: Rate limit window in ms (default: 60000)
- `FEDERATION_RATE_LIMIT_MAX`: Max requests per window (default: 60)
- `FEDERATION_RATE_LIMIT_MEMORY_MAX`: Max memory ops per window (default: 10)
- `FEDERATION_MAX_BODY_SIZE`: Max body size in bytes (default: 5MB)
- `FEDERATION_MAX_MEMORY_IMPORT_SIZE`: Max import body size (default: 10MB)

---

## Phase 1: Federation Protocol Foundation ✅ COMPLETE

Completed. Details: `docs/ROADMAP-COMPLETED.md`.

---

## Phase 2: Memory Sharing Network ✅ COMPLETE

Completed. Details: `docs/ROADMAP-COMPLETED.md`.

---

## Phase 3: AI Enhancements

Improve memory retrieval, embedding quality, and model flexibility.

### 3.1 Enhanced RAG Pipeline
- **File:** `server/services/rag-service.js` (new)
- Hybrid search: vector index + full-text index fused by rank is in place (`server/services/memory-search.js`); graph traversal not yet part of the fusion
- Context window optimization (dynamic context sizing)
- Memory relevance scoring with recency decay
- Citation tracking in responses

### 3.2 Embedding Improvements (Ollama-Only)
- **File:** `server/services/embedding-service.js` (modify)
- Local embeddings via Ollama (self-hosted philosophy)
- Support multiple Ollama models (nomic-embed-text, mxbai-embed-large, etc.)
- Configurable embedding dimensions per model
- Batch processing for large memory imports
- Embedding versioning (re-embed on model change)
- [x] Re-embed action: a model with a new vector size re-creates the vector index and reports the count of memories to re-embed; Memories › Hygiene re-embeds them (`POST /api/memories/hygiene/reembed`, `server/services/memory-reembed.js`: batched, resumable, progress over the socket)

### 3.3 Multi-Model Orchestration
- **File:** `server/services/ai-orchestrator.js` (new)
- Model routing based on task type
- Fallback chains (try Claude → OpenAI → local)
- Cost tracking per provider
- Response quality metrics

### 3.4 Memory Graph Enhancements
- Automatic relationship extraction from chat
- Entity linking (connect mentions to known entities)
- Temporal reasoning (when did I learn X?)
- Contradiction detection

**Key Files to Modify:**
- `server/services/prompt-executor.js` (integrate RAG)
- `server/services/memory-query-service.js` (hybrid search)
- `config/ai-providers.json` (multi-model config)

---

## Phase 4: Plugin Ecosystem Expansion

Enhance the plugin system for community contributions.

### 4.1 Plugin Marketplace
- **File:** `server/services/plugin-marketplace-service.js` (new)
- Plugin discovery registry (JSON file or decentralized)
- Version compatibility checking
- Automatic update notifications
- Plugin ratings/reviews (stored in Neo4j)

### 4.2 Plugin Capabilities API
- Define capability contracts for plugins
- Memory access API for plugins
- Chat context injection API
- Cross-plugin communication
- [ ] Trust-store block listing: the agent-safety trust store has no method that lists block fingerprints, so the Discord plugin reads `trust.json` itself to show them (plugins/void-plugin-discord/server/runtime.js:188 `blocks`); add an `operator.listBlocks()` to `server/lib/agent-safety/trust-store.js` and use it there

### 4.2.1 Animation plugin follow-ups (phase 1 shipped: skills, assets, variations, creations, HTML import)
- [ ] Visual review loop: sample frames of a finished render (`server/lib/media-quality` contact sheet), ask a vision-capable model (`ai` capability, frames as `images`) whether it matches the skill's intent, and on a fail rebuild the code with the skill's SKILL.md as context and render again, bounded attempts, owner approval still required (plugins/void-plugin-animation/server/workspace.js)
- [ ] Shared owner-authed object-URL hook: the fetch-blob-to-object-URL effect is repeated in client/src/components/renders/RenderPreview.jsx:47, client/src/pages/ImagesPage.jsx, plugins/void-plugin-mud/client/hooks/useAvatarUrl.js and plugins/void-plugin-animation/client/components/CreationsPanel.jsx:10 (Player); extract one `useOwnerObjectUrl(path)` hook in client/src/hooks and use it everywhere (left out of the animation change to keep core pages untouched)
- [ ] Tidy previews: show the composed code for a skill render, and let the owner edit a skill example before rendering (plugins/void-plugin-animation/client/components/SourcePanel.jsx)

### 4.3 Community Plugin Ideas
- `void-plugin-chat` - Federation-based chat (from Void-Chat patterns)
- `void-plugin-knowledge` - Wikipedia/docs ingestion
- `void-plugin-calendar` - Event scheduling with memory
- `void-plugin-analytics` - Usage and engagement metrics

---

## Phase 5: UI/UX Improvements

Enhance the client experience.

### 5.0 Theme Debt
- Move the hardcoded colors in `LEGACY_COLOR_FILES` (`client/eslint.config.js`: branch tree overlay, mood audio timeline, federation graph, memories page and graph, logs page) to theme variables, then drop the list
- [ ] Use the kit's `ProgressBar` for the hand-rolled progress bars in `client/src/components/audio/TrackRender.jsx` and `client/src/components/renders/RenderList.jsx` (same markup; left out of the re-embed change to keep it scoped)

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

## Implementation Order

### Completed ✅

1. **Federation Protocol Foundation** (Phase 1) - v0.16.0
2. **Memory Sharing Network** (Phase 2) - v0.16.0
3. **Federation Security Hardening** (Phase 2.5) - v0.17.0

### In Progress

4. **Test Coverage Expansion** (Phase 2.6)
   - Improving E2E coverage for audio, Neo4j, and IPFS features

### Upcoming

5. **AI Enhancements - RAG** (Phase 3.1-3.2)
   - Hybrid search, embedding improvements
   - Files: 2 new services, modify existing

6. **Multi-Model & Orchestration** (Phase 3.3-3.4)
   - Model routing, fallback chains
   - Files: 1 new service, provider modifications

7. **Plugin Marketplace** (Phase 4.1-4.2)
   - Discovery registry, version compatibility
   - Files: 1 new service, plugin system enhancements

8. **Offline audio rendering: Strudel patterns**
   - Tone.js tracks render offline to WAV (`server/lib/audio-render/`, docs/MEDIA.md "Audio rendering"); Strudel is not installed, so its patterns cannot be rendered yet
   - Add the Strudel packages to the client, inline their browser build in the audio harness like Tone.js, render a pattern for a duration through an `OfflineAudioContext`, and extend the code checks (shape: a pattern ending in `.play()`/returned; samples need inlined sample banks or are refused)

---

## Architecture Decisions

### Why Neo4j for Federation?
- Already the memory store
- Native graph traversal for relationship queries
- Can store peer relationships and trust graphs
- Existing backup/restore infrastructure

### Why Not Full Chat Integration?
- User specified federation-only approach
- Keep void-server focused on AI memory
- Void-Chat can remain separate for messaging
- Server-to-server focus enables memory sharing without user chat complexity

### Token Economics Rationale (Write-Gating)
- **500K threshold for read**: Creates baseline demand, aligns with disciple tier
- **Stake/burn/spend to write**: Multiple commitment paths for contributors
- **Slash for bad data**: Community governance with economic consequences
- **Treasury spend option**: Sustainable funding for network development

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

## Decisions Made

- **Discovery**: DHT-based (decentralized, Kademlia-style)
- **Token threshold**: 500K $CLAWED for read access (disciple level)
- **Write access**: Stake, burn, or spend $CLAWED
- **Embeddings**: Ollama-only (self-hosted)

---

## Completed Milestones

Completed milestones have been moved to `docs/ROADMAP-COMPLETED.md` to keep this plan focused on active work.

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

### Next Up
- [ ] Complete test coverage expansion (Phase 2.6)
- [ ] Phase 3: AI Enhancements (RAG, embeddings, multi-model)

---

## Test Coverage Improvement Plan

**Current Coverage:** 50.82% statements, 57.13% branches, 47.31% functions
**Previous:** 48.78% statements, 56% branches, 44.39% functions
**Target:** 70% statements, 65% branches, 60% functions

Full analysis: `docs/TEST-COVERAGE-GAPS.md`

### Recent Improvements
| Service | Before | After |
|---------|--------|-------|
| backup-service.js | 10.3% | 69.97% |
| token-gate-service.js | 44.3% | 90.65% |
| federation-service.js | 31.1% | 61.93% |

### Remaining Critical Gaps (< 25% coverage)
| Service | Coverage | Action |
|---------|----------|--------|
| audio-fingerprint.js | 15.85% | Add audio dedup tests (requires ffmpeg) |
| audio-sync-service.js | 20.71% | Add federated audio sync tests |
| ffmpeg-service.js | 23.03% | Add video/audio processing tests |
| audio-library-service.js | 24.6% | Add template library tests |

### Phase 2.6: Test Coverage Expansion
- [x] Add backup/restore E2E tests (`tests/e2e/features/backup/`) - coverage 10% → 70%
- [x] Add memory CRUD E2E tests (`tests/e2e/features/memories/`) - 18 new API tests
- [x] Add wallet operation tests (`tests/e2e/features/wallet/`) - 14 new API tests
- [ ] Add audio system tests (`tests/e2e/features/audio/`) - requires ffmpeg
- [ ] Add Neo4j integration tests (for @requires-neo4j scenarios)
- [ ] Add IPFS integration tests (for @requires-ipfs scenarios)

**Coverage Progress:** 48.78% → 50.82% statements (+2.04%)
