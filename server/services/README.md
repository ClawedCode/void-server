# server/services

Business logic behind the Express routes in `server/routes/`. Shared helpers live in `server/lib/` and `server/utils/`.

| Domain | Where |
|--------|-------|
| AI harnesses, backends, presets, jobs, usage ledger, response quality (signals, report, bench) | `ai/`, `ai-provider.js`, `providers/` |
| Prompts | `prompt-service.js`, `prompt-executor.js`, `prompt-stages.js`, `prompt-history.js` |
| Output policy | `policy-service.js` |
| Chat | `chat-service.js`, `chat-tree.js`, `chat-fold.js`, `chat-settings.js`, `plugin-context.js` and `plugin-context-settings.js` (plugin chat context), `speech-service.js` (local dictation: whisper.cpp, `lib/speech/`) |
| Memory graph (Neo4j) | `memory-*.js`, `embedding-service.js`, `embedding-models.js`, `neo4j-service.js`, `neo4j-launcher.js`, `neo4j-export.js` |
| MCP server | `mcp/` |
| Federation (identity, peers, DHT, relay, memory and audio sync, marketplace, token gate, the Overview snapshot) | `federation/` (the protocol itself: identity, DHT, endpoint checks, the relay client's connection, in `packages/federation-bootstrap/`) |
| Published records and canons (signed, append-only; ADR 0014, 0028) | `federation/records/`, `federation/canons/` |
| IPFS | `ipfs-service.js` (memory pinning: `federation/memory-ipfs-service.js`) |
| Wallet and ritual signing | `wallet/` (its HTTP routes: `server/routes/wallet.js`) |
| Plugin install, updates, catalog; signed plugin listings and reviews and their IPFS pins | `plugin-manager/`, `plugin-manager/statements/` |
| Plugin capabilities (`ctx.services.*`, wired by `server/plugin-loader.js`), including the plugin bus (`plugin-bus.js`, `bus-client.js`), chat context providers (`plugin-chat-context.js`) and plugin messages to federation peers (`plugin-federation.js`; sealed envelopes are opened by `federation/secure-message.js`) | `plugin-api/` |
| Image generation | `imagegen/` |
| Audio | `audio-library-service.js`, `audio-render-service.js`, `audio-engine-service.js` (the engine registry: Tone.js, Strudel), `audio-samples-service.js` (Strudel sample files in `data/audio/samples/`), `soundtrack-analysis-service.js` |
| Media render, analysis, ffmpeg, HTML render | `media-render-service.js`, `media-analysis-service.js`, `ffmpeg-service.js`, `render-service.js`, `browser-service.js`, `chrome-finder.js` |
| Local models | `ollama-service.js` |
| Owner access and secrets | `owner-key-service.js`, `owner-password-service.js`, `secrets-service.js`, `audit-log.js` |
| Network exposure, Tailscale | `exposure-service.js`, `tailscale-service.js`, `tailscale-fake.js` |
| Jobs and queues | `scheduler.js`, `slot-queue-store.js` |
| Notifications and incidents | `notifications.js`, `core-notices.js`, `incident-service.js`, `client-errors.js` |
| Health, features, version and updates | `health-service.js`, `health-probes.js`, `feature-registry.js`, `version-service.js`, `update-control.js`, `pm2-service.js` |
| Backups | `backup-service.js`, `backup-snapshots.js` |
| Dashboard, API explorer, walkthroughs, moods | `dashboard-layout.js`, `api-catalog.js`, `walkthrough-service.js`, `mood-loader.js` |

Unit tests live in `tests/unit/`; a few sit next to their module as `*.test.js`.
