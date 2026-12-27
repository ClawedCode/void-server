# Federation Guide

This guide explains how to connect void-server instances and share memories across the federation network.

## Overview

Federation enables multiple void-server instances to:
- Discover and connect to each other
- Share memories across the network
- Build trust relationships between peers
- Pin memories to IPFS for decentralized storage
- Publish memories as signed, permanent records that peers mirror ([Published Records](#published-records))

The Federation page has three tabs: **Overview** (the network at a glance, read only: [Federation Overview](#federation-overview)), **Network** (identity, relay, adding peers, trust) and **Records** (published and mirrored records).

## Federation Overview

The **Overview** tab, the first one on the Federation page, shows the network as this server sees it. It is read only: it changes no peer, starts no sync, and signs or sends nothing. Everything on it comes from one owner-only route, `GET /api/federation/dashboard`, which reads what the other services already hold; it refreshes every minute while the tab is visible and when a peer joins or leaves, the relay connection changes or the memory inbox changes.

- **Connected peers.** A constellation: this server in the middle and every peer that is not blocked on a ring by trust (`trusted` and `verified` innermost, then `seen`, then `unknown`). A node's fill is its trust level and its outline its health band; a solid line is a peer with a direct address, a dashed one a relay-only peer; a relay-only peer that is not on the relay now is faded (it cannot be reached at all). A full ring (16, 24 and 32 peers) draws its healthiest peers and counts the rest; the list below names every peer.
- **Network health.** The relay connection (or the DHT routing table in DHT mode, or "Not started" while federation has not started), how many servers are on the relay now, the peers by health band, how many have a direct address, the median of their last response times, how many this server has not seen for a day, how many are blocked, and uptime. The bands use the health score of [Where peers are stored](#where-peers-are-stored): **healthy** above 0.5 (the threshold `GET /status` and `/peers/neo4j/healthy` use), **failing** at 0.2 or below (eight failures in a row from a full score), **degraded** in between. The score moves only on this server's own checks, so these are this server's observations, not claims peers make.
- **Memory sync.** Memories imported from peers and when the last delta sync ran (from the sync states in Neo4j; shown as unavailable while Neo4j is down), memory inbox items from peers waiting for review, audio tracks from peers and their last sync (`data/audio/sync-state.json`), and the record mirror: its mode, the records mirrored, the last and next run, failed peer runs, the storage budget and the corrections and withdrawals waiting to apply ([Mirroring published records](#mirroring-published-records)).
- **Token standing.** The $CLAWED balance of the wallet the relay signs in with (the one chosen in the Relay Network card, else the first wallet; shown also while the relay is not connected), its access tier, how far the next tier is, and which federation gates the tier opens ([Token-Gated Access](#token-gated-access)). The balance is the token gate's cached read from the Solana RPC (`SOLANA_RPC_URL`, else Helius with `HELIUS_API_KEY`, else the public RPC); nothing is signed and no transaction is made. When the RPC fails or does not answer in time the last balance read is shown, marked with when it was read, so an outage never shows a lower tier; with no earlier balance the tier shows as unknown, not as the lowest ([When the balance cannot be read](#token-gated-access)). There is no locked stake: holding tokens in the wallet is what sets the tier. Burning tokens to publish records (manifesto phase 3) is not built yet.
- **Peer sync status.** Every peer with its trust level, how it is reached, when this server last saw it, its health, when memory and audio sync last imported from it, its last record mirror result, and what needs attention: **Verify again** (an earlier release verified it without a signature), **Failing health checks**, **Record mirror failed**. Trust, verify, block and delete are on the Network tab.

Each part is read on its own, with a 3 second limit: a part that cannot be read or is slow (Neo4j down, a stalled RPC) is marked unavailable with a fixed reason (a peer's sync columns then say **unavailable**, not **never**) and the rest still shows, so the tab never waits on one service. A slow read keeps going and fills its cache for the next refresh; the memory counts (a count over the whole graph) are kept for 30 seconds. A service's own error text is never passed on. Bursts of peer join and leave events refresh the tab once.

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

1. When void-server starts, it connects outbound to the relay hub (void-mud.onrender.com, or `RELAY_URL`). Federation starts in the background once the server listens, unless the Federation feature is off (Settings › Features) or `FEDERATION_AUTOSTART=false`; it never holds up the boot, and one log line says whether it started
2. The relay hub notifies all connected peers when someone joins/leaves
3. Signed memories and audio you publish go to the hub, which tells connected peers that new ones are available. Memories the treasury published are read by themselves ([Receiving published memories](#receiving-published-memories)); audio is not
4. Syncing with one particular peer is a direct HTTPS request to that peer: see [Relay-only peers](#relay-only-peers)

### Automatic Peer Discovery

With relay mode, **peers are discovered automatically**. When another void-server connects to the same relay hub, both instances immediately see each other in the Federation UI.

No manual peer configuration needed!

### Relay-only peers

A peer discovered through the relay that has no public address is listed with the endpoint `relay://<serverId>`. The hub tells you that it exists and whether it is online; it does not carry requests to it. For such a peer:

- Syncing memories or audio with it, verifying it and sending it a secure message from `/secure-message` answer at once with `This peer is reachable only through the relay; direct sync needs a reachable address` (or `verification`, `a secure message`). Nothing is sent.
- A plugin message (peer chat, say) is the exception: while the peer is on the relay, its sealed envelope goes through the hub ([Plugin messages](#plugin-messages)).
- Health comes from its presence on the relay, not from pings.
- The sample files of its Strudel tracks reach you only inside an export that carries them ([Sample files](#sample-files)).

To sync with it directly, the peer needs an address you can reach (`PUBLIC_URL`, port forwarding or a reverse proxy); add it by that URL ([Method 1](#method-1-endpoint-url)). A peer added by URL keeps that address when it is also seen on the relay. Nothing but your adding it gives a relay-only peer an address in relay mode: what a bootstrap node's peer list says about a peer you already know is not taken (see [Address changes](#address-changes)).

Why requests are not relayed: the hub names the sender of every relayed message and hands out each relay-only peer's public key, and such a peer cannot complete challenge-response verification (that is an HTTP exchange). Sync through the hub would therefore rest on the hub's word for who is asking and whose key is whose, which is weaker than what the HTTP path enforces (signed identity, trust level, blocks, size limits). The unused client code for it (request, chunked transfer and broadcast senders) was removed rather than left half-working.

Messages other peers relay to this server are still answered, behind the same gate as the HTTP routes: a blocked peer is refused, and the data messages (`audio_query`, `audio_share`) need a peer at `verified` or `trusted` that put its proof for that message in the payload (`requesterProof`, `requesterNonce`, `requesterTimestamp`: the request proof of [Trust Gating](#trust-gating), signed for the method `RELAY` and the message type as path), and each such message is accepted once. An `audio_share` must carry the sender's own export. A chunked payload that is not JSON or is larger than `FEDERATION_MAX_BODY_SIZE` is refused. Tracks that arrive in an `audio_share` are checked and held for review like any other import ([Sharing Audio](#sharing-audio)).

### Check Relay Status

**Via the UI:**
1. Navigate to **Federation** in the sidebar and open the **Network** tab (the **Overview** tab sums it up, see [Federation Overview](#federation-overview))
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

Relay settings (`RELAY_URL`, `FEDERATION_MODE`, `FEDERATION_AUTOSTART`) are in [Environment Variables](#environment-variables).

### Receiving published memories

A server on the relay receives the memories the $CLAWED treasury publishes (`POST /api/federation/memories/publish`) without anyone running a fetch. When it connects or reconnects, when the hub says there are new ones, and every five minutes while connected and signed in, it reads the hub's `/api/federation/memories/since/<cursor>` with its relay session, page by page. It only reads: nothing of this server's memories is sent.

- **Who is believed.** Only the treasury wallet (`FEDERATION_TREASURY_SIGNER` names another, for a hub you run yourself). Each record must carry that wallet's signature over every field this server keeps, and its content hash is recomputed. The hub's word counts for nothing; a record that fails is logged and skipped.
- **Where they go.** Into the memory review inbox, like every import. Nothing is written to the graph until you approve it, and received text is only ever data. A memory already here, already pending or already dismissed is not held again, and records from a peer you blocked are refused.
- **Where it got to.** The cursor is in `data/federation/published-memories.json` and moves only once a whole page is stored. A failed request, or a full inbox, is tried again (from 30 seconds up to every 15 minutes), so reviewing the inbox lets the rest come in. The five-minute check catches missed notices and memories restored after a hub database outage. Reads never overlap, and disconnecting stops the check. Delete the file to read everything again.

### What the relay does not do

The hub is a meeting point, not a trusted party, and some of what it says is taken on its word:

- **Who sent a relayed message.** The hub names the sender. A message that moves data (`audio_query`, `audio_share`) must also carry the sender's request proof, checked against the key on record, so the hub's word alone moves nothing. The other relayed messages (`federation:ping`, `federation:get-manifest`) are answered on the hub's word; they return only what `/manifest` shows anyone. `memory_query` and `memory_share` have no handler on the relay.
- **A new peer's public key.** A peer first seen on the relay is recorded with the key the hub reports for it. Later reports of another key for that server ID are ignored (see [Key changes](#key-changes)), so the first report wins: a dishonest hub could record a server ID you do not know yet under a key of its choosing. Such a peer starts at `seen`, and a relay-only peer cannot be verified, so it reaches `verified` or `trusted` only if you set the level by hand.
- **Requests between peers.** The hub carries no sync, verification or `/secure-message` (see above). Two servers that both lack a reachable address can see each other on the relay but cannot exchange memories or audio. It does carry sealed plugin messages, which it can neither read nor forge ([Plugin messages](#plugin-messages)).
- **Its own trust.** The hub's origin is the built-in bootstrap node, which this server adds at `trusted` (see [Trust Levels](#trust-levels)). That is a choice of the default configuration, not something the protocol needs.

## Security Model

`/api/federation/*` is the one API prefix that is not behind the owner sign-in, because other servers call it. This section describes, as the code stands, who may call each route, how a peer proves who it is, what each trust level opens, and what is not covered. [SECURITY.md](SECURITY.md#federation-security) has the summary.

### Access Control

Every federation route passes the federation rate limiter and the federation auth gate (`server/middleware/federation-auth.js`), then the gates of its own route file. Three routes are public in every auth mode: `GET /manifest`, `GET /identity` and `POST /ping`.

**Admin** in the table means a caller this server treats as its owner. The role is required even with `FEDERATION_AUTH_MODE=off`, and a caller has it when it is one of:

- **The owner**: the request carries the owner key or a device session (the web UI attaches it to every request), or `ADMIN_TOKEN`.
- **A local caller**, unless `FEDERATION_AUTH_ALLOW_LOCAL=false`: the connection comes from this machine, no proxy header (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`) names a client elsewhere, the `Host` header names this machine (`localhost`, `127.0.0.1`, `[::1]`) and an `Origin` header, if a browser sent one, is a loopback origin. A request relayed by a reverse proxy on the same host, a DNS-rebinding page and a cross-site form post are therefore not local. With `TRUST_PROXY` set, the client address Express derives from the trusted proxy chain is used.
- **`FEDERATION_ADMIN_TOKEN`** as a bearer token, when `FEDERATION_AUTH_MODE` is set.

The table shows who may call each route with `FEDERATION_AUTH_MODE` off, the default. With an auth mode set, every route but the three public ones first needs a token, a local caller or the owner ([Auth modes and tokens](#auth-modes-and-tokens)). It is made from the federation router by `node scripts/federation-access-table.js --write`, and a unit test fails when it no longer matches the routes.

<!-- federation-access-table: made by scripts/federation-access-table.js --write; do not edit by hand -->
| Method | Route | Who may call (`FEDERATION_AUTH_MODE` off) |
|--------|-------|--------------------------------------------|
| GET | `/manifest` | Anyone, in every auth mode |
| GET | `/identity` | Anyone, in every auth mode |
| PUT | `/identity/name` | Admin |
| GET | `/peers` | Anyone |
| POST | `/peers` | Admin |
| DELETE | `/peers/:serverId` | Admin |
| POST | `/verify/respond` | Anyone |
| POST | `/message` | Anyone |
| POST | `/ping` | Anyone, in every auth mode |
| POST | `/secure-message` | Admin |
| POST | `/verify-peer` | Admin |
| POST | `/test-crypto` | Admin |
| GET | `/dht/status` | Anyone |
| GET | `/dht/nodes` | Anyone |
| POST | `/dht/bootstrap` | Admin; DHT mode only |
| POST | `/dht/announce` | Admin, or a peer's signed announcement (a body with `nodeId`); DHT mode only |
| POST | `/dht/peer-push` | Anyone; DHT mode only |
| POST | `/dht/find-node` | Anyone; DHT mode only |
| POST | `/dht/bootstrap-nodes` | Admin |
| GET | `/dht/bootstrap-nodes` | Anyone |
| GET | `/dht/lookup/:nodeId` | Admin; DHT mode only |
| POST | `/peers/connect-by-id` | Admin; DHT mode only |
| POST | `/peers/neo4j` | Admin |
| DELETE | `/peers/neo4j/:serverId` | Admin |
| GET | `/peers/neo4j` | Anyone |
| GET | `/peers/neo4j/healthy` | Anyone |
| GET | `/peers/neo4j/trusted` | Anyone |
| GET | `/peers/neo4j/stats` | Anyone |
| GET | `/peers/neo4j/graph` | Anyone |
| GET | `/peers/neo4j/:serverId` | Anyone |
| GET | `/peers/neo4j/:serverId/trust-score` | Anyone |
| PUT | `/peers/neo4j/:serverId/trust` | Admin |
| POST | `/peers/neo4j/:serverId/block` | Admin |
| POST | `/peers/neo4j/:serverId/unblock` | Admin |
| POST | `/peers/neo4j/:serverId/trust-relationship` | Admin |
| POST | `/peers/neo4j/sync` | Admin |
| GET | `/token-gate/config` | Anyone |
| GET | `/token-gate/check` | Anyone |
| POST | `/token-gate/challenge` | Anyone |
| GET | `/marketplace/stats` | Anyone |
| GET | `/marketplace/top-memories` | Admin |
| GET | `/marketplace/top-contributors` | Anyone |
| GET | `/marketplace/contributor/:serverId` | Anyone |
| POST | `/marketplace/contributor/:serverId` | Admin |
| GET | `/marketplace/memory/:memoryId/quality` | Admin |
| GET | `/marketplace/memory/:memoryId/attribution` | Anyone |
| POST | `/marketplace/memory/:memoryId/view` | Admin |
| POST | `/marketplace/memory/:memoryId/interaction` | Admin |
| POST | `/marketplace/memory/:memoryId/vote` | Admin |
| POST | `/marketplace/memory/:memoryId/cite` | Admin |
| GET | `/ipfs/stats` | Anyone |
| GET | `/ipfs/memories` | Admin |
| POST | `/ipfs/pin/:memoryId` | Admin |
| POST | `/ipfs/pin-collection` | Admin |
| DELETE | `/ipfs/pin/:memoryId` | Admin |
| POST | `/ipfs/auto-pin` | Admin |
| GET | `/ipfs/memory/:cid` | Admin |
| POST | `/ipfs/import/:cid` | Admin |
| POST | `/ipfs/publish-pinata/:memoryId` | Admin |
| GET | `/records/status` | Admin |
| GET | `/records/own` | Admin |
| GET | `/records/head` | Admin, or a peer at `verified` or `trusted` with a request proof |
| POST | `/records/publish/:memoryId` | Admin |
| POST | `/records/republish/:memoryId` | Admin |
| GET | `/records/history/:root` | Admin |
| POST | `/records/restore/:root` | Admin |
| POST | `/records/patch-record/:root` | Admin |
| POST | `/records/patch/:memoryId` | Admin |
| POST | `/records/withdraw/:root` | Admin |
| POST | `/records/annotate/:cid` | Admin |
| POST | `/records/import/:cid` | Admin |
| POST | `/records/keep/:memoryId` | Admin |
| GET | `/records/mirror` | Admin |
| PUT | `/records/mirror/settings` | Admin |
| GET | `/records/mirrored` | Admin |
| POST | `/records/drop/:cid` | Admin |
| POST | `/records/drop-author/:author` | Admin |
| POST | `/records/block/:author` | Admin |
| DELETE | `/records/block/:author` | Admin |
| GET | `/records/remote-pins` | Admin |
| POST | `/records/remote-pins/:cid` | Admin |
| POST | `/records/remote-pins/:cid/check` | Admin |
| GET | `/records/burns/settings` | Admin |
| PUT | `/records/burns/settings` | Owner (owner key or owner sign-in) |
| POST | `/records/burns/scan/:author` | Admin |
| GET | `/records/burns/:cid` | Admin |
| POST | `/records/burns/:cid/quote` | Owner (owner key or owner sign-in) |
| POST | `/records/burns/:cid/burn` | Owner (owner key or owner sign-in) |
| POST | `/records/burns/:cid/proofs` | Admin |
| GET | `/records/:cid` | Admin, or a peer at `verified` or `trusted` with a request proof |
| GET | `/canons` | Admin |
| POST | `/canons` | Admin |
| POST | `/canons/import/:cid` | Admin |
| POST | `/canons/subscribe/:cid` | Admin |
| GET | `/canons/doc/:cid` | Admin, or a peer at `verified` or `trusted` with a request proof |
| GET | `/canons/:canon` | Admin |
| GET | `/canons/:canon/docs` | Admin, or a peer at `verified` or `trusted` with a request proof |
| POST | `/canons/:canon/unsubscribe` | Admin |
| PUT | `/canons/:canon/subscription` | Admin |
| POST | `/canons/:canon/follow/:version` | Admin |
| POST | `/canons/:canon/sync` | Admin |
| POST | `/canons/:canon/versions` | Admin |
| POST | `/canons/:canon/approve/:version` | Admin |
| POST | `/canons/:canon/proposals` | Admin |
| GET | `/plugin-statements` | Admin, or a peer at `verified` or `trusted` with a request proof |
| GET | `/wallet-binding` | Admin, or a peer at `verified` or `trusted` with a request proof |
| POST | `/memories/export` | Admin, or a peer at `verified` or `trusted` with a request proof |
| POST | `/memories/import` | Admin, or a peer at `verified` or `trusted` with a request proof |
| GET | `/memories/sync/stats` | Admin |
| GET | `/memories/sync/states` | Admin |
| GET | `/memories/sync/:peerId` | Admin |
| POST | `/memories/sync/:peerId` | Admin |
| POST | `/memories/sync/:peerId/preview` | Admin |
| GET | `/memories/bootstrap/status` | Anyone |
| POST | `/memories/bootstrap/push` | Admin |
| POST | `/memories/bootstrap/fetch` | Admin |
| POST | `/memories/publish` | Admin |
| POST | `/gated/memories/export` | A wallet proof at DISCIPLE (500,000 $CLAWED) |
| POST | `/gated/memories/import` | Admin, then a wallet proof at ACOLYTE (1,000,000 $CLAWED) |
| POST | `/gated/memories/sync/:peerId` | Admin, then a wallet proof at DISCIPLE (500,000 $CLAWED) |
| POST | `/audio/export` | Admin, or a peer at `verified` or `trusted` with a request proof |
| GET | `/audio/samples/:sha256` | Admin, or a peer at `verified` or `trusted` with a request proof |
| POST | `/audio/import` | Admin |
| GET | `/audio/sync/stats` | Admin |
| POST | `/audio/sync/:peerId` | Admin |
| POST | `/audio/publish` | Admin |
| POST | `/gated/audio/export` | A wallet proof at DISCIPLE (500,000 $CLAWED) |
| POST | `/gated/audio/import` | Admin, then a wallet proof at ACOLYTE (1,000,000 $CLAWED) |
| POST | `/gated/audio/sync/:peerId` | Admin, then a wallet proof at DISCIPLE (500,000 $CLAWED) |
| GET | `/relay/status` | Anyone |
| POST | `/relay/reconnect` | Admin |
| PUT | `/relay/auth-wallet` | Admin |
| GET | `/status` | Anyone |
| GET | `/dashboard` | Admin |
<!-- /federation-access-table -->

Some of the routes open to anyone check the caller themselves:

- `POST /verify/respond` signs the caller's challenge together with both server IDs and changes nothing on this server ([Verification](#verification)).
- `POST /message` takes an encrypted message from a known peer only: it must be signed and encrypted with the key on record for `fromServerId`, at most 5 minutes old, and it is accepted once. A blocked peer is refused, and the types that move data (`memory_query`, `memory_share`, `audio_query`, `audio_share`) need a peer at `verified` or `trusted`. `capability_check` answers any known peer. A `plugin_message` goes to the plugin that registered its kind, which applies its own policy ([Plugin messages](#plugin-messages)).
- `POST /dht/announce` with a body and `POST /dht/peer-push` need an announcement signed with the key whose hash is the node ID (unless `DHT_REQUIRE_SIGNED_ANNOUNCEMENTS=false`); `POST /dht/find-node` takes an unsigned description of the requester, which can add a node but never change one ([What enters the routing table](#what-enters-the-routing-table)).
- `POST /ping` answers anyone and records nothing about the caller.
- `GET /token-gate/check` looks up the $CLAWED balance of the wallet it is given.

The other routes open to anyone are reads: status, the peer list (endpoints, keys and trust levels), DHT nodes, and marketplace and IPFS statistics. Memory and audio sync state (`/memories/sync/stats`, `/memories/sync/states`, `GET /memories/sync/:peerId`, `/audio/sync/stats`) says which peers this server has synced with, when and how much, so only the owner reads it. For a caller without the admin role, `/relay/status` and the `relay` part of `/status` leave out the wallets this server holds and the relay auth wallet with its balance and tier (no balance is looked up), and the peer reads under `/peers/neo4j` leave out `blockReason` (that a peer is blocked stays visible in its `trustLevel`).

The `curl http://localhost:4420/...` examples in this guide for admin routes work as written on the machine that runs the server. From anywhere else add `-H "Authorization: Bearer <owner key>"`.

### Auth modes and tokens

`FEDERATION_AUTH_MODE` has two settings: `off` (the default) and any other value (`token` in the examples). It decides what a caller needs before a route's own gates run:

| Caller | `off` | Any other value |
|--------|-------|-----------------|
| The owner, or a local caller | admin role on every route | admin role on every route |
| `Authorization: Bearer <FEDERATION_ADMIN_TOKEN>` | no role: treated as anyone | admin role |
| `Authorization: Bearer <FEDERATION_AUTH_TOKEN>` | no role: treated as anyone | peer role: every route the table opens to anyone or to a peer |
| Anyone else | the routes the table opens to anyone or to a peer | `GET /manifest`, `GET /identity` and `POST /ping` only; `401 Federation auth token required` (`403` for a wrong token) elsewhere |

The token may also be sent as `X-Federation-Token`. `FEDERATION_AUTH_TOKEN` falls back to `FEDERATION_ADMIN_TOKEN` when it is unset. Tokens are compared in constant time. A token does not replace the request proof of [Trust Gating](#trust-gating): with the peer token, memory and audio transfer still need a signed request from a `verified` or `trusted` peer. The admin token skips the trust gate, as the owner does.

**Token mode shuts out other void-servers.** No void-server sends a federation token: what it sends to a peer (sync requests, verification, encrypted messages, DHT announcements and lookups, reading a bootstrap node's peer list) carries only its request proof or a signed body. A server with an auth mode set therefore answers every other void-server with `401` on everything but the three public routes. Peers can still read its manifest and ping it, so it stays listed and healthy at theirs, but they cannot sync from it, verify it, message it or use it as a DHT node. Its own requests to peers are not affected. Token mode is for locking the federation API down to yourself and to clients you hand the token to (scripts, a proxy that adds the header). A server that takes part in the network runs with the mode off and relies on the per-route gates and the request proof. The network exposure report (Dashboard › Network exposure) warns while the mode is off and the port is reachable from the network.

### Trust Gating

Memory and audio export and memory import require the requesting peer to have trust level `verified` or `trusted`. The same holds for the encrypted `/message` types that move data (`memory_query`, `memory_share`, `audio_query`, `audio_share`) and for data messages that arrive through the relay: being in the peer list is not enough. Admin callers skip this check. `FEDERATION_TRUST_GATING=false` switches the check off for everyone (a blocked peer is still refused).

The peer names itself (`requesterId` in the body, or the `X-Federation-Server-Id` header) and must prove it in every auth mode with a **request proof**: its server key's signature over the request itself.

```json
{ "purpose": "void-federation-request", "serverId": "<the sender>", "audience": "<the recipient's server ID>",
  "method": "POST", "path": "/api/federation/memories/export", "timestamp": 1765400000000, "nonce": "<32 hex>" }
```

It sends the signature as `X-Federation-Proof`, with `X-Federation-Nonce` and `X-Federation-Timestamp` (or `requesterProof`, `requesterNonce` and `requesterTimestamp` in the body). The receiving server rebuilds the object from what it actually received (its own server ID, the request's method and path without the query string) and checks the signature against the public key on record for that peer. So a proof:

- is of no use at another server: a peer that receives your request cannot present your proof to a third server (the audience is not that server);
- is of no use on another route or with another method;
- is good for 5 minutes (keep both servers' clocks in step);
- is accepted once. The server remembers the nonces of the proofs it accepted while they are fresh, per peer, so a request captured on the wire cannot be sent again. The memory is not kept across a restart, and at most 2000 fresh proofs per peer are remembered (more answer `429`).

The request body is not part of the proof: use HTTPS between servers so that it cannot be changed on the way.

A request without a proof gets `401 Peer identity proof required`. `FEDERATION_ALLOW_UNSIGNED_PEERS=true` lets a request with no signature at all through while `FEDERATION_AUTH_MODE` is off, at the cost that anyone can then name a verified peer.

An encrypted `/message` is bound to its recipient by the encryption itself. It carries the time it was made and is likewise accepted once, within 5 minutes of that time.

A blocked peer is refused by all of these, also with `FEDERATION_TRUST_GATING=false` (see [Blocking](#blocking)).

#### Mixed versions

Releases up to 0.17.5 prove a request with a signature over `{serverId, timestamp}` only (`X-Federation-Signature`). Any server that received such a request could present the signature to another server for 5 minutes and act as the sender there. They also export memories and tracks without the item hashes described under [Sharing Memories](#sharing-memories), so what arrives cannot be checked against the signed manifest. By default this release neither accepts nor sends either: **both servers need this release to exchange memories and audio.**

| You run | The peer runs | Syncing from the peer (`/memories/sync`, `/audio/sync`) | The peer syncing from you |
|---------|---------------|---------------------------------------------------------|---------------------------|
| this release | this release | works | works |
| this release | 0.17.5 or older | fails with `This export does not list item hashes`; a peer that has `FEDERATION_AUTH_MODE` set refuses the request first (`HTTP 401`), since no void-server sends a federation token | fails: your server answers `401 Peer identity proof required` and names the setting below |
| this release with `FEDERATION_ALLOW_LEGACY_PEERS=true` | 0.17.5 or older | works: your requests carry both signatures and the peer's export is accepted without item hashes | works: the peer's signature is accepted, and the peer accepts your export (the additions are fields it ignores) |

`FEDERATION_ALLOW_LEGACY_PEERS=true` is for the time it takes a peer to update. While it is set:

- an unbound signature is accepted from any peer at the required trust level (once per timestamp), and your own outbound requests carry one, which the receiving peer could replay elsewhere for 5 minutes;
- an export without item hashes is accepted. Each item's content hash is still recomputed and looked up in the manifest, which covers a memory's text, category and tags and a track's mood and musical structure, but not a memory's other fields or a track's code. An older server's track is refused when its content hash was not taken from its code (the tracks shipped with the app are the common case);
- an export that does list item hashes is always checked in full, with or without the setting.

Publishing to the relay hub and the hub's bootstrap memories use the same export format. Bootstrap memories that an older release pushed to the hub have no item hashes, so `/memories/bootstrap/fetch` refuses them until they are pushed again from this release (or the setting is on).

#### Upgrading a mixed network

- **Update both sides.** Memory and audio exchange, verification and relayed data messages need this release on both servers. Until a peer is updated, `FEDERATION_ALLOW_LEGACY_PEERS=true` on your side keeps exchanging data with it (0.17.5 and older); remove it once the peer is updated.
- **Peers older than 0.17.0** send no signature at all. `FEDERATION_ALLOW_UNSIGNED_PEERS=true` admits them while `FEDERATION_AUTH_MODE` is off. The two switches admit different releases and neither includes the other: `FEDERATION_ALLOW_UNSIGNED_PEERS` does not accept the older signature (a signature that is sent is always checked), and `FEDERATION_ALLOW_LEGACY_PEERS` does not admit a request without one. A network with both kinds of old peer needs both, and while `FEDERATION_ALLOW_UNSIGNED_PEERS` is on anyone can act in a `verified` peer's name.
- **Verified peers start over.** The update resets peers that an older release marked `verified` to `seen` ([Verification](#verification)); verify each again once it runs this release.
- **Clocks.** Request proofs and encrypted messages are refused when more than 5 minutes off: keep both servers on network time.
- **Auth mode.** A server with `FEDERATION_AUTH_MODE` set accepts no other void-server, whatever its release ([Auth modes and tokens](#auth-modes-and-tokens)).


### Memory Signing

Unless `FEDERATION_REQUIRE_SIGNATURES=false`, imported memories and audio tracks must carry a valid Ed25519 signature by the wallet the export's manifest names (`signingWallet`). The signature that counts is `federation.contentSignature`, made over `void-federation-item:<item hash>`: it covers every field of the item (see [Sharing Memories](#sharing-memories)). Exports also carry `federation.signature`, over the content hash alone, for older releases and the relay hub; on its own it is accepted only for an export without item hashes ([Mixed versions](#mixed-versions)). Unsigned or improperly signed items are rejected and listed in the import's `signatureErrors`.

The signing wallet is always this server's first wallet. A request for an export cannot choose it, or switch signing off: only the documented filters of a request (`category`, `stage`, `tags`, `minImportance`, `since`, `limit` for memories; `mood`, `since`, `limit` for audio; `limit` is capped at 10000) reach an export, whether they arrive in an HTTP body, an encrypted message or a relayed one, and only those are recorded in the manifest's `filters`.

### Rate Limiting

Every federation route counts against one limit per client address: `FEDERATION_RATE_LIMIT_MAX` requests (default 60) per `FEDERATION_RATE_LIMIT_WINDOW_MS` (default one minute). `POST /memories/import` also counts against a stricter one, `FEDERATION_RATE_LIMIT_MEMORY_MAX` (default 10) per window. Over a limit the answer is `429`. The address is the one Express reports, so behind a reverse proxy set `TRUST_PROXY`, or every client shares the proxy's limit.

### Payload Size Limits

`FEDERATION_MAX_BODY_SIZE` (default 5 MB) caps the JSON body of `/message`, `/secure-message`, `/audio/import` and `/gated/audio/import`; `FEDERATION_MAX_MEMORY_IMPORT_SIZE` (default 10 MB) caps `/memories/import` and `/gated/memories/import`. Both accept 1 KB to 100 MB. Other federation routes keep the 100 kB core default. The limits are applied by the app-wide JSON parser (`server/middleware/body-parser.js`); a larger body gets `413`.

The same limits cap what this server reads back from another server (`server/services/federation/peer-http.js`): `FEDERATION_MAX_MEMORY_IMPORT_SIZE` for a memory export it pulls from a peer or the relay hub, `FEDERATION_MAX_BODY_SIZE` for every other answer. A larger answer, or one that is not JSON, counts as a failed request.

### SSRF Protection

A peer's endpoint is an address this server sends requests to, and most endpoints come from other servers (a bootstrap node's peer list, a DHT announcement or lookup answer). One check (`server/utils/endpoint-validation.js`, the package's `validateEndpoint` with the settings below) decides whether an endpoint may be contacted. It runs when an endpoint is taken in and again inside the one helper that sends every request to a peer, a bootstrap node or the relay hub (`server/services/federation/peer-http.js`), so an endpoint that is already in `peers.json`, `bootstrap-nodes.json` or the DHT routing table is checked on each use as well.

Refused:

- Anything but `http://` and `https://`, and a URL with a user name or password in it.
- IPv4 loopback (`127.0.0.0/8`), private (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local (`169.254.0.0/16`, where cloud metadata services live), carrier-grade NAT (`100.64.0.0/10`), unspecified (`0.0.0.0/8`), multicast and reserved ranges. Every way of writing such an address counts: one decimal number (`http://2130706433`), hex (`0x7f.0.0.1`), octal (`0177.0.0.1`) and short forms (`127.1`).
- IPv6 outside global unicast (`2000::/3`): loopback (`::1`), unspecified (`::`), link-local (`fe80::/10`), unique-local (`fc00::/7`), multicast and the rest. An IPv4-mapped (`::ffff:10.0.0.1`) or 6to4 address is judged by the IPv4 address it carries.
- `localhost`, a name without a dot (`neo4j`, `nas`) and names under `.localhost`, `.local`, `.localdomain`, `.internal`, `.intranet`, `.private`, `.lan`, `.home`, `.corp` and `.home.arpa`.

Only the origin of an endpoint (scheme, host and port) is stored and requested; a path, query or fragment is dropped. A redirect is not followed: the request fails with `HTTP 301: redirects are not followed`, so add a peer by the URL it finally answers at (`https://`, not `http://`, if the peer redirects to it).

Private addresses are let through only by your own settings, never by anything another server sends:

- `FEDERATION_ALLOW_PRIVATE_ENDPOINTS=true` allows every private address and local name, for development or a federation that lives on one LAN. It applies to endpoints other servers report as well.
- `FEDERATION_ENDPOINT_ALLOWLIST` lists hosts (`192.168.1.20`, `nas.lan`: any port) or exact origins (`http://192.168.1.20:4420`) that are allowed although private.
- Requests to the relay hub (`RELAY_URL`), and the relay client's socket connection to it, are not held to the private-address rule, so a hub on `localhost` works. The URL must still be `http(s)://` without credentials, or the relay client does not connect.

Credentials in a URL and other schemes are refused whatever these are set to.

**Names are checked by what they resolve to, when the connection is made.** The check above reads the host as written, so a public-looking DNS name whose record points at a private or loopback address (`169.254.169.254.nip.io`, or a record switched after the peer was added) would pass it. Every request therefore opens its connection through a lookup of its own (`publicOnlyLookup` in the package's `src/http.js`): it resolves every address of the name, refuses the request when any of them is not public (`Request refused: <name> resolves to a non-public address (<address>)`), and hands the connection only the addresses it checked. The socket connects to an address that was checked, never to a second answer from DNS, so a name cannot resolve to a public address for the check and a private one for the connection (DNS rebinding). Connections are reused only for the same origin, and each new one is checked again.

A host you allowed (`FEDERATION_ALLOW_PRIVATE_ENDPOINTS`, `FEDERATION_ENDPOINT_ALLOWLIST`) and the relay hub's own address are not held to this, as they are not held to the written-form check. With `FEDERATION_ALLOW_PRIVATE_ENDPOINTS=true` that includes every name other servers report.

### Residual Risks

What the checks above do not cover, as the code stands:

- **Replay protection is kept in memory.** A request proof, a relayed data message and an encrypted `/message` are each accepted once, but the record of what was accepted lives in the server process. After a restart, a proof captured in the 5 minutes before it can be used once more, at this server and on the route it was signed for. At most 2000 fresh proofs are remembered per peer; a peer that sends more gets `429` until some expire.
- **The request body is not signed.** A request proof covers the sender, this server, the method, the path, the time and a nonce, not the body. Over plain HTTP an on-path attacker could change a request's filters (an export) or `dryRun` (an import); an export inside a body is still checked against its own signed manifest. Use HTTPS between servers.
- **Export manifests are not bound to who asked or to when.** A manifest is signed by the server that made it and lists its items, but it names neither the server it was made for nor a time limit (`exportedAt` is recorded, not checked). An export of server A therefore stays importable wherever A is the expected source: an on-path attacker of a plain-HTTP sync with A can answer with an older export of A, and the owner can import any known peer's export by hand. The items are A's own, signed and unaltered, but may be ones A has since changed or withdrawn. Imports wait for review either way.
- **The relay hub's word.** It names the sender of relayed messages and the key of peers that join; see [What the relay does not do](#what-the-relay-does-not-do).
- **The built-in bootstrap node is trusted.** Whatever server answers `/api/federation/manifest` at the relay hub's origin (`RELAY_URL`, or the default hub) is added at `trusted`, so it can pull your shared memory and audio exports, and a new key it reports at that address is accepted. Only the TLS of the hub's address ties that server to the hub. Lowering its level does not last (the next discovery cycle raises it again); blocking it does, as does pointing `RELAY_URL` at a hub you run.
- **Switches that widen.** `FEDERATION_TRUST_GATING=false` opens memory and audio transfer to any caller; `FEDERATION_ALLOW_UNSIGNED_PEERS=true` (with auth mode off) lets anyone act in the name of a `verified` peer; `FEDERATION_ALLOW_LEGACY_PEERS=true` accepts signatures that can be replayed at other servers for 5 minutes and exports whose items are only partly bound to the manifest; `FEDERATION_REQUIRE_SIGNATURES=false` admits unsigned items; `FEDERATION_ALLOW_PRIVATE_ENDPOINTS=true` lets other servers point this one at addresses on your network. None is set by default, and nothing in the UI shows that one is: check your environment.

## DHT Mode (Legacy)

DHT (Distributed Hash Table) mode requires peers to have public URLs and direct connectivity. Use this if you're running servers with static public IPs.

### Enable DHT Mode

```bash
# In .env
FEDERATION_MODE=dht
PUBLIC_URL=https://your-server.com:4420
```

Outside DHT mode the DHT never starts: `GET /dht/status` reports `enabled: false`, `GET /dht/nodes` is empty, and the routes that act on the DHT (`/dht/bootstrap`, `/dht/announce`, `/dht/peer-push`, `/dht/find-node`, `/dht/lookup/:nodeId`, `/peers/connect-by-id`) answer `409` with `DHT is disabled`.

### What enters the routing table

Every node is checked before it is stored: its node ID must be the SHA-256 of its public key, and its endpoint must pass the [endpoint check](#ssrf-protection). Beyond that it depends on who is speaking:

| Source | A node not known yet | A node already in the table |
|--------|----------------------|-----------------------------|
| The node's own signed announcement (`/dht/announce`, `/dht/peer-push`) | added | updated, and it may move to a new endpoint |
| An unsigned description: a `/dht/find-node` answer (at most 20 nodes are read from one), a requester naming itself, an unsigned announcement when `DHT_REQUIRE_SIGNED_ANNOUNCEMENTS=false` | added | left as it is |

A signed announcement is the node's Ed25519 signature over its node ID, endpoint, public key, server ID, capabilities and a timestamp. It is refused when it is more than 5 minutes old or more than a minute ahead. It is not single-use: within those 5 minutes the same announcement can be delivered again, which repeats what the node itself said.

No node is removed because another one claims its endpoint. A node leaves the table when it stops answering (three failed rounds). The same rules decide what the DHT may change in the peer list: see [Address changes](#address-changes).

## Bootstrap Nodes (DHT Mode)

Bootstrap nodes are the entry points to the DHT network. They help new nodes discover existing peers via DHT routing.

### How It Works

1. When void-server starts, it pings the known bootstrap nodes; each answers with its server ID and public key, from which its node ID is derived
2. Bootstrap nodes share their routing tables with the new node, which then announces itself (signed) to the nodes it knows
3. The new node can now discover and connect to other peers via DHT lookup
4. Once connected to any peer, DHT queries can find any other node in the network

### Deploy Your Own Bootstrap Node

Any Node.js server can be a bootstrap node with the [federation bootstrap package](#federation-bootstrap-package), without the rest of void-server. To run void-server itself as one:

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

The file holds only your custom nodes; the built-in node is always added in code (see `server/services/federation/bootstrap-nodes.js`). It is the relay hub: the origin of `RELAY_URL`, or the ClawedCode hub when that is unset. A custom node at the same address is left out while `RELAY_URL` points there. A hub on a private address is contacted for discovery only when private endpoints are allowed (see [SSRF protection](#ssrf-protection)). Relay-mode peer discovery uses the same list, so `/dht/bootstrap-nodes` works in either mode.

A discovery cycle (every 5 minutes in relay mode) saves the peer list once, and only when something changed: a known peer that a node lists again keeps its record, health included.

`BOOTSTRAP_MODE`, `PUBLIC_URL` and `PORT` are in [Environment Variables](#environment-variables).

## Federation Bootstrap Package

The federation protocol is a package of its own, `@clawedcode/federation-bootstrap`, in [`packages/federation-bootstrap/`](../packages/federation-bootstrap/README.md) (an npm workspace of this repository). It holds the identity (the Ed25519 key in `data/federation/identity.json`), signatures, peer verification, the endpoint check, the bootstrap node list, the Kademlia DHT and the answers to `/manifest`, `/identity`, `/ping`, `/verify/respond` and the `/dht/*` requests. void-server runs on it: the DHT service is the package's DHT with this server's peer list, scheduler and settings plugged in, and the routes above call the package's handlers ([ADR 0024](decisions/0024-federation-bootstrap-package.md)). A package node and a void-server are therefore the same protocol, and `tests/unit/federation-bootstrap-package-interop.test.js` runs them on one network.

Another Node.js server takes part in the DHT with a few lines:

```javascript
const { createFederationBootstrap } = require('@clawedcode/federation-bootstrap')

const federation = createFederationBootstrap({
  dataDir: './data/federation',
  publicUrl: 'https://node.example.com',
  capabilities: ['dht-bootstrap']
})
app.use('/api/federation', federation.routes)
federation.start()
```

Such a node answers other servers' pings, lookups and verification challenges, keeps a routing table, bootstraps from the relay hub's address and any nodes you give it, and announces itself (signed) when it has a public URL. It does not hold memories, and connects to the relay hub only through the package's optional relay client (`@clawedcode/federation-bootstrap/relay-client`, which void-server's own relay client is built on; signing in still takes a wallet with the hub's $CLAWED balance). Add it to a void-server like any peer, by its URL or as a bootstrap node; nothing about it is trusted more than another server. Its options, events and the protocol reference are in the [package README](../packages/federation-bootstrap/README.md). The package is not published to npm; install it from a checkout.

## Getting Your Connection Info

### Via the UI

1. Navigate to **Federation** in the sidebar and open the **Network** tab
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
1. Go to **Federation** in the sidebar and open the **Network** tab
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
1. Go to **Federation** in the sidebar and open the **Network** tab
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
- Once found, the peer's endpoint is retrieved and connection is established automatically. For a peer you already have, the address on record stays: the DHT's word does not move it (see [Address changes](#address-changes))

> **Note**: DHT lookup requires the target node to have been discovered through the network. For first-time connections between isolated networks, use the endpoint URL method.

## Sharing Connection Info

To let someone connect to your server, share:

1. **Your endpoint URL** - The URL where your server is accessible
   - For local network: `http://your-local-ip:4420` (the other server must allow private addresses: `FEDERATION_ALLOW_PRIVATE_ENDPOINTS` or `FEDERATION_ENDPOINT_ALLOWLIST`, see [SSRF Protection](#ssrf-protection))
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

| Level | How a peer gets it | What it opens |
|-------|--------------------|---------------|
| `unknown` | Added by URL, by `POST /peers/neo4j` without a level, from a bootstrap node's peer list or a DHT report; unblocking puts a peer back here | Nothing beyond the routes open to anyone; any known peer may send encrypted `/message`s, but not the data types |
| `seen` | Seen on the relay, reached by node ID (`/peers/connect-by-id`), or reset by the update from a release that verified without a signature ([Verification](#verification)) | As `unknown` |
| `verified` | Only by you: **Verify** (`POST /verify-peer`), where the peer signs your server's challenge with the key on record, or setting the level by hand | Memory and audio export and import, the data types of `/message` and relayed data messages ([Trust Gating](#trust-gating)) |
| `trusted` | Setting the level by hand, or being the server that answers at a bootstrap node your configuration marks trusted: the built-in node, the relay hub's origin, is one | As `verified` |
| `blocked` | Only by you: **Block**, or `POST /peers/neo4j` with `trustLevel: "blocked"` | Nothing: refused at every trust check, also with trust gating off ([Blocking](#blocking)) |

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

**Peers verified by an older release.** Releases up to 0.17.5 marked a peer `verified` without checking any signature, and that level opens memory and audio transfer. When you update, core migration `011` puts every `verified` peer in `data/federation/peers.json` back to `seen` and marks it (`reverify`, see [DATA.md](DATA.md#federation-peers-datafederationpeersjson)); the same is done for a `verified` level that only the Neo4j copy still holds. The Federation page shows **Re-verify** on those peers. Press **Verify** on each (the peer must run this release, see the table above), or set the level by hand if you know the peer by other means; either clears the mark. `trusted` peers, which only you or the bootstrap configuration can set, blocked peers and everything else are left as they were. The record does not say whether you or the old verification set `verified`, so a level you set by hand is reset too.

### Key changes

A void-server's ID is derived from its public key: `void-` and the first 8 hex digits of the SHA-256 of the key. Imports are named after the ID without its `void-` (`fed_1234abcd_...`), so a self-chosen ID could take another peer's import ids. Every peer is checked wherever it is recorded (the relay, a peer list, the DHT, an endpoint or the owner):

- **An ID of that derived form** (`void-` and 8 lowercase hex digits) must be the one its key gives. Nobody can claim the ID of a void-server you have not seen yet.
- **Every ID** is `void-` and 1 to 64 lowercase letters, digits and `-`. Then no two IDs share an import prefix: the first `_` of an import id always ends its ID part.
- **Any other ID** is taken as it is. The relay hub, for one, names itself (`void-mud-...`). It is bound to the first key it is recorded with, as every peer is ([Key changes](#key-changes)): another key claiming it later is ignored and you are told. A peer store that holds it already holds that binding.
- **A bootstrap node of your configuration is recorded from its own endpoint only.** What it answers there is authoritative for its ID, and the relay, a peer list or the DHT change nothing about that record. The hub does not check a registering ID against its key, and on a fresh install the relay lists peers before bootstrap runs. So a relay user could register under the hub's self-named ID first. When bootstrap reaches the hub, its answer replaces such a record (unprotected and known only through the relay). A derived ID is not taken over this way: a relay record that holds it is the server whose key gives it.

A report that breaks either rule is not recorded, and you get a notification. A stored peer like that is left out when the peer store loads, and dropped at the next save. A protected bootstrap node is never dropped by this check: it is kept, and you are told to check its key. A peer reported without a key is still recorded, and so is a key that is not an Ed25519 key at all: neither can sign anything, so neither can import or prove anything.

Trust belongs to the public key a peer was added with. When the relay, a bootstrap node's peer list, the DHT or an endpoint you add reports a known server ID with a different public key, the report is ignored, the peer keeps its key, address and trust, and you get a notification (adding by endpoint answers `409` instead). If the peer really has a new key, remove it and add it again, or enter the key yourself with `POST /api/federation/peers/neo4j`. Two cases take a new key: that owner call, and a bootstrap node from your configuration that still answers at the endpoint on record. Either way the peer's trust starts again (from the level you pass, or the one the bootstrap configuration gives) and a block stays.

A peer that was first reported without a key stays without one in the same way: a key that the relay, a peer list or the DHT reports for it later is not taken, since whoever reported one first would become that peer. Such a peer cannot be verified; enter its key with `POST /api/federation/peers/neo4j`, or remove it so that it is added again with its key.

### Address changes

A peer's address is as much a part of it as its key: sync requests, with this server's signed identity, go there. The first address reported for a peer that is new here is taken, if it passes the [endpoint check](#ssrf-protection); a bootstrap list entry with any other address makes the peer relay-only, and an announcement with one is refused. After that the address changes in two ways only:

- **You change it**: add the peer again by URL, or enter it with `POST /api/federation/peers/neo4j`.
- **The peer signs it**: a DHT announcement signed with the key on record for that peer moves it to the endpoint in the announcement. A peer held without a key cannot be moved this way.

Nothing else moves a known peer: not an entry in a bootstrap node's peer list (with or without a key), not an unsigned announcement, a `/dht/find-node` answer or a lookup by node ID, not a relay join, and not a bootstrap node that answers under that peer's server ID from its own address (the peer gets none of the node's configured trust either).

Removal follows the same rule. A peer is dropped when you remove it, or when an address you named (a peer you add by URL, a bootstrap node of your configuration) is answered by a server with a different server ID: the record at that address is the server's old identity and is replaced. A report from another server that a different peer now lives at an address removes nobody; both records stay.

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

Two cases go the other way, once: a block, a `seen` level or a peer that an earlier version wrote to Neo4j only is taken into `peers.json` the first time the copy is reconciled, and if `peers.json` is missing at startup the peers, blocks included, are restored from Neo4j. A `verified` level in a node that this mirror did not write comes from a release that checked no signature: it is taken in as `seen` with the re-verify mark (see [Verification](#verification)).

The health score moves by one rule everywhere: up 0.05 for a successful check, ping or message, down 0.1 for a failed one or when the peer leaves the relay. These are all things this server does or sees itself: its own health checks, pings, verifications and messages, and the relay it is connected to. What others say does not count: `POST /ping` answers any caller (with this server's ID and public key) and records nothing about the server ID the caller names, and a report about a known peer (a bootstrap list, an announcement) leaves its health and "last seen" alone. Health never changes trust.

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

Only `shared` memories are exported, pinned or listed in the marketplace; memories scoped to a space, a person or a plugin never leave the server (see [MEMORIES.md](MEMORIES.md#scopes)). An export holds only this server's own memories: one that came from a peer, the marketplace, another author's record or a fetched web page or an imported calendar file (source `federation`, `marketplace`, `record`, `web` or `calendar-import`, withdrawn or not) is never exported ([MEMORIES.md](MEMORIES.md#memories-from-someone-else)). Imported memories are held in the memory review inbox (Memories → Inbox) until you approve them; nothing from a peer is written to the graph or recalled before that.

### What an import checks

An export is a manifest, the exporting server's signature over it, and the items. The manifest lists two hashes per item:

- `contentHashes`: the hash peers deduplicate on. For a memory it covers the text, category and tags; for a track the mood and the musical structure of its code (tempo, instruments, effects).
- `itemHashes`: a SHA-256 digest of every field of the item that an importer stores: for a memory its id, text, context, impact, significance, category, stage, importance, tags, type and timestamp; for a track its id, mood, code and date; for both the source server and the content hash.

The importing server trusts neither the items nor what they say about themselves:

1. **The manifest** must be signed by a known peer that is not blocked (or by this server, for your own export), checked against the key on record.
2. **The source** must be the server the export came from. When your server pulled it (`/memories/sync/:peerId`, `/audio/sync/:peerId` and the previews), the manifest must name that peer; when a peer pushed it (`/memories/import` as a peer, a `memory_share` or `audio_share` message, encrypted or relayed), it must name the pushing peer. A peer can therefore not pass on another server's export, or wrap its own items in a manifest your server signed. Only the owner (`/memories/import` and `/audio/import` with the admin role) can import any known peer's export.
3. **Each item** has its content hash and its item hash recomputed from what arrived. The content hash must equal the one the item claims and be listed in the manifest; the item hash must be listed too; and the item must name the manifest's source server. An item that was changed, swapped or added after the manifest was signed fails one of these and is listed in the answer's `errors` (`Content hash does not match the content`, `Content does not match the signed manifest`, `Not listed in the signed manifest`, `Names a different source server than the manifest`); the rest of the import goes on.
4. **The wallet signature** must cover the item hash and come from the manifest's `signingWallet` (see [Memory Signing](#memory-signing)).

An export without `itemHashes` (0.17.5 and older) is refused whole unless `FEDERATION_ALLOW_LEGACY_PEERS=true` ([Mixed versions](#mixed-versions)).

### Supersession between servers

When you mark one of your memories as superseded by a newer one ([MEMORIES.md](MEMORIES.md#entities-links-and-timelines)), the export carries that link with the newer memory. The signed manifest's `supersessions` lists `{ newer, older }` for each live supersession from an exported memory to an older `shared` memory of your own. Revoked links, links to a scoped memory and links to someone else's memory are left out, at most 1,000 an export. The list is there even when it is empty: it says that the memories carried supersede nothing else now. It is left out only when the lookup failed, and older releases ignore it.

The receiving server does not write the link. It takes pairs whose newer memory the export carries, at most 1,000: one it holds now, one already waiting in the Inbox, or one you approved from that peer before. That last case is the usual one: the peer marks a memory it sent you earlier as replaced by another it sent earlier. Pairs wait in `data/memories/graph-review.json` until both memories are in your graph, so a pair whose memories you already have is asked about at once, and otherwise once you approve both from the Inbox, in either order. It is asked in **Graph review**, as "A peer replaced one of its memories with a newer one". Approving it as the peer said writes the link marked `by: 'peer'`. Any other choice (the older one stands, both stand) is recorded as yours (`by: 'owner'`). Either can be revoked like any other link.

A peer can only name its own memories. Before a pair is asked about, both memories must have been imported from that peer, by what your server recorded when you approved them (`federationSource`, and `federationKey`, the peer's public key then), and the peer must still be held with the key that signed the export. The id of an import is not the test: it only repeats the server ID. A pair that fails is dropped, and so is a pair you already decided.

**When the sender takes it back.** Each export states the supersessions of the memories it carries in full. If a later export carries the newer memory without the pair, the sender revoked the link, or stopped sharing the older memory. A waiting pair is then dropped, and so is one still pending in Graph review. A link you already approved as the peer said stays: it is your decision. Graph review shows it as "The sender revoked this", with **Revoke it here too** (the link is revoked here and both memories stay) and **Keep it**. A list that is full (1,000 pairs) or missing says nothing about what it leaves out. A newer memory the sender stops sharing is simply not sent again, so nothing changes for what you hold about it.

Entities, mentions, contradictions and typed relations stay on the server that made them. The receiving server links what you approve to its own entities by name.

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

An export holds the newest memories that match every filter, up to `limit` (1000 when it is not given): the filters are part of the query, so memories that do not match never use up the limit. With `since`, every match (up to 10000) is read, checked against `since`, and the newest `limit` of those are exported.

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

## Plugin messages

Plugins with the `federation` capability ([PLUGINS.md](PLUGINS.md#federation-messages-federation-capability)) send their own messages to peers and answer theirs; [peer chat](../plugins/void-plugin-chat/README.md) is the one that ships. Design: [ADR 0031](decisions/0031-federation-chat-plugin.md).

- **On the wire** a plugin message is the sealed envelope of `/message` (`{ fromServerId, encrypted, signature }`): `{ type: 'plugin_message', plugin, kind, payload, from, timestamp }` encrypted to the peer's server key and the ciphertext signed with the sender's. Only the recipient can read it, and it says nothing in the clear about which plugin or kind it is. Its nonce and ciphertext are base64 (`encrypted.encoding: 'base64'`, covered by the signature); other secure messages keep base58, and a type sealed in the other encoding is refused.
- **The answer is sealed too**: `{ success: true, sealedResponse }`, where `sealedResponse` is an envelope from the receiving server holding `{ type: 'plugin_message_response', inReplyTo: <the message's nonce>, success, reply?, code?, error? }`. The sender accepts only an answer that verifies against that peer's key on record and names the message it sent; any other answer is `unconfirmed`, so nothing on the path can make a message look delivered, or refused, when it was not.
- **How it travels.** To a peer with an address: `POST /api/federation/message`, like any secure message. To a relay-only peer that is on the relay now: the same envelope as `relay:sealed`, addressed by server ID, and the sealed answer comes back the same way ([package README, Sealed messages](../packages/federation-bootstrap/README.md#sealed-messages)). Only a hub that lists the `sealed` feature when this server registers is sent one; with an older hub the send fails at once as `relay-unsupported`. This server lists `sealed` when it registers, and the hub refuses to deliver to a peer that did not (an older release: `unsupported`). A peer that is slow to answer is reported by the hub after 12 s, past the 10 s a plugin handler may take: the message reached it, so the send is `unconfirmed`, not failed. Incoming relayed messages are held to the federation rate limit (60 a minute) per sender before they are opened, and an older sender's `sealed_message` is answered as unsupported. The receiver refuses a relayed envelope whose sealed sender is not the sender the hub names, and opens only plugin messages from the relay. A relay-only peer that is not on the relay cannot be reached; nothing is queued.
- **On receipt** the envelope passes the checks of `/message` (known peer, signature against the key on record, not blocked, fresh, once), then goes to the loaded plugin with the same short name, if it registered that kind; otherwise the sender gets `not-accepted`. A user-installed plugin takes messages only once the owner allows it (Plugins › Connections). Payloads are JSON objects of at most 32 KiB; the plugin's answer goes back sealed (at most 8 KiB).
- **Older releases** cannot decode the base64 envelope and answer with an error, which the sender reports as `failed`.
- **Which peers a plugin answers** is the plugin's decision. Peer chat answers only when its owner turned it on, and only peers at `verified` or `trusted` (the bar of `FEDERATION_REQUIRE_VERIFIED_PEERS`) or ones the owner allowed by hand.

## Sharing Audio

An audio track is code for an audio engine (Tone.js, or Strudel when installed; [MEDIA.md](MEDIA.md#engines)): playing one runs it in your browser, in a sandboxed frame that cannot read the app's storage or call the API as you ([SECURITY.md](SECURITY.md#audio-preview)). Tracks are exported and imported with `/audio/export`, `/audio/import` and `/audio/sync/:peerId` (Audio › Sharing in the UI), or arrive from a `verified` or `trusted` peer as an `audio_share` message. However a track arrives, the same rules apply before anything is stored:

- **The export** must carry a manifest signed by a known peer that is not blocked (or by this server, for your own export), and that peer must be the one the export came from ([What an import checks](#what-an-import-checks)). With `FEDERATION_REQUIRE_VERIFIED_PEERS=true` the peer must be `verified` or `trusted`, as for memory imports.
- **Each track** needs a plain id (`[A-Za-z0-9_-]`, at most 80 characters: the form library ids have), code of at most 200 KB, a mood that is a plain label and a SHA-256 content hash. It must be the track the manifest was signed for: its content hash is taken from its code on this server, never from the fingerprint or hash the sender wrote, and its item hash (which covers the code itself) must be listed in the manifest. It also needs a valid wallet signature of that item hash; `FEDERATION_REQUIRE_SIGNATURES=false` admits unsigned tracks, as it does unsigned memories. A track that fails a check is listed in the answer's `errors` or `signatureErrors` and the rest of the import goes on.
- **The local id** is `fed_<24 hex>`: a hash of the sending server's id and the track's id there. Nothing the sender wrote becomes part of a file name, the track's files (`<id>.js`, `<id>.json`) are written only to `data/audio/library/`, and the same remote track always maps to the same local one. Tracks imported by earlier versions keep the id they have (`fed_<server>_<remote id>`).
- **The engine** travels with the track (`engine`, absent for Tone.js) and is part of what is signed: the content hash of a non-Tone.js track covers its engine, and its item hash appends the engine, so a Tone.js track hashes as it did before engines. A track for an engine this server does not know is refused ("Unknown audio engine"). A track for a known engine that is not installed here (Strudel before you install it) is imported and listed as **Needs Strudel**; it waits for review like any other, and nothing is installed on its behalf.
- **The source** is recorded on the track: `source: "federation"` and `provenance` (`sourceServerId` from the signed manifest, never from the track's own claim, `originalId`, `contentHash`, `importedAt`, and `signer` when a signature was verified). The sender's fingerprint is not kept.

- **Sample files** of a Strudel track (`'samples/<file>'` from **Audio › Samples**, [MEDIA.md](MEDIA.md#samples)) travel with it by hash; see [Sample files](#sample-files).

**Review.** An imported track is stored with `review: { "status": "pending" }` and is shown in the library with a Review badge instead of a player. Until you approve it (the Approve button on the track's page, or `POST /api/audio/library/:trackId/approve`, owner only, audited as `audio.library.approve`) it is not played in the browser, not rendered and not exported or published again; you can read its code, and deleting it is the way to dismiss it. Approving takes the track's fingerprint from its code on this server, as for a track you saved yourself. Tracks imported before this review existed wait for approval too. At most 200 tracks wait at once; further ones are refused until you approve or delete some.

Why tracks have no separate inbox like memories do: an imported memory would be recalled into model prompts on its own, so it is kept out of the graph until approved. A track does nothing on its own: nothing selects or runs library code automatically, and the only things that execute it are the player, the renderer and a peer that receives it, which are exactly the three things a pending track is barred from. So the hold lives on the track in the library, where its code can be read, rather than in a second store. Unlike the memory inbox, deleting a pending track leaves no tombstone: a peer can offer it again on a later sync.

### Sample files

A Strudel track can name sample files from `data/audio/samples/`. They are content-addressed ([ADR 0020](decisions/0020-shared-tracks-carry-samples-by-hash.md)): the export's signed manifest lists, under `samples`, each file an exported Strudel track names and this server has, as `{ track, name, sha256, size }`. A peer's track passes on only the files it brought (its `provenance.samples`, by name and hash), never other files of the owner's its code may have come to name. Files past 16 MiB and files that are not audio are left out, and the list holds at most 32 files and 32 MiB per track and 256 files per export. The bytes are not in the export, which keeps it within the federation body caps. Instead the importing server fetches each file it does not already have from the exporter's `GET /api/federation/audio/samples/:sha256`. That route answers the same peers as the export (`verified` or `trusted`, signed request), each peer at most `FEDERATION_RATE_LIMIT_MAX` times a window, and serves only files that a track it would export may share: never a file only a pending peer track uses, and never any other file in the directory. Hashes are kept per file by size and modification time, so looking up an unknown hash reads no file. A manifest without `samples` is what older servers send; servers with this change still import their tracks, except a Strudel track that names sample files, which is refused (see below).

On arrival:

- **A track may name only listed files.** A Strudel track whose code names a sample file the manifest does not list for it is refused, since that reference would play whatever file of that name is here. The names are read by the scanner the checks and the renderer use, so an escape such as `'samples/ki\ck.wav'` counts as `kick.wav`.
- **Only what was signed is kept.** A file is kept only when the code names it, the manifest lists it for that track, and the bytes that arrive have the listed size and SHA-256. Then it is checked like an upload: name rule, 16 MiB, audio sniffing. Imports run one at a time. One import fetches at most 128 MiB of sample data within 5 minutes (each file within 60 seconds), and the tracks of one peer that wait for review hold at most 256 MiB of files they brought.
- **The owner's names are never taken.** A peer's file is stored as `<stem>-<first 12 hex of its sha256>.<ext>` (`kick.wav` becomes `kick-3fa2b1c9d0e1.wav`), and the peer track's code is rewritten to that name before it is stored, at the positions the scanner found the references. If the rewritten code would still play a file it did not bring, the track is refused. The exception is when the owner already has the same bytes under the name the code uses: then nothing is stored or rewritten. Because the name is derived from the content, a file that several tracks or syncs bring is fetched and stored once.
- **A file that does not come is still renamed** in the code. The track then fails its checks with `sample-missing` instead of playing an owner's file of the same name. A file may fail to arrive because the peer did not answer, the bytes were not the listed ones, it is not audio, or the peer is relay-only and the export did not carry it (see below).
- **The track keeps waiting for review.** Its `provenance.samples` lists each file as `{ name, sha256, size, storedAs, error }`, and the track's page shows where each was kept or why it was not. The files appear in **Audio › Samples**, used by the peer track. Deleting the track (which is how a pending one is rejected) deletes the files it brought that no other track uses, and so does a track that fails to be stored.

**Files that did not arrive are fetched again.** Every later import from the same server (a sync, a relayed share, a pasted export) first tries the files that server's tracks still lack, by the hash recorded when each track arrived: from the files the export carries, else from that server's `GET /api/federation/audio/samples/:sha256`. The code already names their content names, so it does not change, and an approved track stays approved. The same budget, deadline and per-peer quota apply. The owner can also ask at once: **Fetch the missing files again** on the track's page (`POST /api/audio/library/:trackId/samples/fetch`, owner-only, audited as `audio.library.samples.fetch`).

**A peer that cannot be fetched from gets the files inside the export.** The hub carries no requests between servers ([Relay-only peers](#relay-only-peers)), so a server that reaches the exporter only through the relay, or by hand, cannot ask for files by hash. Instead the export can carry them: **Audio › Sharing › Export** with **Include the sample files** adds `sampleFiles: { <sha256>: <base64> }` beside the manifest, and **Download** saves the export as a file for the other owner to load under **Import Tracks**. The same field is read from an `audio_share` a peer relays. The files need no signature of their own: each is kept only when its bytes hash to an entry the signed manifest lists, and then passes the same checks as a fetched file. Only the owner's export carries them (a peer's `POST /api/federation/audio/export` never does: it fetches by hash), and only as many as keep the export within `FEDERATION_MAX_BODY_SIZE` (5 MiB by default); `sampleFilesLeftOut` counts the rest, which an importer that can reach this server still fetches by hash.

## Token-Gated Access

Memory sharing can be gated by $CLAWED token balance:

| Routes | Feature | Required tier |
|--------|---------|---------------|
| `/gated/memories/export`, `/gated/audio/export` | `federation:read_memories` | DISCIPLE (500,000 $CLAWED) |
| `/gated/memories/import`, `/gated/audio/import` (admin first) | `federation:write_memories` | ACOLYTE (1,000,000 $CLAWED) |
| `/gated/memories/sync/:peerId`, `/gated/audio/sync/:peerId` (admin first) | `federation:sync_peers` | DISCIPLE (500,000 $CLAWED) |

`GET /token-gate/config` lists every tier and feature; the relay hub applies its own threshold when this server signs in to it ([SECURITY.md](SECURITY.md#federation-security)).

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

**When the balance cannot be read.** Balances come from the Solana RPC (`SOLANA_RPC_URL`, else Helius with `HELIUS_API_KEY`, else the public RPC); each request has an 8 second limit and a rate-limited answer (429) is not retried. A read is reused for a minute. Only a wallet with no $CLAWED token account reads as 0, and an address that is not a wallet (not base58 Ed25519, or off the curve) answers 400. A read that fails (the RPC does not answer, refuses or rate-limits) never counts as 0: it is reused for 10 seconds, and the wallet's last known balance stands in for it, marked stale (`stale: true` and `checkedAt` in `GET /token-gate/check` and in the relay status's `discipleInfo`), for at most an hour after it was read. A balance becomes last known only after a wallet proof on a gated route and for this server's own relay wallet, never from an anonymous `GET /token-gate/check` (which is also limited to 10 requests a minute per client), so no caller can push those out. With no last known balance, or one older than an hour, the gated routes and `GET /token-gate/check` answer `503` ("could not be read"), not `403`, and the relay status answers with `discipleInfo: { unavailable: true }`. The log names the error's code, never its message, which can carry the RPC URL and its key.

Holding tokens opens the reads only (`/gated/memories/export`, `/gated/audio/export`). The gated routes that write to this server or make it contact a peer (`/gated/memories/import`, `/gated/memories/sync/:peerId`, `/gated/audio/import`, `/gated/audio/sync/:peerId`) are owner actions like `/audio/import` and the `/sync/:peerId` routes: they need the admin role first (`403 Admin role required` otherwise) and then the wallet proof.

## IPFS Memory Distribution

Pin memories to IPFS for decentralized storage. A pin is not a published record: it carries no signature, its CID changes each time the memory is pinned, and it can be unpinned. To publish a memory permanently, see [Published Records](#published-records).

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

# List what is pinned on Pinata: the newest 1000 at most; total is Pinata's count and truncated says there are more
curl http://localhost:4420/api/ipfs/pinata/pins
```

## Published Records

A shared memory can be published as a record: a small JSON document, signed by this server's wallet and addressed by its CID, that is never changed ([ADR 0014](decisions/0014-published-memory-records.md)). Corrections (`patch`), withdrawals (`invalidate`) and notes (`annotate`) are new records that point at the old one, so the history only grows. Publishing, patching, withdrawing and the History view are described in [MEMORIES.md](MEMORIES.md#publishing-a-record); the files are in [DATA.md](DATA.md#published-records-datafederationrecords).

- **Who can change a record.** Only the wallet that signed the `publish` record can patch or withdraw it; a patch or withdrawal signed by anyone else is stored but not counted. Anyone can add a note, shown with its author. A withdrawal is final.
- **Where records come from.** Each held record has an origin: `own` (published here, or signed by a wallet on this server and claimed), `cid-import` (you imported it by CID) or `peer:<server id>` (mirrored). Only own records can be patched or withdrawn here, and they cannot be unpinned or dropped.
- **How long a record lasts.** This app never deletes or changes a record it published. Permanence across the network comes from other servers holding copies: a record that only its publisher's node holds is gone if that node and its `data/` are lost. Mirroring (below) is how peers keep copies.

```bash
# Import another author's published record by its CID (held in the inbox for review;
# 201 with outcome held or edit-held, 200 for a withdrawal or a note; see docs/MEMORIES.md)
curl -X POST http://localhost:4420/api/federation/records/import/bafkrei... \
  -H "Content-Type: application/json"

# Keep an imported memory whose record its author withdrew
curl -X POST http://localhost:4420/api/federation/records/keep/MEMORY_ID
```

Importing a record is owner-only and stays on this server: the record's block is fetched from your own IPFS node (so the node must be able to reach the network that has it), verified, stored in `data/federation/records/` and pinned, and the memory waits in the inbox. Import by CID does not use peers or trust levels (mirroring, below, does). It refuses an author you blocked there (409). How it works, its limits and what each kind of record does: [MEMORIES.md](MEMORIES.md#importing-a-record).

### Mirroring published records

Mirroring stores and pins other authors' published records on this server, so a record outlives its author's node. It never writes to your memory graph, and puts a new memory in the inbox only when you turn on **Propose new records** (below).

- **When.** A scheduled job, `federation-record-mirror`, runs every 6 hours when federation starts. **Run now** on the Records tab starts one at once. With the mode `off` no peer is selected, and with the IPFS feature off each selected peer is only recorded as skipped, with the reason; either way a run still applies the corrections and withdrawals waiting in `pendingApply` (below).
- **Which peers.** The mode setting: `trusted` (the default), `verified` (verified and trusted peers) or `off`. A blocked peer and a peer you know only through the relay (no direct address) are never mirrored.
- **What it does per peer.** It asks the peer for the head of each author's record chain (`GET /api/federation/records/head`, answer `{ success: true, heads: [{ author, head, count }] }`; at most 8 heads are read). From each head it follows `prev` links back to a record it already holds, or one it dropped, or the start of the chain. Each record is checked against its CID and its author's signature, pinned and stored in `data/federation/records/` with the origin `peer:<server id>` ([DATA.md](DATA.md#published-records-datafederationrecords)). The bytes come from your own IPFS node first; when it cannot fetch one, the rest of that peer's run uses `GET /api/federation/records/:cid` on the peer (at most 64 KiB, signed like other peer requests).
- **Limits.** All are settings (Records tab, or `PUT /api/federation/records/mirror/settings`, which also takes `autoPropose` and `burnToPropose`): a storage budget for mirrored records (default 256 MiB, 1 MiB to 16 GiB), records per peer per run (default 500, 1 to 5000) and seconds per fetch (default 30, 1 to 120). When the budget is full the run stops and you get one notification, sent again only after a run that is neither stopped by the budget nor aborted.
- **Resume points.** A walk that stops early (limit, budget, shutdown, a failure) saves a resume point for that author, and the next run continues from it before walking from the head again. When a resume point cannot be fetched, the walk from the peer's newest record still runs, and if that walk is itself cut, its cut point is kept beside the stuck one (at most 4 per author, the oldest dropped first), so the records below both are still fetched. A resume point that failed once is asked of the peer's route only, so it costs no IPFS timeout and does not move the rest of the run to the route, and it is given up after 5 failed fetches in a row.
- **Interrupted runs.** A run marks each peer as running until it saves that peer's result. If the process stops in between, the next run queues the corrections and withdrawals (and, with **Propose new records** on, the publish records) stored since the mark, so their apply is not lost.
- **Removed peers.** The saved run state of a peer that is no longer in the peer list is pruned at the start of each run. A blocked peer is still in the list and keeps its state.
- **Failures are logged with their cause.** An IPFS fetch, pin or add failure and a store failure are logged with the local error's code or message. When a record's store write fails after its pin, the pin is taken back only if this run added it (the pin registry did not list it before) and the store still does not hold the record, so a pin something else needs is never removed.
- **What a peer says is not kept.** A peer's own error text never reaches the logs, the state file or the status answer; they hold only an HTTP status or a fixed phrase.
- **Memories you imported.** A mirrored correction of a record you imported a memory from is held in the inbox as an edit, and a mirrored withdrawal marks that memory withdrawn with one notification, as importing them would ([MEMORIES.md](MEMORIES.md#mirrored-corrections-and-withdrawals)). Any other mirrored record is only stored. **Review** on the Records tab runs the import by CID for it.
- **Propose new records** (`autoPropose`, off by default). When on, a `publish` record newly mirrored from a `trusted` peer (never a `verified` one) is held in the memory inbox exactly as importing it by CID would: a `record` item at the record's current version, marked as an untrusted source. It is not proposed when its author is blocked, when you published it, when it was withdrawn, when a memory was already imported from it, when a version of it already waits in the inbox, or when you approved or dismissed that version in the last 30 days. At most 20 are proposed per peer per run (the rest wait in `pendingApply` for later runs), and none while the inbox is half full or more (100 of its 200 items): such a record, or one the full inbox refuses, is not proposed and not retried, so proposals never crowd out your other inbox items. Records mirrored before you turned it on are not proposed; use **Review** for those. A proposal that waits for Neo4j is kept in `pendingApply`, and dropped from there when you turn the setting off or the peer is no longer `trusted`.
- **Drop.** `POST /api/federation/records/drop/:cid` drops one mirrored record and `POST /api/federation/records/drop-author/:author` all of an author's. A drop unpins the record, deletes its file and logs it; only a mirrored record can be dropped (409 for any other, 404 for one not held). A record a memory on this server depends on is kept: the root of a record a memory points at (a memory you imported, usually), or a patch or withdrawal of that root signed by the root's author, answers 409. A patch, withdrawal or note on it by anyone else counts nothing in its history and can be dropped, and dropping an author's records skips those and answers how many it kept (`kept`). Delete the memory first to drop them. A note is never depended on. When the memory graph cannot be reached the drop is refused (503), because it cannot be checked. A drop and the approval of a record in the memory inbox take the same lock, so a drop never lands between an approval's check and the pointers it writes; an approval whose record was dropped first is undone and its item stays in the inbox. The walk does not fetch a dropped record again, and stops at it. A dropped record shows in its record's history on this server as unavailable (`unavailable` and `dropped` in the history answer, **Dropped** in the History view); the history of a dropped root answers 404 saying it was dropped. Importing a dropped record by its CID brings it back, unless its author is blocked.
- **Block.** `POST /api/federation/records/block/:author` (at most 1000 authors) makes the mirror ignore that author's heads, keeps their mirrored corrections and withdrawals from acting on a memory you imported (also ones stored before the block), and makes import by CID refuse their records (409). It does not drop what you already hold; drop those separately. `DELETE` on the same path unblocks, and queues that author's mirrored corrections and withdrawals (one per record: its withdrawal, else its current version when that is a correction) in `pendingApply`, so the next run applies what was ignored while they were blocked.
- **The owner routes** (all owner-only): `GET /api/federation/records/mirror` (settings, usage, peers with their last run, your own records, mirrored authors, blocked authors, `pendingApply`), `PUT /api/federation/records/mirror/settings`, `GET /api/federation/records/mirrored` (ranked by verified burn, then newest, at most 500, `?author=`; each record carries `burn: { amount, meetsMinimum }`), and the drop and block routes above.
- **The peer routes** are open to `verified` and `trusted` peers with a request proof (see the table above). `head` lists this server's own records only; `:cid` answers only an own record (404 for any other CID), so a server cannot be used to read what it merely mirrors.
- **Records that could not be applied.** Mirrored corrections and withdrawals, and with **Propose new records** on the publish records to propose, are kept in `pendingApply` (oldest first, a withdrawal once per record; over 1000, the oldest proposals are dropped, then the oldest corrections, then the oldest withdrawals of records no memory pointed at when Neo4j last answered, each named in the log; a withdrawal of a record a memory points at is never dropped, and after one was dropped the next run Neo4j answers queues again every mirrored withdrawal of a record a memory points at, so none is lost to a memory made just before an outage): one of a record held here that you did not publish, by an author you have not blocked, while the graph is down or when applying it fails (another version waiting in the inbox, a full inbox), any a run stored but did not apply because it was stopped (shutdown or a crash), and those of an author you unblocked. While Neo4j answers, a correction or withdrawal of a record no memory on this server points at is not queued at all. The list is retried at the start of each run, before any peer is asked. The Records tab shows how many are waiting. A correction already waiting in the inbox, a version you approved or dismissed in the last 30 days, a patch of a withdrawn record, or a record by an author you blocked is not retried. A correction or proposal is given up, named in the log, after 10 failed applies (waiting for Neo4j does not count); a withdrawal is retried until it applies. Rolling back to a release before this one reads only the bare CIDs of an older list, so entries added since are dropped on rollback.


### Pinning a record on Pinata by its CID

A record this server holds (your own, one you imported by CID, or a mirrored one) can be pinned on Pinata under its own CID, so anyone can fetch it while your node is offline. Pinata fetches the record from the IPFS network itself; nothing is uploaded, so the CID cannot change. The older **Publish to Pinata** button on the IPFS page re-uploads a file and Pinata gives the upload another CID, so it is not offered for records and the server refuses it for any CID the record store holds, in any spelling (409). Why this works the way it does: [ADR 0016](decisions/0016-records-remote-pin-by-cid.md).

- **Where.** The **Remote pins** card on the Records tab (pin any held record by its CID, and every job with its state), and **Pin on Pinata** under each version in a record's history.
- **Needs** Pinata turned on with a JWT on the IPFS page, and a Pinata plan and key that can pin by CID. Pinata offers it on paid plans only. The server asks Pinata's current API (`POST /v3/files/public/pin_by_cid`, key scope `org:files:write`) and, when the key is refused there (401, 402 or 403), the legacy `POST /pinning/pinByHash`. When both refuse it, the card says plainly that the plan or key does not support pinning by CID; nothing else is tried. A 401 from both means the JWT itself is invalid or revoked: that is said instead, and not saved as a plan answer. That answer is kept for that key (a hash of the JWT, not the JWT), and **Try again** asks Pinata again, for after a plan change. A key that worked only on the legacy API goes straight to it next time.
- **Jobs.** A job is **Queued** (Pinata's `prechecking`, or `backfilled`: waiting behind 250 other searches), **Searching** (`searching` or `retrieving`), **Pinned on Pinata** or **Failed** (`expired`: not found within a day; `over_free_limit`, `over_max_size`, `invalid_object`, `bad_host_node`; each with Pinata's meaning). A scheduled job, `federation-record-remote-pins`, runs every 30 seconds while federation runs and asks Pinata about each active job when it is due, waiting longer after every check (30 seconds, 1, 2, 5 and 10 minutes, then every 30 minutes). It first looks for the file among Pinata's pinned files, then in the pin queue. At most 20 jobs are checked per run; the rest stay due for the next. When a check finds Pinata unavailable (no answer, 429, a 5xx, or the key refused with 401 or 403), the run ends there and every due job it did not reach waits for Pinata's `Retry-After` (at most an hour), or else for its next backoff step, so an outage costs one request per run. A job not pinned 26 hours after it was asked fails here. **Check now** asks at once, and **Check again** asks whether Pinata still holds a pinned record: if it no longer does, the job fails and can be pinned again. A manual check and the scheduled one share a single request, so a check counts and notifies once. When a job is pinned or fails you get a notification. Jobs are saved in `data/federation/record-remote-pins.json` ([DATA.md](DATA.md#remote-pins-datafederationrecord-remote-pinsjson)), so the checks continue after a restart. A failed job can be asked again; a job that is active or pinned is reused.
- **Your node must be reachable.** Pinata finds the record on the IPFS network, so this node, or a peer that mirrors the record, must stay online and reachable until the pin lands. When the node's reachability check says it is publicly reachable, its public addresses are given to Pinata as host nodes, so Pinata can connect to it directly. Otherwise no host node is given (an address Pinata cannot reach fails the job), and the job shows that the node is not reachable: forward port 4001 (TCP and UDP) to the node, or keep a reachable mirror online.
- **API** (owner-only): `GET /api/federation/records/remote-pins` (`configured`, `reason`, `capability: { supported, api, reason, checkedAt }`, `jobs`), `POST /api/federation/records/remote-pins/:cid` (202 with the new job; 200 with `reused: true` when one is active or pinned; 400 for anything but a record CID, 404 when the record is not held, 409 when Pinata is not set up or cannot pin by CID, 502 for any other Pinata answer) and `POST /api/federation/records/remote-pins/:cid/check`.
- **Your plugin statements** are pinned on Pinata the same way, on your click or automatically once you turn that on (off by default), with jobs of their own (`plugin-statement-remote-pins`, `data/federation/plugin-statement-remote-pins.json`) shown on the Plugins page's Discover tab ([PLUGINS.md](PLUGINS.md#pinning-your-statements), [ADR 0033](decisions/0033-own-plugin-statements-pinned-on-ipfs.md)).

### Record burns

Burning $CLAWED for a published record is the manifesto's signal of intent: spam becomes expensive, meaningful assertions carry weight. A burn is a Solana transaction that burns tokens and carries one memo, `void-burn:v1:<record CID>`, signed by the wallet that burned; the transaction is the proof, so anyone can check it on chain and no server takes a peer's word for one. The record format does not change ([ADR 0027](decisions/0027-record-burns.md)). A burn by the record's author is its burn; a burn by any other wallet backs the record (an endorsement, [ADR 0036](decisions/0036-record-burn-endorsements.md)) and is counted apart, never instead of the author's. An unburned record stays valid everywhere; burned records rank higher.

- **Burning is off by default.** Turn it on in the **Record burns** card on the Records tab. Then each version, withdrawal and note of a record this server signed offers **Burn $CLAWED** in its history. The dialog asks the server for a quote and shows exactly what will happen: the amount, the token mint, the wallet it leaves, the network, the memo and the balance after. You tick that the tokens are destroyed and cannot be recovered, then confirm. Change the amount and the quote is asked again. The burn is sent from the wallet that signed the record, through the wallet's RPC (Wallet settings).
- **Back this record.** Another author's record (in its history, or in the mirrored records list) offers **Back this record** while burning is on and this server has a wallet that did not sign it. It is the same two-step dialog, labelled as backing: you choose which of your wallets the tokens leave, the quote names the record's author, and the amount is at least the note minimum (100 by default), since less does not count. A record a wallet here signed is burned for as its author, never backed from here.
- **Network parameters.** Burns count on `mainnet-beta` for the $CLAWED mint by default. The minimum per kind of record: 1,000 for a publish, 250 for a patch, 250 for a withdrawal, 100 for a note (whole tokens). They are fixed token amounts that do not follow the token's price, and deliberately small so a mistaken burn costs little ([ADR 0027](decisions/0027-record-burns.md#amounts)); each server can change them, which changes only how it ranks. A burn under the minimum still shows, it just does not count as meeting it. For a local test cluster, set the network to `localnet` and the mint to a test mint.
- **Verification.** A burn counts once its transaction is finalized and checks out: it succeeded, its one `void-burn:v1:` memo names the record, and the wallet that burned the configured mint signed it. It is the author's burn when the record's author signed and burned; otherwise it is an endorsement by the wallet that burned (the one read by a chain scan or this server's backing burn; for a signature you name, the one wallet besides the author that burned). The check uses the token gate's RPC (`SOLANA_RPC_URL`, `HELIUS_API_KEY`, else the public mainnet RPC) and runs only while that RPC is on the configured network. The card shows which network the RPC is on.
- **Finding burns.** Your own burns are checked as soon as they are finalized. A scheduled job, `federation-record-burns`, runs every 30 minutes while federation runs: it checks pending burns, then reads the signatures of each author of a record you hold, newest first, and checks those whose memo names any record you hold: their burns for their own records, and their endorsements of other authors' records. Each transaction is fetched at most once per scan, however many held records its memo names. Only burns that count are written down: the record author's burn, or the read wallet's endorsement at or above the note minimum; junk and dust leave no trace. A scan reads at most 3000 signatures and fetches at most 25 transactions, then resumes where it stopped on the next run, so a burn under many newer (or junk) transactions is still found; an author whose scan caught up is read again after 6 hours (20 authors per run). **Check the chain for burns** in a record's history scans its author at once. **Proofs** on each version, withdrawal and note of a record's history lists every burn proof this server holds for it: whose burn and how much (the author's, or backing by another wallet), its state (verified, pending, rejected, failed, lapsed) with the reason, whether it counts and why not, where it came from (burned here, named by you, found on chain) and a link to the transaction. Below the list, **Add a burn by its transaction** names a transaction the scan cannot reach, such as an endorsement by a wallet that authored nothing you hold; it is checked on chain at once (`POST /api/federation/records/burns/:cid/proofs` with `{ "tx": "<signature>" }`). Turning **Find and verify burns** off stops all of it (no Solana RPC reads for burns).
- **Ranking.** Each version, withdrawal and note in a record's history shows its verified burn, and so does a record waiting in the memory inbox ([MEMORIES.md](MEMORIES.md#memory-inbox)). Endorsements show apart from the author's burn ("Backed 350 $CLAWED by 2 wallets"); one under the note minimum that you named or burned from here is shown but not counted. The mirrored records list puts records that meet their minimum first, then any burned record, by the author's amount, then by what other wallets burned to back them, then newest, and mirrored authors are ordered by what they burned themselves. Backing never makes a record meet its minimum. **Only propose records whose author burned $CLAWED** in the mirror settings (`burnToPropose`, off by default; needs **Propose new records**) proposes a mirrored publish to the inbox only when its burn meets the minimum.
- **For governance.** `getRecordBurns().getBurnWeight(cid)` (in `server/services/federation/records/record-burns.js`) answers `{ verified, amount, txs, raw, decimals, pending, minimum, meetsMinimum, network, endorsements }` from the ledger, with no RPC (`weights(cids)` for many at once). Everything but `endorsements` is the author's burn alone; `endorsements` is `{ amount, raw, wallets, txs }` of the counted burns by other wallets (`wallets` counts distinct burners). `amount` is a convenience number; `raw` and `decimals` give the exact amount. Canon weights read the author's burn only.
- **API** (federation admin; turning burning on, quoting and burning take the owner key or an owner sign-in): `GET /api/federation/records/burns/settings` (`settings`, `rpc: { network, matches }`, `wallet: { available, reason, addresses }`; `addresses`, the public addresses a record can be backed from, only for the owner), `PUT /api/federation/records/burns/settings` (any of `burning`, `verify`, `network`, `mint`, `decimals`, `amounts`), `GET /api/federation/records/burns/:cid` (`weight` and every `proofs` entry with its state; a verified one gives its exact `raw` amount and `decimals`, and says whether it is an `endorsement` and whether it `counts`), `POST /api/federation/records/burns/:cid/quote` (body `{ amount?, backer? }`: `backer`, an address of this server, backs another author's record; the quote then has `backing: true` and the record's `author`), `POST /api/federation/records/burns/:cid/burn` (body `{ quoteId, confirm: { amount, mint, wallet, network } }`, 201), `POST /api/federation/records/burns/:cid/proofs` and `POST /api/federation/records/burns/scan/:author`. Security: [SECURITY.md](SECURITY.md#record-burns).

```bash
# What would a burn for this record do? (burning must be on)
curl -X POST http://localhost:4420/api/federation/records/burns/bafkrei.../quote \
  -H "Content-Type: application/json" -d '{}'
# -> { "quote": { "id": "...", "amount": "1000", "mint": "ELus...pump", "wallet": "...",
#      "network": "mainnet-beta", "memo": "void-burn:v1:bafkrei...", "balanceAfter": 4000, ... } }

# Burn exactly that: repeat the four values you checked
curl -X POST http://localhost:4420/api/federation/records/burns/bafkrei.../burn \
  -H "Content-Type: application/json" \
  -d '{"quoteId":"...","confirm":{"amount":"1000","mint":"ELus...pump","wallet":"...","network":"mainnet-beta"}}'
```

## Canons

A canon is a signed, ordered list of published records kept by its stewards: the "canonical mindspace" of a group, which any server may follow and none has to ([ADR 0028](decisions/0028-canons-govern-published-records.md)). There is no global canon and nothing is subscribed by default. The **Canons** tab on the Federation page has everything below.

- **Documents.** A canon is made of signed documents in the same form as records (canonical JSON, Ed25519, a CID): `version` (name, description, stewards, threshold and the ordered record CIDs), `approve` (a steward's signature on a version) and `propose` (anyone's request to add or remove records). The first version's CID names the canon. Signing needs the wallet and federation features and a wallet; distributing needs IPFS or peers.
- **Stewards and threshold.** A version counts once the threshold of the stewards of the version before it signed it (its author counts). One steward and threshold 1 is early stewardship: each version the steward signs counts at once. Adding stewards and raising the threshold is itself a version the current stewards sign, after which the new stewards decide by the new threshold. A version short of signatures shows as **Waiting for signatures** with its count, and a steward on this server can **Approve** it. One steward key never signs two versions that follow the same one here.
- **Forks.** Two versions that both count after the same one mean a steward key was misused (a retired steward's key can always sign a branch off a version it once kept). A fork is never resolved for you: when stewards sign another version beside any version from your checkpoint to the current one (a late one beside a version the canon already moved past included), the canon shows **Forked** with each branch's first version, who signed it and its date, keeps following the version you last accepted (its records stay in recall), and moves only when you press **Follow this branch** (or **Keep this branch** for the one followed); the branch you chose is then fetched from peers and later versions on it are followed on their own again. A choice is never final: **Forks you chose at** keeps every fork you settled (the version before it and each branch's first version), and following another branch there, or any version by CID, fetches it back to a version held here and moves your checkpoint to it. Any other branch that starts before your checkpoint is history: it changes nothing here, and is not even kept. Dates are the signer's word: they are shown, never used to order anything, and a document dated more than 10 minutes ahead of your clock is refused.
- **Proposals.** Anyone with a wallet can sign a proposal against the current version (**Propose a change**). Send its CID to a steward, or let it reach them through peers. A steward drafting the next version ticks the proposals it accepts; their changes are applied to the record list, and the version lists them, so every subscriber sees which proposals were accepted. Each proposal shows its weights: **Support** (how many distinct keys proposed the same change) **Burned** (the verified $CLAWED burns behind the records it adds, e.g. `Burned 1,000 (verified on mainnet-beta)`, read from the [record burn](#record-burns) ledger, never from the chain while you look, and summed from the exact raw amounts). Weights inform; only the stewards' signatures and your own choice of branch decide: a heavily burned proposal stays open until a steward accepts it.
- **Subscribing.** Paste any CID of a canon's documents in **Subscribe to a canon** and choose how new records arrive: **Review each record in the inbox** (the default) or **Accept records automatically**. The server fetches the canon and walks it from the genesis, and shows the version it would follow (the last counted one, never one past a fork), with its records, stewards and signers; **Follow version N and subscribe** makes it your checkpoint. If the canon forked, it shows every branch's first version instead, and **Follow this branch** subscribes at the one you choose and walks on along it. From then on the canon only moves to versions its stewards sign after the last one you accepted. A canon you start is followed from its genesis; one you hold but do not follow shows **Version not chosen** until you confirm one. Once subscribed, the server imports the current version's records, at most 25 per sync: each is fetched and verified like an import by CID and held in the memory inbox as a published record with the scope `canon:<canon CID>` (or approved at once in automatic mode, through the same approval). At most 8 canons are subscribed at once. **Sync now** runs a sync; the scheduled job `federation-canon-sync` runs every 6 hours with federation.
- **Your memories win.** A record you already have a memory of (your own, imported, or from another canon) is not brought in again; a blocked author's records and withdrawn records are not brought in. Chat recalls subscribed canons beside your shared memories, leaves out a canon memory that says the same as one of yours, and ranks yours first at equal relevance. Each record row says what happened to it here.
- **Leaving.** **Unsubscribe** takes the canon's scope out of chat recall and deletes nothing: the memories, records and canon documents stay, and subscribing again brings them back. A record a later version removes leaves recall the same way (its memory is marked, not deleted) and comes back if a later version lists it again. Moving a canon memory to another scope keeps it whatever the canon does.
- **Fetching.** Documents come from your IPFS node, or from `verified` and `trusted` peers that hold them (`GET /api/federation/canons/:canon/docs?offset=N` answers a page of 1,000 CIDs, `{ success: true, docs: [cid, ...], next }` with `next` null on the last page; `GET /api/federation/canons/doc/:cid` the bytes, at most 64 KiB). Every document is verified against its CID and signature and checked against the canon it was fetched for before it is stored; a peer can leave documents out, never forge one. Only what you need to see is kept, bounded by each version's stewards rather than by counts: the line you follow from your checkpoint (history before it is pruned, but the genesis), after each version on it at most two counted versions per steward key (a branch is its first version; nothing after it is kept until you follow it), versions waiting for approvals only after the current one (one per key, a newer one replacing the older), and approvals of held versions by a steward of the version before, one per version and signer, never by the version's own author. A third counted version from one key after the same version is refused; a version you import or follow by CID is kept beyond these limits and replaces nothing. A walk back to a held version is checked step by step and stops at the first bad version (at most 1,000 versions or 4 MiB; at most 64 MiB from one peer per sync), and documents a peer listed that were refused are not fetched again (kept in `data/federation/canon-refused.json`, at most 10,000). Proposals no version accepted are kept up to 20 per author and 200 per canon; over that, the oldest from keys with no standing (not a steward, no accepted proposal) go first. **Add a document someone sent you** imports a proposal, approval or version by CID.
- **API** (owner-only unless noted): `GET /api/federation/canons`, `POST /api/federation/canons` (`{ name, description?, stewards?, threshold?, records?, note? }`; you must be a steward), `POST /api/federation/canons/import/:cid`, `POST /api/federation/canons/subscribe/:cid` (`{ mode?, head? }`: without `head` or an earlier checkpoint it answers `{ confirm: true, proposed, forked, forks }` and subscribes nothing), `POST /api/federation/canons/:canon/follow/:version` (follow a version: the checkpoint moves there), `GET /api/federation/canons/:canon`, `POST /api/federation/canons/:canon/unsubscribe`, `PUT /api/federation/canons/:canon/subscription` (`{ mode }`), `POST /api/federation/canons/:canon/sync`, `POST /api/federation/canons/:canon/versions` (any of `{ name, description, stewards, threshold, records, accepts, note }`; fields left out keep the current version's, and records left out are the current ones with the accepted proposals applied), `POST /api/federation/canons/:canon/approve/:version`, `POST /api/federation/canons/:canon/proposals` (`{ add?, remove?, note? }`). The two peer routes above take a peer at `verified` or `trusted` with a request proof.

## Plugin Listings and Reviews

Plugin listings and reviews travel between servers as signed statements, so plugins can be found without a central catalog ([ADR 0023](decisions/0023-signed-plugin-statements.md); using them: [PLUGINS.md](PLUGINS.md#discovering-plugins)).

- **What is shared.** A statement is a small JSON document signed by a wallet: a `listing` (a release archive's URL and SHA-256, the plugin's name, version, description and declared capabilities), a `review` (a rating from 1 to 5, the version used and text) or a `retract` (withdraws one of the author's own statements). It is never changed: a newer review replaces the author's earlier one, and a retraction is a new statement. Statements use the published records' canonical bytes, CID scheme and Ed25519 checks, with their own signing prefix (`void-plugin-statement:v1:`), so neither kind of signature is valid as the other.
- **The peer route.** `GET /api/federation/plugin-statements` answers a `verified` or `trusted` peer with a request proof (the gate of the records head route): the canonical bytes of the statements signed by this server's own wallets, newest first, at most 500 and 2 MiB. It never serves what this server only received, so a statement spreads one hop at a time, and further only when someone signs their own listing of it (**Vouch**).
- **Wallet bindings.** `GET /api/federation/wallet-binding` (same gate) answers this server's wallet binding: the wallets that signed its own statements (the 8 most recent) and its server key, each signing for the other ([ADR 0023](decisions/0023-signed-plugin-statements.md), decision 8). `{ binding: null }` when no wallet has signed a statement here. The binding is signed again only when those wallets change, and kept in `data/federation/wallet-binding.json`.
- **Pulling.** A scheduled job, `plugin-directory-pull`, runs every 6 hours while federation runs, and **Ask peers** on the Discover tab runs it at once. It asks every `verified` and `trusted` peer with a direct address (never a blocked, `unknown` or `seen` peer, or one known only through the relay), with a 30-second timeout and at most about 2 MiB read per peer. Every statement is checked (size, exact fields, canonical bytes, signature) before it is stored with the origin `peer:<server id>`; one by an author you blocked on the Records tab is skipped. A statement two peers serve is stored once, with both origins. Each pull first drops what blocked and removed peers sent. Before the statements, it reads the peer's wallet binding and checks it against the server key on record for that peer; the wallets that signed it are bound to that peer. What peers send is held within quotas: statements by the peer's bound wallets (at most 8) and by at most 2 other authors per peer, across pulls (wallets no longer bound count among the others, and the others past 2 are dropped, oldest first; when the binding route does not answer, the last binding's wallets stand), 500 per peer (past it, that peer's oldest makes room), 200 per author and 5,000 in all. In a full store, the peer holding the most gives up its oldest statement to a peer holding fewer, and is itself refused, so one peer cannot crowd out the others. Yours always fit. **Ask peers** reports how many statements arrived and how many were over peers' quotas; the last result per peer is kept in `data/federation/plugin-directory.json` and returned by `GET /api/plugins/directory`.
- **Pinned on IPFS.** Your own statements are pinned on your IPFS node under their own CID, and on Pinata by that CID when you ask (per statement, or automatically once you turn that on), with the remote pin jobs records use ([ADR 0033](decisions/0033-own-plugin-statements-pinned-on-ipfs.md), [PLUGINS.md](PLUGINS.md#pinning-your-statements)). Anyone can fetch one by CID and verify it as a peer would. Statements pulled from peers are stored, never pinned.
- **Trust is shown, not assumed.** Each statement is shown with its signer and the peers that served it, with their trust level now, and "its own wallet" when the signer is bound to that peer. If you later block a peer, what only it served disappears from the Discover tab at once and is dropped from the store at the next pull. Pulling never installs anything.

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

## Environment Variables

Every setting that changes how federation behaves. Booleans are on only for the exact value `true` (or off only for `false`, where the default is on).

| Variable | Default | Effect |
|----------|---------|--------|
| `FEDERATION_MODE` | `relay` | `dht` runs the DHT instead of the relay connection ([DHT Mode](#dht-mode-legacy)); any other value is relay mode |
| `RELAY_URL` | `https://void-mud.onrender.com` | The relay hub. Its origin is also the built-in bootstrap node, added at `trusted` |
| `FEDERATION_AUTOSTART` | `true` | `false` keeps federation from starting at boot (the unit tests and the boot smoke test set it); it then starts on the first federation request |
| `FEDERATION_AUTH_MODE` | `off` | Any other value requires a token, a local caller or the owner on every route but `/manifest`, `/identity` and `/ping`, which shuts out other void-servers ([Auth modes and tokens](#auth-modes-and-tokens)) |
| `FEDERATION_AUTH_TOKEN` | `FEDERATION_ADMIN_TOKEN` | The peer token, with an auth mode set |
| `FEDERATION_ADMIN_TOKEN` | (unset) | The admin token, with an auth mode set; ignored while the mode is `off` |
| `FEDERATION_AUTH_ALLOW_LOCAL` | `true` | `false` stops treating a caller on this machine as admin ([Access Control](#access-control)) |
| `FEDERATION_TRUST_GATING` | `true` | `false` lets any caller export and import memories and audio without a trust level or request proof; a blocked peer is still refused |
| `FEDERATION_ALLOW_UNSIGNED_PEERS` | `false` | `true`, with auth mode `off`, admits a trust-gated request that carries no signature at all (peers older than 0.17.0): the `requesterId` is then unproven. A signature that is sent is still checked, so it does not admit the older signature of 0.17.0 to 0.17.5 |
| `FEDERATION_ALLOW_LEGACY_PEERS` | `false` | `true` accepts the unbound `{serverId, timestamp}` signature and exports without item hashes of releases up to 0.17.5, and sends that signature along with this server's requests ([Mixed versions](#mixed-versions)). It does not admit a request without any signature |
| `FEDERATION_REQUIRE_SIGNATURES` | `true` | `false` imports memories and tracks without a valid wallet signature |
| `FEDERATION_REQUIRE_VERIFIED_PEERS` | `false` | `true` imports only exports whose manifest names a `verified` or `trusted` peer (any import path, the owner's included) |
| `FEDERATION_ALLOW_PRIVATE_ENDPOINTS` | `false` | `true` lets peer endpoints be loopback, private or local addresses ([SSRF Protection](#ssrf-protection)) |
| `FEDERATION_ENDPOINT_ALLOWLIST` | (empty) | Comma-separated private hosts or exact origins that peers may point at |
| `DHT_REQUIRE_SIGNED_ANNOUNCEMENTS` | `true` | `false` accepts unsigned DHT announcements, which can add a node but never change one |
| `FEDERATION_RATE_LIMIT_WINDOW_MS` | `60000` | Rate limit window (1000 to 3600000) |
| `FEDERATION_RATE_LIMIT_MAX` | `60` | Requests per window and client address on every federation route (1 to 1000) |
| `FEDERATION_RATE_LIMIT_MEMORY_MAX` | `10` | `POST /memories/import` calls per window and client address (1 to 100) |
| `FEDERATION_MAX_BODY_SIZE` | `5242880` | JSON body cap for messages and audio imports, and for answers read from peers |
| `FEDERATION_MAX_MEMORY_IMPORT_SIZE` | `10485760` | JSON body cap for memory imports, and for memory exports read from peers |
| `PUBLIC_URL` | `http://localhost:<PORT>` | The endpoint this server announces in DHT mode. Other servers refuse a loopback address, so set it there |
| `PORT` | `4420` under PM2 (`npm start`), `4401` in the Docker image and without PM2 (`npm run start:lite`) | The server port |
| `BOOTSTRAP_MODE` | `false` | `true` runs a lightweight bootstrap node ([Bootstrap Nodes](#bootstrap-nodes-dht-mode)); `VOID_LITE_MODE=true` implies it |
| `TRUST_PROXY` | (unset) | Express's trusted proxy setting: decides the client address used for local callers and rate limits |

## Troubleshooting

### `401 Federation auth token required`

The server you called has `FEDERATION_AUTH_MODE` set. void-servers send no federation token, so that server accepts no other void-server on anything but its manifest, identity and ping ([Auth modes and tokens](#auth-modes-and-tokens)). Its owner can switch the mode off, or call it with the token themselves.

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
4. `This export does not list item hashes` or `Peer identity proof required`: the other server runs 0.17.5 or older. Update it, or see [Mixed versions](#mixed-versions)
5. `This export was made by X, not by Y`: the export must come from the server that made it ([What an import checks](#what-an-import-checks))
6. `Peer identity proof is more than 5 minutes old or ahead`: the two servers' clocks disagree

### IPFS pinning fails

1. Verify IPFS daemon is running: check Federation → IPFS stats
2. Check IPFS gateway connectivity
3. For Pinata: ensure JWT is configured in `data/ipfs.json`

## API Reference

Every federation route, with who may call it, is in the [access table](#access-control) above, made from the router. Settings › API in the app lists the same routes with their summaries and curl examples ([API.md](API.md)).
