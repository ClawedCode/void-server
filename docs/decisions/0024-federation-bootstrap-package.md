# 0024. The federation protocol is one package, and void-server runs on it

**Status:** Accepted

## Context

Joining the federation took a whole void-server. The DHT, the identity, the signatures and the answers to other servers lived inside `server/services/federation/`, tied to the server's data directory, scheduler, peer store and logs. Anyone wanting another server to take part (a bootstrap node on a small host, the relay hub, a third-party app) would copy that code, and a copy drifts: one changed field name or key order and two servers stop understanding each other, silently, since each still answers ([#301](https://github.com/ClawedCode/void-server/issues/301)).

## Decision

1. **One package, in this repository.** `@clawedcode/federation-bootstrap` lives in `packages/federation-bootstrap/` as an npm workspace (`"workspaces": ["packages/*"]` in the root `package.json`). It holds what every participant needs: the Ed25519 identity and its file, signatures, peer verification (challenge-response), the endpoint check (SSRF protection), the outbound request helper, the bootstrap node list, the Kademlia DHT (routing table, bootstrap, lookups, signed announcements, the answers to `find-node`, `announce` and `peer-push`), the answers to `/manifest`, `/identity`, `/ping` and `/verify/respond`, and the relay hub's protocol constants. `createFederationBootstrap()` puts these together with framework-free routes for a server that has nothing else. MIT, like the rest of the project; three dependencies (`tweetnacl`, `bs58`, and `undici` for the connection that checks every address a peer's name resolves to).
2. **void-server runs on the package, not beside it.** `DHTService` is a subclass of the package's `Dht` that overrides its hooks (requests through `peer-http.js`, the owner's endpoint settings, the scheduler, the peer list, socket events); the DHT, ping, identity and verification routes call the package's protocol handlers; identity, signing, verification, endpoint checks, capped reads, the bootstrap list and the relay client's event names and sign-in message come from it. The server depends on the workspace at exactly its version, so npm links the copy in the repository and never fetches one.
3. **The wire format is frozen by test.** Vectors made with the server's own code before the move (server ID, node ID, a signed announcement, a verification answer, the relay sign-in message) are pinned in the package's tests, and `tests/unit/federation-bootstrap-package-interop.test.js` runs a package-only node and full void-servers on one network: each bootstraps from, looks up and verifies the other, and relay-mode discovery reads a package node.
4. **What stays in the server.** The peer store and trust levels, request proofs for trust-gated routes, memory and audio sync, encrypted messages, records, token gating and the relay client itself (socket.io, a wallet signature and a token balance) are void-server's, not the protocol a bootstrap node needs. The relay client may move into the package later as an option; it is not needed for DHT participation.
5. **Publishing is the owner's decision.** No CI job publishes. The package's README lists the manual steps; until a release is on npm, others install it from a checkout.

## Consequences

- A bootstrap node, the relay hub or a third-party server can join the DHT with a few lines, and stays compatible because it runs the same code void-server runs.
- One more moving part in installs: `npm ci` must see `packages/` (the Docker image copies it before both installs, `tests/unit/guards/workspace-packages.test.js` checks that, the lockfile and the version pin). An install whose `node_modules` predates the workspace needs `npm install`, which the setup scripts and the self-updater already run when the lockfile changes.
- The package's version and the server's dependency on it move together; a wire-format change is a major version of the package.
- Defaults that suit a library differ from the server's in two places: a package node without a public URL never announces itself (void-server always announces `PUBLIC_URL` or its local address), and its routes carry their own rate limit (void-server keeps its express-rate-limit limits).

Sources: [#301](https://github.com/ClawedCode/void-server/issues/301), [FEDERATION.md](../FEDERATION.md#federation-bootstrap-package), [0009](0009-peer-discovery-relay-and-dht.md), [packages/federation-bootstrap/README.md](../../packages/federation-bootstrap/README.md).
