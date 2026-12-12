---
section: Changed
---
- **Federation routes split by concern** - `server/routes/federation.js` is now `server/routes/federation/`: an `index.js` that applies the rate limiter and the federation auth gate and mounts one file per concern (identity and peer list, verification and messaging, DHT, peer management, token gate, marketplace, memory IPFS, memory sync, audio sync, relay status). Every route keeps its path, method, middleware order and behaviour; the relay-connected guard and the disciple-tier lookup that were copied between routes are now one helper each
