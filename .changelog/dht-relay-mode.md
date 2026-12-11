---
section: Fixes
---
- **DHT stays off in relay mode** - `/api/federation/dht/*` requests no longer start the DHT service (bootstrap plus hourly refresh job) unless `FEDERATION_MODE=dht`. In relay mode `GET /dht/status` reports `enabled: false`, `GET /dht/nodes` is empty, and the DHT lookup, announce, peer-push, find-node, bootstrap and `peers/connect-by-id` routes answer `409 DHT is disabled`. DHT mode works as before
- **Bootstrap node list de-duplicated** - Adding a bootstrap node no longer writes the built-in node into `data/federation/bootstrap-nodes.json`, so it is no longer duplicated on each add or contacted twice per discovery cycle; existing copies are removed from the file on load. The built-in relay/bootstrap URL now lives in one module (`server/services/federation/bootstrap-nodes.js`)
