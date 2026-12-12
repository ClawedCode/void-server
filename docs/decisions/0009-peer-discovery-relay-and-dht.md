# 0009. Peer discovery: relay by default, DHT kept

**Status:** Accepted. The original choice of DHT-only discovery is superseded by relay mode as the default.

## Context

Peers need to find each other without a central registry. A Kademlia-style DHT was chosen first (decentralized, 256-bit node ids, signed announcements). Most owners run void-server at home behind NAT, where peers cannot reach each other directly.

## Decision

- Default `FEDERATION_MODE=relay`: peers connect out to a WebSocket relay hub, so no port forwarding or public address is needed.
- DHT mode stays available (`FEDERATION_MODE=dht`) for public servers with a static address (`PUBLIC_URL`), with node ids bound to public keys and signed announcements required by default.
- `BOOTSTRAP_MODE` runs a lightweight DHT-only node for the network.

## Consequences

- Home installs federate without network setup; peer traffic still carries signatures and challenge-response verification.
- Two transports to maintain and test; switching federation off in Settings › Features drops the relay connection and suspends DHT jobs.

Sources: `PLAN.md` (former "Decisions Made": discovery), [FEDERATION.md](../FEDERATION.md), [ROADMAP-COMPLETED.md](../ROADMAP-COMPLETED.md).
