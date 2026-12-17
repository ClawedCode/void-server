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
| `sealedRateLimit` | `{ windowMs: 60000, max: 60 }` | `relay:sealed` deliveries taken per sender (see Sealed messages) |
| `maxPayloadBytes` | 5 MiB | Largest chunked message payload to parse |
| `logger` | silent | `{ log, error }` |

Events: `connected`, `disconnected` (reason), `connect-error` (error), `reconnect-failed`,
`auth-failed` (`{ success: false, error, ... }`), `registered` (`{ serverId, peers }`),
`peer-joined` (as `onPeer`), `peer-left` (`{ serverId }`), `memories-updated` and `audio-updated`
(the hub's notices). Members: `connect()`, `disconnect()`, `onMessage(type, handler)`,
`onSealed(handler)`, `sendSealed(to, envelope, { timeoutMs })`, `canSendSealed()`,
`getConnectedPeers()`, `isPeerConnected(serverId)`, `isConnected`, `isAuthenticated`.

Relayed messages: `federation:ping` and `federation:get-manifest` are answered out of the box;
`onMessage(type, (from, payload) => answer)` answers others (the answer, or what it resolves to, is
the acknowledgement), and anything else is acknowledged as `{ received: true, unhandled: true }`.
`from` is the sender as the hub names it: the hub's word, not a signature. Do not hand data to a
sender on that word alone; void-server's subclass (`server/services/federation/relay-client-service.js`)
overrides `refuseSender` and `refuseMessage` to refuse blocked peers and to require the sender's
signed proof before anything that moves data. `RelayClient` is the class, with every step a hook a
subclass may override, like `Dht`.

### Sealed messages

`relay:sealed` carries an envelope one server sealed for one peer: encrypted to the peer's key and
signed with the sender's, so the hub routes it without being able to read or change it. The relay
treats the envelope as opaque; void-server's is `{ fromServerId, encrypted: { nonce, ciphertext,
encoding: 'base64' }, signature }`, carrying plugin messages to peers without an address. The
vectors are in `tests/relay-client.test.js`; the stub in `tests/helpers/relay-hub.js` implements the
hub's side as specified here when started with `features: ['sealed']`.

| Frame | Direction | Shape |
|-------|-----------|-------|
| registration | server to hub (`relay:register`) | the manifest, plus `relayFeatures: ['sealed']` from a server that answers `relay:sealed` |
| registered | hub to server (its answer) | `{ success: true, peers, features: ['sealed'] }` from a hub that carries it |
| request | server to hub, with an acknowledgement | `sealedRequest(to, envelope, messageId)`: `{ to, envelope, messageId }` |
| delivery | hub to the server registered as `to`, with an acknowledgement | `{ from, envelope, messageId }` (`from`: the sender as the hub knows it) |
| answer | hub to the sender, as the request's acknowledgement | `{ success: true, answer }` (the peer's acknowledgement, unchanged) or `{ success: false, code, error }` |

**Implementing it in a hub.** List `sealed` in `features` when answering `relay:register`; remember
whether each connection listed `sealed` in its `relayFeatures`. For each request, in this order:

| Refusal code (`SEALED_REFUSALS`) | When | Delivered? |
|------|------|------|
| `not-registered` | The sender has not registered on this connection | No |
| `rate-limited` | The sender is over the hub's own limit of sealed messages (the hub sets it) | No |
| `too-large` | `envelope` is over `MAX_SEALED_BYTES` (64 KiB) as JSON | No |
| `target-offline` | No connected server is registered as `to` | No |
| `target-unsupported` | `to` did not list `sealed` in its `relayFeatures` (an older server, which has no listener and would never answer) | No |
| `target-timeout` | Delivered, and `to` did not acknowledge within `SEALED_DELIVERY_TIMEOUT_MS` (12 s) | Perhaps |

Otherwise deliver `{ from, envelope, messageId }` to `to` with the envelope unchanged, and answer the
sender with the peer's acknowledgement unchanged. The delivery timeout sits above the 10 s a
void-server plugin handler may take and below the sender's default wait (`SEALED_SEND_TIMEOUT_MS`,
15 s), so a slow peer is reported by the hub, not by the sender's timer. Neither side relies on the
hub keeping to this: the envelope and void-server's answer to it are both sealed and signed, so a
hub that changes either produces a refusal or an unconfirmed answer, never a false confirmation.

**The client.** It never emits `relay:sealed` to a hub that did not list `sealed`, since an older hub
would leave it unanswered: `sendSealed` fails at once instead. `sendSealed(to, envelope, { timeoutMs
= SEALED_SEND_TIMEOUT_MS })` never rejects, and when it gives up it drops socket.io's own wait for the
acknowledgement too. It resolves `{ ok: true, answer }` or `{ ok: false, code, error }`:

| Code | When | Reached the peer? |
|------|------|------|
| `relay-down` | Not connected and signed in, or the hub says this server is not registered | No |
| `relay-unsupported` | The hub did not list `sealed`: nothing was sent | No |
| `relay-rate-limited` | `rate-limited`: send again later | No |
| `too-large` | The envelope is over `MAX_SEALED_BYTES` as JSON | No |
| `invalid` | No peer or no envelope | No |
| `peer-offline` | `target-offline` | No |
| `peer-unsupported` | `target-unsupported` | No |
| `relay-unconfirmed` | No answer within `timeoutMs`, the connection ended while waiting, `target-timeout`, or a refusal code this client does not know | Perhaps |

`onSealed((from, envelope) => answer)` answers deliveries; while it is set, registration lists
`relayFeatures: ['sealed']`. Before the handler sees a delivery the client checks its shape, asks
`refuseSender`, and holds each sender to `sealedRateLimit` (default 60 a minute; past it the answer
is `{ success: false, code: 'rate-limited' }`). `from` is the hub's word: check that the envelope was
sealed by that peer.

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

Releases are published from CI with [npm provenance](https://docs.npmjs.com/generating-provenance-statements),
never from a laptop, so anyone can check that a tarball was built from this repository at a tagged
commit: the package page on npm links the commit and the workflow run, and `npm audit signatures`
verifies the attestation in a project that installs it.

`.github/workflows/publish-federation-bootstrap.yml` runs on a `federation-bootstrap-v<version>` tag push:
the package's tests, the workspace package guard, a check that the tag names the version in
`package.json`, a check that `npm pack --dry-run` holds only `src/`, `README.md`, `LICENSE` and
`package.json` (`scripts/check-package-release.js`) and a check that the tagged commit is on `main`,
then `npm publish --provenance --access public`.
It publishes with the `NPM_TOKEN` repository secret (an npm token from an account that may publish to
the `@clawedcode` scope) and fails with a clear message when that secret is missing. A manual run
(Actions > Publish federation-bootstrap > Run workflow) does every step except the publish.

To release a version:

1. Bump `version` here and the `@clawedcode/federation-bootstrap` dependency in the root
   `package.json` to the same value, run `npm install` at the root (the lockfile records the link), and
   merge that to `main` through a PR. `tests/unit/guards/workspace-packages.test.js` fails when the
   two versions differ. void-server always runs the copy in its repository, never the one on npm.
2. From the merged `main`, tag and push (a plain tag, not an annotated one; it is not a void-server
   release and the self-updater does not read it):

```bash
git tag federation-bootstrap-v0.1.0 && git push origin federation-bootstrap-v0.1.0
```

To check a release locally before tagging: `npm test` and `npm pack --dry-run` here, or
`node scripts/check-package-release.js packages/federation-bootstrap federation-bootstrap-v0.1.0` at the
root.

## License

MIT
