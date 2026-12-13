# Roadmap: Completed Milestones

This file captures completed roadmap items from the former `PLAN.md`. Open work is in [GitHub issues](https://github.com/ClawedCode/void-server/issues).

## Phase 1: Federation Protocol Foundation (Complete)
- Server Identity & Discovery
  - `federation-service.js` with Ed25519 keypairs
  - `GET /api/federation/manifest`
  - Routes mounted in `server/index.js`
- DHT-Based Peer Discovery
  - `dht-service.js` Kademlia-style DHT
  - 256-bit node IDs, K-buckets, XOR distance
  - Bootstrap config, FIND_NODE, announce, refresh
- Peer Management (Neo4j)
  - `peer-service.js` with trust levels and health checks
  - Trust graph queries + trust score
- Secure Communication
  - ed2curve conversion + TweetNaCl box encryption
  - Signed messages + challenge-response verification

## Phase 2: Memory Sharing Network (Complete)
- Memory Export/Import Protocol
  - `memory-sync-service.js` with standardized schema
  - SHA-256 content hashing + dedup
  - Selective export + delta sync
- $CLAWED Token Integration
  - `token-gate-service.js` with tiered access
  - Balance checks via Solana RPC
- Memory Marketplace
  - Quality scoring + reputation tiers
  - Attribution chains
- IPFS Memory Distribution
  - Pinning + collections
  - Import by CID + Pinata integration

### Token Mechanics (Write-Gating Model)
| Action | Token Requirement |
|--------|-------------------|
| Read shared memories | 500K $CLAWED balance (disciple threshold) |
| Write to egregore | Stake, burn, or spend $CLAWED |
| Report bad data | Slash contributor's stake |

**Write Options:**
- Stake: lock tokens as collateral (recoverable if memory stays valid)
- Burn: permanently destroy tokens (strongest commitment signal)
- Spend: transfer tokens to treasury (funds development)

## Bootstrap Node Deployment
- `BOOTSTRAP_MODE` for lightweight DHT-only deployments
- One-click Render.com deployment via `render.yaml`
- Default bootstrap nodes configured in DHT service

## v0.17.0: Token-Gated Federation Auth (Complete)

### void-mud
- Signature verification + token-gated relay auth
- Stateless 7-day HMAC session tokens
- REST auth endpoint + bootstrap memory endpoints

### void-server
- Wallet moved from plugin to core
- Relay client auth + session persistence
- Bootstrap push/fetch for memories

### Auth Flow
1. void-server connects to relay
2. Reuse cached session if valid
3. Otherwise sign auth message with wallet
4. Relay verifies signature + CLAWED balance
5. Relay issues 7-day token; void-server persists locally
6. void-server registers with session token

### Configuration
- CLAWED mint: `ELusVXzUPHyAuPB3M7qemr2Y2KshiWnGXauK17XYpump`
- Treasury: `HHj6pCU5Y7ThymSAwqJmJrvAb9YvmEyf8ghr2jFFyv13`
- Threshold: 500,000 CLAWED

## Phase 2.5: Federation Security Hardening (Complete, v0.17.0)

Audit of 2026-01-28 ([findings](SECURITY-AUDIT-FEDERATION-2026-01-28.md)); every finding remediated:

- Critical: federation routes lacked authN/authZ (peer tampering, memory exfiltration and injection)
- Critical: token-gated endpoints bypassed through a feature-name mismatch
- High: SSRF via peer add and DHT endpoints
- High: DHT node id spoofing and routing table poisoning
- Medium: challenge-response replay and signing-oracle risk
- Medium: memory sharing ignored trust and accepted unsigned content by default
- Medium: import and embedding DoS without limits
- Low: wallet format not validated in the token-gate middleware

Remediation:

- Federation auth middleware (admin, peer, local) for `/api/federation/*`, using the shared `safeEqual` and loopback check
- Token gate feature mapping fixed; unknown features fail closed; wallet format validated
- Peer endpoints validated, private addresses blocked by default (SSRF)
- DHT: `nodeId == sha256(publicKey)` checked on announce, push and lookup; signed, timestamped announcements required
- Challenge-response: issued challenges tracked with a TTL, replays rejected
- Trust gating: verified or trusted peers only for memory export, import and sync
- Signed memories required on import by default
- Payload size limits and rate limiting on federation routes
- Federation and hardening E2E scenarios (SSRF, signatures, trust gating, rate limits)

Settings it introduced include `DHT_REQUIRE_SIGNED_ANNOUNCEMENTS`, `FEDERATION_TRUST_GATING`, `FEDERATION_REQUIRE_SIGNATURES`, `FEDERATION_MAX_BODY_SIZE` and `FEDERATION_MAX_MEMORY_IMPORT_SIZE`; the current federation settings are in `.env.example` and [FEDERATION.md](FEDERATION.md).

## Phase 2.6: Test Coverage Expansion (Complete)

- Backup and restore, memory CRUD and wallet E2E scenarios (`tests/e2e/features/backup/`, `memories/`, `wallet/`)
- The `node:test` unit suite (`npm run test:unit`), now the main safety net: run on every PR together with the boot smoke test, with Node's built-in coverage (`npm run test:unit:coverage`), fake embedder, Neo4j, HTTP and clock helpers, and the repo-wide guards in `tests/unit/guards/`
- The nightly API E2E workflow against a lite-mode server (`.github/workflows/e2e-api.yml`)

## Phase 3: AI Enhancements (Completed Items)

- Hybrid memory search: vector and full-text indexes fused by rank (`server/services/memory-search.js`)
- Re-embed action: a model with a new vector size re-creates the vector index and reports how many memories need re-embedding; Memories › Hygiene re-embeds them in resumable batches with progress over the socket (`server/services/memory-reembed.js`)
- Multi-model orchestration: presets assigned per feature (chat, embeddings) with a tier per call, ordered fallback chains between presets, and a usage ledger with tokens and cost per preset, backend, feature and plugin ([AI-PROVIDERS.md](AI-PROVIDERS.md))

## Phase 4: Plugin Ecosystem (Completed Items)

- Plugin catalog (`plugins/manifest.json`) with install from a GitHub release, git URL or zip, staged updates and update notifications (`server/services/plugin-manager/`)
- Version compatibility: `minServerVersion` in the manifest
- Capability contracts: plugins declare capabilities and get only those services on `ctx` ([PLUGINS.md](PLUGINS.md#capabilities)), including read-only memory access (`memory`)

## Phase 5: UI/UX (Completed Items)

- Theme debt: the kit's `ProgressBar` replaces the hand-rolled progress bars in the audio render and renders views
