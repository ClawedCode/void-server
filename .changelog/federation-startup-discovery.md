---
section: Fixes
---
- **Federation starts at boot** - The relay connection, peer discovery and peer health checks (the DHT in DHT mode) now start in the background once the server listens, instead of waiting for someone to open the Federation page. Skipped while the Federation feature is off or with `FEDERATION_AUTOSTART=false`; a failure is logged and never stops the boot.
- **DHT bootstrap works between void-servers** - `POST /api/federation/ping` now returns the server's public key (and capabilities), which DHT bootstrap needs to derive the node ID. The DHT is initialised once however many places ask for it, and a lookup stops after a fixed number of rounds.
- **The built-in bootstrap node follows `RELAY_URL`** - It is the configured relay hub's origin instead of always the ClawedCode hub.
- **Peer discovery writes once per cycle** - A discovery cycle saves the peer list (and copies changed peers to Neo4j) once, only when something changed, and leaves known peers' health alone.
