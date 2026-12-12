# Federation Guide

This guide explains how to connect void-server instances and share memories across the federation network.

## Overview

Federation enables multiple void-server instances to:
- Discover and connect to each other
- Share memories across the network
- Build trust relationships between peers
- Pin memories to IPFS for decentralized storage

## Connection Methods

void-server supports two federation modes:

| Mode | Best For | Requirements |
|------|----------|--------------|
| **Relay** (default) | Home users, NAT/firewall environments | None - just run void-server |
| **DHT** (legacy) | Public servers with static IPs | `PUBLIC_URL` environment variable |

## WebSocket Relay (Recommended)

The relay mode is **NAT-friendly** - peers connect through a central relay hub without exposing their IP addresses or requiring port forwarding.

### How It Works

```
                    void-mud (Relay Hub)
                    ┌─────────────────┐
                    │  WebSocket Hub  │
                    │  - Peer registry│
                    │  - Msg routing  │
                    └────────┬────────┘
              ┌──────────────┼──────────────┐
              │ WSS          │ WSS          │ WSS
              ▼              ▼              ▼
         void-server    void-server    void-server
           (NAT)          (NAT)         (public)
```

1. When void-server starts, it connects outbound to the relay hub (void-mud.onrender.com)
2. The relay hub notifies all connected peers when someone joins/leaves
3. Signed memories and audio you publish go to the hub, which tells connected peers that new ones are available
4. Syncing with one particular peer is a direct HTTPS request to that peer: see [Relay-only peers](#relay-only-peers)

### Automatic Peer Discovery

With relay mode, **peers are discovered automatically**. When another void-server connects to the same relay hub, both instances immediately see each other in the Federation UI.

No manual peer configuration needed!

### Relay-only peers

A peer discovered through the relay that has no public address is listed with the endpoint `relay://<serverId>`. The hub tells you that it exists and whether it is online; it does not carry requests to it. For such a peer:

- Syncing memories or audio with it, verifying it and sending it a secure message answer at once with `This peer is reachable only through the relay; direct sync needs a reachable address` (or `verification`, `a secure message`). Nothing is sent.
- Health comes from its presence on the relay, not from pings.

To sync with it directly, the peer needs an address you can reach (`PUBLIC_URL`, port forwarding or a reverse proxy); add it by that URL ([Method 1](#method-1-endpoint-url)). A peer added by URL keeps that address when it is also seen on the relay.

Why requests are not relayed: the hub names the sender of every relayed message and hands out each relay-only peer's public key, and such a peer cannot complete challenge-response verification (that is an HTTP exchange). Sync through the hub would therefore rest on the hub's word for who is asking and whose key is whose, which is weaker than what the HTTP path enforces (signed identity, trust level, blocks, size limits). The unused client code for it (request, chunked transfer and broadcast senders) was removed rather than left half-working.

Messages other peers relay to this server are still answered, behind the same gate as the HTTP routes: a blocked peer is refused, and the data messages (`audio_query`, `audio_share`) need a peer at `verified` or `trusted` that put its signed identity in the payload (`requesterSignature`, `requesterTimestamp`, see [Trust Gating](#trust-gating)). A chunked payload that is not JSON or is larger than `FEDERATION_MAX_BODY_SIZE` is refused. Tracks that arrive in an `audio_share` are checked and held for review like any other import ([Sharing Audio](#sharing-audio)).

### Check Relay Status

**Via the UI:**
1. Navigate to **Federation** in the sidebar
2. The **Relay Network** card shows:
   - Connection status (Connected/Disconnected)
   - Relay hub URL
   - Number of online peers
   - List of currently connected peer IDs

**Via API:**
```bash
curl http://localhost:4420/api/federation/relay/status

# Response:
{
  "success": true,
  "mode": "relay",
  "relayEnabled": true,
  "connected": true,
  "relayUrl": "https://void-mud.onrender.com",
  "connectedPeers": 2,
  "peers": [
    { "serverId": "void-a1b2c3d4", ... },
    { "serverId": "void-e5f6g7h8", ... }
  ]
}
```

That is what any caller gets. An admin caller (you: the web UI, or `curl` on the machine that runs the server, see [Access Control](#access-control)) also gets `authWallet` and `availableWallets` (the address and label of the wallet used to sign in to the relay and of every wallet that could be), and `discipleInfo` (that wallet's $CLAWED balance and tier). The same holds for the `relay` part of `GET /status`. No balance is looked up for other callers.

### Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `RELAY_URL` | `https://void-mud.onrender.com` | Custom relay hub URL |
| `FEDERATION_MODE` | `relay` | Set to `dht` for legacy DHT mode |

## Security Hardening (v0.17.0+)

Federation includes multiple security layers to protect against malicious peers and attacks.

### Access Control

`/api/federation/*` is the one API prefix that is not behind the owner sign-in, because peers call it server-to-server. Each route therefore belongs to one of five groups:

| Group | Routes | Who may call |
|-------|--------|--------------|
| Public discovery and status | `/manifest`, `/identity`, `/ping`, `/status`, `/peers` (GET), `/peers/neo4j*` (GET), `/dht/status`, `/dht/nodes`, `/dht/bootstrap-nodes` (GET), `/relay/status`, `/memories/bootstrap/status`, the `stats` and sync-state routes, the marketplace contributor and attribution reads, `/token-gate/config`, `/token-gate/check`, `/token-gate/challenge` | Anyone (or any holder of the peer token when `FEDERATION_AUTH_MODE` is set) |
| Peer protocol | `/verify/respond`, `/message`, `/dht/announce` (with a signed body), `/dht/peer-push`, `/dht/find-node` | Peers; each checks a signature or validates its input |
| Peer data transfer | `/memories/export`, `/memories/import`, `/audio/export`, and the `memory_*` / `audio_*` message types of `/message` | Peers at trust level `verified` or `trusted` (see Trust Gating) |
| Token-gated reads | `/gated/memories/export`, `/gated/audio/export` | Anyone who proves a wallet that holds enough $CLAWED (see [Token-Gated Access](#token-gated-access)) |
| Owner actions | Everything else: adding, removing, trusting and blocking peers, `/peers/connect-by-id`, `/verify-peer`, `/secure-message`, `/test-crypto`, `/dht/bootstrap`, `/dht/lookup/:nodeId`, `/dht/announce` (no body), `/memories/sync/:peerId` (and `/preview`), `/memories/publish`, `/memories/bootstrap/push|fetch`, `/audio/import`, `/audio/sync/:peerId`, `/audio/publish`, `/gated/memories/import`, `/gated/memories/sync/:peerId`, `/gated/audio/import`, `/gated/audio/sync/:peerId` (admin role first, then the wallet proof), every `/ipfs/*` route except `/ipfs/stats`, the marketplace writes, `/marketplace/top-memories`, `/marketplace/memory/:id/quality`, relay and identity settings | The owner only: admin role |

The public status routes leave out what only the owner should read unless the caller has the admin role: `/relay/status` and the `relay` part of `/status` omit the wallets this server holds, the relay auth wallet and its balance and tier, and the peer reads under `/peers/neo4j` omit `blockReason` (that a peer is blocked stays visible in its `trustLevel`).

The admin role is required even with `FEDERATION_AUTH_MODE=off`. A caller has it when it is one of:

- **The owner**: the request carries the owner key or a device session (the web UI attaches it to every request), or `ADMIN_TOKEN`.
- **A local caller**, unless `FEDERATION_AUTH_ALLOW_LOCAL=false`: the connection comes from this machine, no proxy header (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`) names a client elsewhere, the `Host` header names this machine (`localhost`, `127.0.0.1`, `[::1]`) and an `Origin` header, if a browser sent one, is a loopback origin. A request relayed by a reverse proxy on the same host, a DNS-rebinding page and a cross-site form post are therefore not local. With `TRUST_PROXY` set, the client address Express derives from the trusted proxy chain is used.
- **`FEDERATION_ADMIN_TOKEN`** as a bearer token, when `FEDERATION_AUTH_MODE` is set.

The `curl http://localhost:4420/...` examples in this guide for owner actions work as written on the machine that runs the server. From anywhere else add `-H "Authorization: Bearer <owner key>"`.

### DHT Security

| Variable | Default | Description |
|----------|---------|-------------|
| `DHT_REQUIRE_SIGNED_ANNOUNCEMENTS` | `true` | Require Ed25519 signed DHT announcements |

When enabled, all DHT announcements must include:
- Timestamp (max 5 minutes old)
- Node ID matching `sha256(publicKey)`
- Valid Ed25519 signature

### Trust Gating

| Variable | Default | Description |
|----------|---------|-------------|
| `FEDERATION_TRUST_GATING` | `true` | Require trusted peers for memory operations |
| `FEDERATION_ALLOW_UNSIGNED_PEERS` | `false` | Accept a `requesterId` without a signature while `FEDERATION_AUTH_MODE` is off (for peers older than 0.17.0) |

When enabled, memory and audio export and memory import require the requesting peer to have `verified` or `trusted` trust level. The same holds for the encrypted `/message` types that move data (`memory_query`, `memory_share`, `audio_query`, `audio_share`) and for data messages that arrive through the relay: being in the peer list is not enough. Local and admin requests bypass this check.

The peer names itself (`requesterId` in the body, or the `X-Federation-Server-Id` header) and must prove it in every auth mode: it signs `{serverId, timestamp}` with its server key and sends `X-Federation-Signature` and `X-Federation-Timestamp` (or `requesterSignature` and `requesterTimestamp` in the body). The signature is checked against the public key on record for that peer and is good for 5 minutes. Peers send it since 0.17.0. A peer on an older version gets `401 Peer identity signature required`; `FEDERATION_ALLOW_UNSIGNED_PEERS=true` lets it through while `FEDERATION_AUTH_MODE` is off, at the cost that anyone can then name a verified peer.

A blocked peer is refused by all of these, also with `FEDERATION_TRUST_GATING=false` (see [Blocking](#blocking)).

### Memory Signing

| Variable | Default | Description |
|----------|---------|-------------|
| `FEDERATION_REQUIRE_SIGNATURES` | `true` | Require signed memories on import |

When enabled, imported memories and audio tracks must have valid Ed25519 signatures. Unsigned or improperly signed ones are rejected and listed in the import's `signatureErrors`.

### Rate Limiting

| Variable | Default | Description |
|----------|---------|-------------|
| `FEDERATION_RATE_LIMIT_WINDOW_MS` | `60000` | Rate limit window in milliseconds |
| `FEDERATION_RATE_LIMIT_MAX` | `60` | Max requests per window |
| `FEDERATION_RATE_LIMIT_MEMORY_MAX` | `10` | Max memory operations per window |

### Payload Size Limits

| Variable | Default | Description |
|----------|---------|-------------|
| `FEDERATION_MAX_BODY_SIZE` | `5242880` | Max JSON body (5MB) for `/message`, `/secure-message`, `/audio/import` and `/gated/audio/import` |
| `FEDERATION_MAX_MEMORY_IMPORT_SIZE` | `10485760` | Max JSON body (10MB) for `/memories/import` and `/gated/memories/import` |

Both accept 1 KB to 100 MB. Other federation routes keep the 100 kB core default. The limits are applied by the app-wide JSON parser (`server/middleware/body-parser.js`); a larger body gets `413`.

The same limits cap what this server reads back from another server (`server/services/federation/peer-http.js`): `FEDERATION_MAX_MEMORY_IMPORT_SIZE` for a memory export it pulls from a peer or the relay hub, `FEDERATION_MAX_BODY_SIZE` for every other answer. A larger answer, or one that is not JSON, counts as a failed request.

### SSRF Protection

Outbound peer requests automatically block:
- Private IP ranges (10.x.x.x, 172.16-31.x.x, 192.168.x.x)
- Localhost (127.x.x.x)
- Link-local addresses (169.254.x.x)

## DHT Mode (Legacy)

DHT (Distributed Hash Table) mode requires peers to have public URLs and direct connectivity. Use this if you're running servers with static public IPs.

### Enable DHT Mode

```bash
# In .env
FEDERATION_MODE=dht
PUBLIC_URL=https://your-server.com:4420
```

Outside DHT mode the DHT never starts: `GET /dht/status` reports `enabled: false`, `GET /dht/nodes` is empty, and the routes that act on the DHT (`/dht/bootstrap`, `/dht/announce`, `/dht/peer-push`, `/dht/find-node`, `/dht/lookup/:nodeId`, `/peers/connect-by-id`) answer `409` with `DHT is disabled`.

## Bootstrap Nodes (DHT Mode)

Bootstrap nodes are the entry points to the DHT network. They help new nodes discover existing peers via DHT routing.

### How It Works

1. When void-server starts, it connects to known bootstrap nodes
2. Bootstrap nodes share their routing tables with the new node
3. The new node can now discover and connect to other peers via DHT lookup
4. Once connected to any peer, DHT queries can find any other node in the network

### Deploy Your Own Bootstrap Node

Deploy a lightweight bootstrap node with one click:

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/ClawedCode/void-server)

Bootstrap nodes run in "Bootstrap Mode" which:
- Enables only federation/DHT endpoints
- Disables memory storage, AI, plugins, and other features
- Uses minimal resources (~50MB RAM)
- Works on Render.com's free tier

### Configure Bootstrap Nodes

Add known bootstrap nodes to your local configuration:

```bash
# Via API
curl -X POST http://localhost:4420/api/federation/dht/bootstrap-nodes \
  -H "Content-Type: application/json" \
  -d '{"endpoint": "https://your-bootstrap.onrender.com", "name": "My Bootstrap"}'

# Or edit the config file directly
# data/federation/bootstrap-nodes.json
[
  { "endpoint": "https://void-bootstrap-1.onrender.com", "name": "Primary" }
]
```

The file holds only your custom nodes; the built-in ClawedCode node is always added in code (see `server/services/federation/bootstrap-nodes.js`). Relay-mode peer discovery uses the same list, so `/dht/bootstrap-nodes` works in either mode.

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `BOOTSTRAP_MODE` | `false` | Enable lightweight bootstrap mode |
| `PORT` | `4420` | Server port |
| `PUBLIC_URL` | auto | Your server's public URL (for federation) |

## Getting Your Connection Info

### Via the UI

1. Navigate to **Federation** in the sidebar
2. In the **Server Identity** card, you'll see:
   - **Server ID**: Your unique identifier (e.g., `void-a1b2c3d4`)
   - **Public Key**: Your Ed25519 public key for cryptographic verification
3. Click **Copy Connection Info** to copy all details as JSON

### Via API

```bash
# Get your server manifest
curl http://localhost:4420/api/federation/manifest

# Response:
{
  "success": true,
  "manifest": {
    "serverId": "void-a1b2c3d4",
    "publicKey": "base64-encoded-public-key",
    "version": "0.16.0",
    "capabilities": ["memory", "neo4j", "ipfs", "wallet"]
  }
}
```

## Connecting to a Peer

You can connect to peers using two methods:

### Method 1: Endpoint URL

The most reliable method - requires the peer's full URL.

**Via the UI:**
1. Go to **Federation** in the sidebar
2. In the **Add Peer** card, select **Endpoint URL** tab
3. Enter the peer's endpoint URL (e.g., `https://peer.example.com:4420`)
4. Click **Connect**

**Via API:**
```bash
curl -X POST http://localhost:4420/api/federation/peers \
  -H "Content-Type: application/json" \
  -d '{"endpoint": "https://peer.example.com:4420"}'
```

### Method 2: Node ID (DHT Lookup)

Connect using the peer's DHT Node ID - useful when you don't have their endpoint.

**Via the UI:**
1. Go to **Federation** in the sidebar
2. In the **Add Peer** card, select **Node ID (DHT)** tab
3. Enter the Node ID (full 64-character hex, or partial for local matches)
4. Click **Lookup**

**Via API:**
```bash
# Look up a node by ID
curl http://localhost:4420/api/federation/dht/lookup/abc123def456...

# Connect by Node ID
curl -X POST http://localhost:4420/api/federation/peers/connect-by-id \
  -H "Content-Type: application/json" \
  -d '{"nodeId": "abc123def456..."}'
```

**How DHT Lookup Works:**
- **Partial IDs** (< 64 chars): Searches locally known peers by prefix match
- **Full IDs** (64 chars): Uses Kademlia DHT routing to find the node across the network
- Once found, the peer's endpoint is retrieved and connection is established automatically

> **Note**: DHT lookup requires the target node to have been discovered through the network. For first-time connections between isolated networks, use the endpoint URL method.

## Sharing Connection Info

To let someone connect to your server, share:

1. **Your endpoint URL** - The URL where your server is accessible
   - For local network: `http://your-local-ip:4420`
   - For internet: Your public URL or domain

2. **Your connection info** (optional, for verification):
   ```json
   {
     "serverId": "void-a1b2c3d4",
     "publicKey": "your-base64-public-key",
     "endpoint": "https://your-server.com:4420"
   }
   ```

### Network Requirements

For peers to connect to you:
- Your server must be reachable from their network
- Port 4420 (or your configured port) must be accessible
- For internet peers: configure port forwarding or use a reverse proxy

## Trust Levels

Peers progress through trust levels based on interactions:

| Level | Description |
|-------|-------------|
| `unknown` | New peer, not yet verified |
| `seen` | Peer has been contacted |
| `verified` | You verified the peer: it signed your server's challenge with the key on record (see [Verification](#verification)) |
| `trusted` | Manually trusted or high reputation |
| `blocked` | Blocked from federation |

Trust and the protected flag are always local decisions: they come from your own actions (verify, trust, block) and the built-in bootstrap configuration, never from a manifest or peer list another node sends. A remote node can't make itself, or anyone it lists, `trusted`.

Automatic paths only ever raise trust: a peer seen on the relay or reached by node ID becomes `seen`, and a bootstrap node your configuration marks trusted becomes `trusted`. Nothing automatic makes a peer `verified`: that takes your verification of it, or you setting the level by hand. None of these paths lowers a level you set, and health checks and pings never change trust.

### Verification

Verification is something your server does to a peer, at your request: the **Verify** button in the peer list, or `POST /api/federation/verify-peer`. A peer cannot verify itself.

1. Your server makes a random 32-byte challenge for this one request. It is not stored: it is gone when the request is answered, fails or times out (10 seconds).
2. It posts `{ challenge, serverId }` (your server's ID) to the peer's `/api/federation/verify/respond`.
3. The peer signs `{ purpose: "void-federation-peer-verification", challenge, verifier, responder }` with its server key, where `verifier` is the ID you sent and `responder` its own ID, and returns `{ protocol: 2, response, serverId, publicKey }`.
4. Your server checks `response` against the public key it already holds for that peer, over the challenge it sent and both server IDs. The `serverId` and `publicKey` in the answer are only compared with the record, never taken from it.

Only a valid signature raises the peer to `verified` (a `trusted` peer stays `trusted`). Because the challenge is new each time and the signature names both servers, an answer cannot be replayed later, passed off as another peer's, or used at another server. When verification fails, trust is left alone and the answer says why: the peer did not answer, a different server answered at its address, its signature does not match the key on record, it runs an older release, or it is reachable only through the relay (verification is a direct HTTP exchange).

`/verify/respond` changes nothing on the server that answers it. The `/verify/challenge` and `/verify/complete` routes of earlier releases, which let a caller raise its own trust level, are gone.

**Mixed versions.** Earlier releases (0.17.5 and older) answer `/verify/respond` with a signature over `{ challenge, timestamp }` and do not send the timestamp, so nobody else can check it:

| You run | The peer runs | Verifying the peer |
|---------|---------------|--------------------|
| this release | this release | works as above |
| this release | 0.17.5 or older | fails with `The peer runs an older release whose answer cannot be checked`. Verify it again once it is updated, or set its trust level by hand if you know the peer by other means |
| 0.17.5 or older | this release | fails with `Failed to get challenge from peer` (the old flow starts at the removed `/verify/challenge`). The old flow marked a peer verified without checking any signature, so nothing is lost |

Peers that an older release marked `verified` keep that level after you update. Verify them again, or lower the level, if you did not check them yourself.

### Key changes

Trust belongs to the public key a peer was added with. When the relay, a bootstrap node's peer list, the DHT or an endpoint you add reports a known server ID with a different public key, the report is ignored, the peer keeps its key, address and trust, and you get a notification (adding by endpoint answers `409` instead). If the peer really has a new key, remove it and add it again, or enter the key yourself with `POST /api/federation/peers/neo4j`. Two cases take a new key: that owner call, and a bootstrap node from your configuration that still answers at the endpoint on record. Either way the peer's trust starts again (from the level you pass, or the one the bootstrap configuration gives) and a block stays.

### Blocking

Blocking is the owner's decision and only the owner undoes it:

- A blocked peer is refused wherever trust is checked: memory and audio export and import, every encrypted `/message` and relayed message, and memory and audio sync (this server neither pulls from it nor imports what it signed).
- Nothing automatic changes a blocked peer: not bootstrap discovery (even for a node the configuration marks trusted), a relay join, a DHT announcement, verification (`/verify-peer` answers that the peer is blocked) or health checks.
- Setting a trust level on a blocked peer answers `409`: unblock it first. Unblocking puts the peer back at `unknown`.
- Deleting a blocked peer keeps the block (in `data/federation/removed-blocks.json`), so the peer is blocked again when discovery brings it back. Unblock it, before or after deleting, to forget the block.

A block applies to a server ID. A server that generates a new identity is a new, `unknown` peer.

### Where peers are stored

Peers, with their trust level and health score, live in `data/federation/peers.json`. That file is authoritative: every trust check reads it, and adding, removing, trusting, blocking and health scoring all write it first, whether or not Neo4j is running. The `/peers/neo4j` routes keep their name but read and write this same store.

Neo4j holds a copy (`FederationPeer` nodes) for the trust graph, peer statistics and trust relationships. Each change is copied to it at once. While Neo4j is unreachable the copy falls behind; it is reconciled in full the next time Neo4j answers a peer change, a Federation page load or the 5-minute health check, and `POST /api/federation/peers/neo4j/sync` does it on request. Reconciling makes the nodes match `peers.json`, including removals.

Two cases go the other way, once: a block, a `seen` level or a peer that an earlier version wrote to Neo4j only is taken into `peers.json` the first time the copy is reconciled, and if `peers.json` is missing at startup the peers, blocks included, are restored from Neo4j.

The health score moves by one rule everywhere: up 0.05 for a successful check, ping or message, down 0.1 for a failed one or when the peer leaves the relay. It never changes trust.

### Managing Trust

```bash
# Verify a peer (it must sign your server's challenge with the key on record)
curl -X POST http://localhost:4420/api/federation/verify-peer \
  -H "Content-Type: application/json" \
  -d '{"serverId": "void-b2c3d4e5"}'

# Block a peer
curl -X POST http://localhost:4420/api/federation/peers/neo4j/void-b2c3d4e5/block \
  -H "Content-Type: application/json" \
  -d '{"reason": "Spam"}'

# Unblock a peer
curl -X POST http://localhost:4420/api/federation/peers/neo4j/void-b2c3d4e5/unblock
```

## Sharing Memories

Only `shared` memories are exported, pinned or listed in the marketplace; memories scoped to a space or a person never leave the server (see [MEMORIES.md](MEMORIES.md#scopes)). Imported memories are held in the memory review inbox (Memories → Inbox) until you approve them; nothing from a peer is written to the graph or recalled before that.

### Export Memories

```bash
# Export all memories (with signature for verification)
curl -X POST http://localhost:4420/api/federation/memories/export \
  -H "Content-Type: application/json" \
  -d '{"limit": 100}'

# Export by category
curl -X POST http://localhost:4420/api/federation/memories/export \
  -H "Content-Type: application/json" \
  -d '{"category": "emergence", "limit": 50}'

# Export high-importance memories
curl -X POST http://localhost:4420/api/federation/memories/export \
  -H "Content-Type: application/json" \
  -d '{"minImportance": 0.8}'
```

### Import Memories

```bash
# Preview import (dry run)
curl -X POST http://localhost:4420/api/federation/memories/import \
  -H "Content-Type: application/json" \
  -d '{"exportData": {...}, "dryRun": true}'

# Import memories (held in the memory inbox for review)
curl -X POST http://localhost:4420/api/federation/memories/import \
  -H "Content-Type: application/json" \
  -d '{"exportData": {...}}'
```

An import answers `held` (memories now waiting in the inbox) and `imported: 0`; `notHeld` lists memories the inbox did not take (`duplicate-pending`, `recently-decided` for text approved or dismissed in the last 30 days, or `inbox-full`). Approving a federated memory records its content hash and source peer, so later syncs skip it.

### Delta Sync with Peer

```bash
# Sync only new memories since last sync
curl -X POST http://localhost:4420/api/federation/memories/sync/void-b2c3d4e5
```

## Sharing Audio

An audio track is Tone.js code: playing one runs it in your browser, in a sandboxed frame that cannot read the app's storage or call the API as you ([SECURITY.md](SECURITY.md#audio-preview)). Tracks are exported and imported with `/audio/export`, `/audio/import` and `/audio/sync/:peerId` (Audio › Sharing in the UI), or arrive from a `verified` or `trusted` peer as an `audio_share` message. However a track arrives, the same rules apply before anything is stored:

- **The export** must carry a manifest signed by a known peer that is not blocked (or by this server, for your own export). With `FEDERATION_REQUIRE_VERIFIED_PEERS=true` the peer must be `verified` or `trusted`, as for memory imports.
- **Each track** needs a plain id (`[A-Za-z0-9_-]`, at most 80 characters: the form library ids have), code of at most 200 KB, a mood that is a plain label, a SHA-256 content hash, and a valid wallet signature of that hash. `FEDERATION_REQUIRE_SIGNATURES=false` admits unsigned tracks, as it does unsigned memories. A track that fails a check is listed in the answer's `errors` or `signatureErrors` and the rest of the import goes on.
- **The local id** is `fed_<24 hex>`: a hash of the sending server's id and the track's id there. Nothing the sender wrote becomes part of a file name, the track's files (`<id>.js`, `<id>.json`) are written only to `data/audio/library/`, and the same remote track always maps to the same local one. Tracks imported by earlier versions keep the id they have (`fed_<server>_<remote id>`).
- **The source** is recorded on the track: `source: "federation"` and `provenance` (`sourceServerId` from the signed manifest, never from the track's own claim, `originalId`, `contentHash`, `importedAt`, and `signer` when a signature was verified). The sender's fingerprint is not kept.

**Review.** An imported track is stored with `review: { "status": "pending" }` and is shown in the library with a Review badge instead of a player. Until you approve it (the Approve button on the track's page, or `POST /api/audio/library/:trackId/approve`, owner only, audited as `audio.library.approve`) it is not played in the browser, not rendered and not exported or published again; you can read its code, and deleting it is the way to dismiss it. Approving takes the track's fingerprint from its code on this server, as for a track you saved yourself. Tracks imported before this review existed wait for approval too. At most 200 tracks wait at once; further ones are refused until you approve or delete some.

Why tracks have no separate inbox like memories do: an imported memory would be recalled into model prompts on its own, so it is kept out of the graph until approved. A track does nothing on its own: nothing selects or runs library code automatically, and the only things that execute it are the player, the renderer and a peer that receives it, which are exactly the three things a pending track is barred from. So the hold lives on the track in the library, where its code can be read, rather than in a second store. Unlike the memory inbox, deleting a pending track leaves no tombstone: a peer can offer it again on a later sync.

## Token-Gated Access

Memory sharing can be gated by $CLAWED token balance:

| Action | Required Tier | Token Balance |
|--------|--------------|---------------|
| Read shared memories | DISCIPLE | 500,000 |
| Write to federation | ACOLYTE | 1,000,000 |
| Manage peers | ACOLYTE | 1,000,000 |
| Admin functions | ARCHITECT | 10,000,000 |

```bash
# Check access for a wallet
curl "http://localhost:4420/api/federation/token-gate/check?wallet=YOUR_WALLET&feature=federation:read_memories"

# 1. Ask for a challenge for the wallet
curl -X POST http://localhost:4420/api/federation/token-gate/challenge \
  -H "Content-Type: application/json" \
  -d '{"wallet": "YOUR_WALLET"}'
# -> { "challenge": "...", "message": "void-server wallet proof\nserver: ...", "expiresAt": ... }

# 2. Sign `message` with the wallet key (a wallet's signMessage; base58-encode the signature)

# 3. Call the gated endpoint with the wallet, the challenge and the signature
curl -X POST http://localhost:4420/api/federation/gated/memories/export \
  -H "X-Wallet-Address: YOUR_WALLET" \
  -H "X-Wallet-Challenge: CHALLENGE" \
  -H "X-Wallet-Signature: SIGNATURE" \
  -H "Content-Type: application/json" \
  -d '{"limit": 50}'
```

A wallet address is public, so the gated routes (`/gated/memories/*`, `/gated/audio/*`) never accept one on its own: the caller must prove it holds the wallet's key. A challenge is valid for 5 minutes, works once, and its message names the wallet and this server, so a signature cannot be replayed or reused on another server. The three values may also be sent in the JSON body as `walletAddress`, `walletChallenge` and `walletSignature`.

Holding tokens opens the reads only (`/gated/memories/export`, `/gated/audio/export`). The gated routes that write to this server or make it contact a peer (`/gated/memories/import`, `/gated/memories/sync/:peerId`, `/gated/audio/import`, `/gated/audio/sync/:peerId`) are owner actions like `/audio/import` and the `/sync/:peerId` routes: they need the admin role first (`403 Admin role required` otherwise) and then the wallet proof.

## IPFS Memory Distribution

Pin memories to IPFS for permanent, decentralized storage:

```bash
# Get IPFS stats
curl http://localhost:4420/api/federation/ipfs/stats

# Pin a specific memory
curl -X POST http://localhost:4420/api/federation/ipfs/pin/MEMORY_ID

# Pin multiple memories as a collection
curl -X POST http://localhost:4420/api/federation/ipfs/pin-collection \
  -H "Content-Type: application/json" \
  -d '{"memoryIds": ["mem1", "mem2"], "name": "my-collection"}'

# Auto-pin high quality memories
curl -X POST http://localhost:4420/api/federation/ipfs/auto-pin \
  -H "Content-Type: application/json" \
  -d '{"threshold": 10, "limit": 50}'

# Import memory from IPFS by CID (held in the memory inbox for review; answers held: true)
curl -X POST http://localhost:4420/api/federation/ipfs/import/QmXYZ... \
  -H "Content-Type: application/json"

# Publish to Pinata for wider distribution
curl -X POST http://localhost:4420/api/federation/ipfs/publish-pinata/MEMORY_ID
```

## Memory Marketplace

Track quality and reputation for federated memories:

```bash
# Get marketplace stats
curl http://localhost:4420/api/federation/marketplace/stats

# Get top quality memories
curl http://localhost:4420/api/federation/marketplace/top-memories

# Get top contributors
curl http://localhost:4420/api/federation/marketplace/top-contributors

# Vote on a memory
curl -X POST http://localhost:4420/api/federation/marketplace/memory/MEMORY_ID/vote \
  -H "Content-Type: application/json" \
  -d '{"vote": 1, "voterId": "void-a1b2c3d4"}'
```

### Quality Scoring

Memories are scored based on:
- Views: +0.1 per view
- Interactions: +0.5 per use in chat
- Citations: +2.0 per citation
- Upvotes: +1.0 each
- Downvotes: -1.5 each
- Age decay: 0.99 daily multiplier

### Reputation Tiers

Contributors earn reputation based on their shared memories (quality + 5 per citation + 2 per upvote - 3 per downvote + 1 per memory shared). A vote, a citation or a new attribution re-scores the memory and updates the reputation and tier of every contributor that shared it:

| Tier | Reputation |
|------|------------|
| NEWCOMER | 0+ |
| CONTRIBUTOR | 100+ |
| TRUSTED | 500+ |
| EXPERT | 1,000+ |
| SAGE | 5,000+ |

## Troubleshooting

### Peer won't connect

1. Verify the endpoint URL is correct and accessible
2. Check if the peer's server is running
3. Ensure no firewall is blocking port 4420
4. Try pinging: `curl https://peer.example.com:4420/api/federation/ping`

### Sync says the peer is reachable only through the relay

The peer has no public address (its endpoint is `relay://...`). See [Relay-only peers](#relay-only-peers): ask its owner for a reachable URL and add the peer by that URL.

### Memory import fails

1. Check if the export signature is valid
2. Verify the source server is not blocked
3. Check for duplicate memories (same content hash)

### IPFS pinning fails

1. Verify IPFS daemon is running: check Federation → IPFS stats
2. Check IPFS gateway connectivity
3. For Pinata: ensure JWT is configured in `data/ipfs.json`

## API Reference

See the full API at `/api/federation/`:

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/manifest` | GET | Get server identity |
| `/status` | GET | Get federation status |
| `/peers` | GET/POST | List or add peers |
| `/peers/connect-by-id` | POST | Connect to peer by Node ID (DHT mode) |
| `/peers/neo4j` | GET/POST | List peers with trust and health (`?includeBlocked=true` for blocked ones), or add one |
| `/peers/neo4j/:serverId` | GET/DELETE | Get or delete a peer |
| `/peers/neo4j/:serverId/trust` | PUT | Set a peer's trust level |
| `/verify-peer` | POST | Verify a peer: challenge it and check its signature |
| `/verify/respond` | POST | Sign another server's verification challenge |
| `/peers/neo4j/:serverId/block`, `/unblock` | POST | Block or unblock a peer |
| `/peers/neo4j/sync` | POST | Reconcile the Neo4j copy of the peers |
| `/dht/status` | GET | Get DHT network status (`enabled: false` outside DHT mode) |
| `/dht/lookup/:nodeId` | GET | Look up node by ID (DHT mode) |
| `/memories/export` | POST | Export memories |
| `/memories/import` | POST | Import memories |
| `/ipfs/stats` | GET | Get IPFS stats |
| `/ipfs/pin/:id` | POST | Pin memory to IPFS |
| `/marketplace/stats` | GET | Get marketplace stats |
| `/token-gate/config` | GET | Get token gate config |
| `/token-gate/challenge` | POST | Get a challenge to sign for the gated routes |
