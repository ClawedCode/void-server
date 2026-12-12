---
section: Fixes
---
- **One path for outbound peer requests** - Every request to a peer, a bootstrap node or the relay hub's REST API now goes through one helper (`server/services/federation/peer-http.js`): same requests as before, but an answer that is not JSON or is larger than the federation body limits (`FEDERATION_MAX_BODY_SIZE`, `FEDERATION_MAX_MEMORY_IMPORT_SIZE` for memory exports) is reported as a failed request instead of an unhandled error
- **Relay-only peers fail clearly** - Syncing memories or audio with, verifying or messaging a peer known only through the relay (`relay://...`) now answers at once with "This peer is reachable only through the relay; direct sync needs a reachable address" instead of a generic fetch error. Requests are not carried through the hub (docs/FEDERATION.md, Relay-only peers, says why); the unused relay senders and chunked-transfer sender were removed
- **A peer keeps its direct address** - Seeing a peer on the relay no longer replaces the URL it was added with by `relay://...`, which made a reachable peer impossible to sync with
