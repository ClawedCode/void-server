# @clawedcode/federation-bootstrap

Take part in the void federation's DHT from any Node.js server. One package holds the federation's
identity, signatures, endpoint checks, Kademlia routing, signed announcements and the HTTP routes
other servers call. void-server runs on this same code ([`packages/federation-bootstrap`](https://github.com/ClawedCode/void-server/tree/main/packages/federation-bootstrap) in its repository),
so a node built with it speaks exactly what void-servers speak.

- **Sovereign identity.** An Ed25519 key pair made on first start and kept in your data directory
  (owner-only). Your server ID and DHT node ID are derived from the public key; nobody hands them out.
- **Verifiable.** Every announcement is signed; a node's ID is the hash of the key that signs for it.
  Any server can challenge yours to prove it holds its key, and yours can challenge theirs.
- **Small.** Three dependencies (`tweetnacl`, `bs58`, and `undici` for connections whose addresses are checked), no framework: the routes are one
  `(req, res, next)` handler that works with Express, Connect or plain `http`. The optional relay
  client (for a server without a public address) adds socket.io-client only for those who use it.

## Install

```bash
npm install @clawedcode/federation-bootstrap
```

Until the first release is on npm, install it from a void-server checkout:
`npm install /path/to/void-server/packages/federation-bootstrap`. Node.js 22 or newer.

## Quick start

```js
const express = require('express')
const { createFederationBootstrap } = require('@clawedcode/federation-bootstrap')

const federation = createFederationBootstrap({
  dataDir: './data/federation',          // identity.json, dht-state.json, bootstrap-nodes.json
  publicUrl: 'https://node.example.com', // where other servers reach this one
  capabilities: ['dht-bootstrap']
})

const app = express()
app.use('/api/federation', federation.routes) // the path is part of the protocol: keep it
app.listen(4420)

federation.start() // bootstrap in 5 s, then refresh the routing table every hour
federation.on('peer', peer => console.log(`🌐 ${peer.serverId} at ${peer.endpoint} (${peer.source})`))
```

Without Express:

```js
const http = require('http')
http.createServer(federation.listener).listen(4420) // serves /api/federation/*, 404 elsewhere
```

Routes under another framework: if it already parsed the JSON body into `req.body`, the routes use it;
otherwise they read the body themselves (at most 64 KiB).

## Options

| Option | Default | What |
|--------|---------|------|
| `dataDir` | (required) | Directory for `identity.json` (the signing key, mode 0600), `dht-state.json` (routing table) and `bootstrap-nodes.json` (nodes added with `addBootstrapNode`). void-server keeps these in `data/federation/`, so pointing at a void-server's directory reuses its identity |
| `publicUrl` | `null` | The origin other servers reach this one at. Without it the node answers requests and looks others up but never announces itself (an announcement must name an address others can reach) |
| `capabilities` | `['dht-bootstrap']` | Advertised in the manifest, pings and announcements |
| `version` | this package's version | Advertised in the manifest |
| `relayUrl` | `https://void-mud.onrender.com` | The relay hub, which is also the built-in bootstrap node. `null` for none |
| `bootstrapNodes` | `[]` | More bootstrap nodes, `[{ endpoint, name }]`, in code |
| `allowPrivateEndpoints` | `false` | Accept and contact loopback, private, link-local and `.local` addresses. Leave it off on a public server |
| `endpointAllowlist` | `[]` | Private hosts (`192.168.1.20`, any port) or exact origins (`http://192.168.1.20:4420`) accepted anyway |
| `requireSignedAnnouncements` | `true` | Refuse unsigned announcements and pushes |
| `rateLimit` | `{ windowMs: 60000, max: 120, maxEntries: 10000 }` | Requests per client address on the routes, tracking at most `maxEntries` addresses (a new one replaces the oldest); `false` for none (when a proxy in front limits already) |
| `logger` | silent | `{ log, error }`, such as `console` |

## What you get back

`createFederationBootstrap()` returns an `EventEmitter` with:

| Member | What |
|--------|------|
| `identity` | `{ serverId, publicKey, nodeId, createdAt }`: public parts only, never the secret key |
| `routes` | The `(req, res, next)` handler; mount it at `/api/federation` |
| `listener` | A request listener for `http.createServer` |
| `manifest()` | The public manifest |
| `sign(message)`, `verify(message, signature, publicKey)` | Ed25519 over `JSON.stringify(message)`, base58 |
| `start()`, `stop()` | The initial bootstrap and the hourly refresh (timers that never keep the process alive) |
| `bootstrap()` | Contact the bootstrap nodes now: `{ success, contacted, added }` |
| `lookup(nodeId)` | Find a node by its 64-character ID (or a prefix of one you know): `{ found, node }` |
| `getBootstrapNodes()`, `addBootstrapNode(endpoint, name)` | The bootstrap list; added nodes are kept in `bootstrap-nodes.json` |
| `dht` | The `Dht` itself: `getNodes()`, `getStatus()`, `routingTable` |
| event `peer` | A node became known: `{ serverId, publicKey, capabilities, endpoint, source: 'bootstrap' \| 'announce', signed }` |
| event `bootstrap` | Progress: `{ status: 'started' \| 'connecting' \| 'connected' \| 'failed' \| 'complete' \| 'skipped', message, ... }` |

The building blocks are exported too, for a server that keeps its own peer store (void-server does):
`Dht` (subclass it and override its hook methods: `request`, `checkEndpoint`, `readState`,
`writeState`, `onAnnouncedPeer`, ...), `protocol` (the answer to each route as `{ status, body }`, for
your own router), `generateIdentity`, `loadOrCreateIdentity`, `signMessage`, `verifySignature`,
`generateNodeId`, `validateEndpoint`, `verifyAnnouncement`, `answerChallenge`,
`verificationAnswerError`, `requestChecked`, the relay protocol (`RELAY_EVENTS`, `relayAuthMessage`,
`relaySocketUrl`) and the rest listed in `src/index.js`.

## The protocol

Every path is under `/api/federation`. Bodies are JSON.

| Route | What it answers |
|-------|-----------------|
| `GET /manifest` | `{ success, manifest: { serverId, publicKey, version, capabilities, plugins, uptime, timestamp, customName? } }` |
| `GET /identity` | `{ success, serverId, publicKey, customName, createdAt }` |
| `POST /ping` | `{ success, serverId, publicKey, capabilities, timestamp, uptime }`. Records nothing about the caller |
| `POST /verify/respond` `{ challenge, serverId }` | `{ success, protocol: 2, response, serverId, publicKey }`: `response` signs `{ purpose: 'void-federation-peer-verification', challenge, verifier, responder }` |
| `GET /peers` | `{ success, count, peers: [{ serverId, publicKey, endpoint, lastSeen }] }`: the nodes this one knows |
| `GET /dht/status`, `GET /dht/nodes`, `GET /dht/bootstrap-nodes` | The routing table and the bootstrap list |
| `POST /dht/announce` | A node's signed announcement of itself (below); a valid one enters the routing table and is pushed on to the other known nodes |
| `POST /dht/peer-push` | The same announcement, passed on by another node |
| `POST /dht/find-node` `{ targetId, fromNodeId?, fromEndpoint?, fromPublicKey?, fromServerId? }` | `{ success, nodes }`: the 20 known nodes closest to `targetId` by XOR distance |

- **Keys and IDs.** Ed25519 keys in base58. `serverId` is `void-` and the first 8 hex digits of
  SHA-256 of the public key text; `nodeId` is the full SHA-256 hex.
- **Signatures.** Ed25519 over the UTF-8 bytes of `JSON.stringify(message)`, base58. Key order is part
  of the message.
- **Announcements.** `{ nodeId, endpoint, publicKey, serverId, capabilities, timestamp, signature }`,
  the signature over the other six fields in that order. Refused when the node ID is not the hash of
  the key, the endpoint is not one this node may contact, or the timestamp is more than 5 minutes old
  or more than a minute ahead.
- **What may change the routing table.** A node's own signed announcement adds it or moves it to a
  new endpoint. An unsigned description (a find-node answer, a requester naming itself) can add a node
  that is not known yet and never changes one that is. One answer is read for at most 20 nodes, and a
  lookup stops after 8 rounds. A node that fails three refresh rounds is dropped.
- **Endpoint checks (SSRF).** Only http(s) origins without credentials; loopback, private,
  link-local, unique-local, carrier-grade NAT, multicast, single-label and local-suffix hosts are
  refused unless you allow them. Checked when an endpoint is taken in and again before every request;
  redirects are not followed and answers are read up to a size cap.
- **Names are checked by what they resolve to.** The endpoint check reads the host as written, so
  `169.254.169.254.nip.io` passes it. Each request then connects through `publicOnlyLookup`: it
  resolves every address of the name, refuses the request when any is not public, and gives the
  socket only the addresses it checked, so a second DNS answer (DNS rebinding) never reaches the
  connection. A host you allowed (`allowPrivateEndpoints`, `endpointAllowlist`) is not held to this.
  `requestChecked` does this for any target `validateEndpoint` let through (its `allowPrivate` field
  says which rule applies); a target without that field is held to public addresses.

## Relay

void-servers behind NAT meet through the relay hub, a socket.io server: presence (who is online),
`relay:peer-joined` and `relay:peer-left`, and messages one server relays to another. The main entry
exports the hub's protocol (`RELAY_EVENTS`, `relaySocketUrl`, `relayAuthMessage`,
`relayOnlyEndpoint`). A client is a separate entry point, so a server that does not use the relay
never loads socket.io:

```bash
npm install socket.io-client@^4.8   # an optional peer dependency, needed only for the relay client
```

```js
const { createFederationBootstrap } = require('@clawedcode/federation-bootstrap')
const { createRelayClient } = require('@clawedcode/federation-bootstrap/relay-client')

const federation = createFederationBootstrap({ dataDir: './data/federation' }) // no publicUrl needed
const relay = createRelayClient({
  identity: federation.identity,
  manifest: () => federation.manifest(),
  // A Solana wallet's Ed25519 signature (base58) over the UTF-8 sign-in text
  signAuth: (message) => ({ publicKey: wallet.publicKey, signature: wallet.sign(message) }),
  session: { load: () => saved, save: (session) => { saved = session }, clear: () => { saved = null } },
  onPeer: ({ serverId, manifest, endpoint }) => console.log('online:', serverId, endpoint)
})
relay.on('auth-failed', ({ error }) => console.error('relay sign-in failed:', error))
relay.connect()
```

**Signing in is the hub's rule, not zero-config:** the wallet must hold the hub's $CLAWED balance,
or the hub answers `auth-failed`. The client sends exactly what void-server sends: `relay:auth` with
`{ publicKey, signature, message }` (`message` is `relayAuthMessage(serverId)`), then
`relay:register` with the manifest. A session the hub issued is passed to `session.save` and tried
first on the next connect (while it has more than an hour left); when the hub refuses it the client
signs in again.

| Option | Default | What |
|--------|---------|------|
| `relayUrl` | `https://void-mud.onrender.com` | The hub |
| `allowPrivateRelay` | `false` | Let the hub be on a private address (one on this machine). Without it, the URL must pass the endpoint check and its name must resolve to public addresses only, checked on each connection |
| `identity` | none | `{ serverId }` of this server |
| `manifest` | none | What to register with: an object or a function |
| `signAuth` | none | `(message) => ({ publicKey, signature })`, may be async. Without it there is no sign-in |
| `session` | none | `{ load, save, clear }` for the hub's session token (`{ sessionToken, expiresAt }`) |
| `onPeer` | none | Called with `{ serverId, manifest, endpoint, listed }` for each peer online |
| `reconnect` | `{ delayMs: 5000, maxDelayMs: 30000, attempts: 10 }` | Backoff (doubling with jitter up to `maxDelayMs`), held within 1 s to 5 min and at most 100 attempts |
| `ackTimeoutMs` | `30000` | How long to wait for the hub to answer sign-in and registration; `0` for no limit |
| `maxPayloadBytes` | 5 MiB | Largest chunked message payload to parse |
| `logger` | silent | `{ log, error }` |

Events: `connected`, `disconnected` (reason), `connect-error` (error), `reconnect-failed`,
`auth-failed` (`{ success: false, error, ... }`), `registered` (`{ serverId, peers }`),
`peer-joined` (as `onPeer`), `peer-left` (`{ serverId }`), `memories-updated` and `audio-updated`
(the hub's notices). Members: `connect()`, `disconnect()`, `onMessage(type, handler)`,
`getConnectedPeers()`, `isPeerConnected(serverId)`, `isConnected`, `isAuthenticated`.

Relayed messages: `federation:ping` and `federation:get-manifest` are answered out of the box;
`onMessage(type, (from, payload) => answer)` answers others (the answer, or what it resolves to, is
the acknowledgement), and anything else is acknowledged as `{ received: true, unhandled: true }`.
`from` is the sender as the hub names it: the hub's word, not a signature. Do not hand data to a
sender on that word alone; void-server's subclass (`server/services/federation/relay-client-service.js`)
overrides `refuseSender` and `refuseMessage` to refuse blocked peers and to require the sender's
signed proof before anything that moves data. `RelayClient` is the class, with every step a hook a
subclass may override, like `Dht`.

## Security notes

- `identity.json` holds the secret key. It is written with mode 0600; back it up like a private key,
  and never serve `dataDir`.
- The routes are meant to be public: they disclose only the public key, capabilities and the
  addresses of nodes this one knows (which those nodes announced). Put them behind your own auth only
  if you do not want to take part.
- Behind a reverse proxy, the rate limit counts by `req.ip` when Express sets it (configure Express's
  `trust proxy`), else by socket address, where every caller shares the proxy's count: then set
  `rateLimit: false` and limit at the proxy.

## Versioning

Semantic versioning. The wire format (routes, field names, key order, signatures) changes only in a
major version, and void-server's tests pin it with vectors made by void-server's own earlier code.

## Publishing (maintainers)

Publishing is a manual step for the package's owner; CI never publishes. From a clean `main`:

```bash
cd packages/federation-bootstrap
npm test                        # also covered by npm run test:unit at the repository root
npm pack --dry-run              # lists exactly what will be published: src/, README.md, LICENSE, package.json
npm login                       # an account that may publish to the @clawedcode scope
npm publish --access public     # first publish of a scoped package must be public
git tag federation-bootstrap-v0.1.0 && git push origin federation-bootstrap-v0.1.0
```

For a new version: bump `version` here and the `@clawedcode/federation-bootstrap` dependency in the
root `package.json` to the same value, run `npm install` at the root (the lockfile records the link),
and commit both before publishing. void-server always runs the copy in its repository, never the one
on npm; `tests/unit/guards/workspace-packages.test.js` fails when the two versions differ.

## License

MIT
