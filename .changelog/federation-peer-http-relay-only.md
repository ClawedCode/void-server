---
section: Fixes
---
- **One path for outbound peer requests** - Every request to a peer, a bootstrap node or the relay hub's REST API now goes through one helper (`server/services/federation/peer-http.js`): same requests as before, but an answer that is not JSON or is larger than the federation body limits (`FEDERATION_MAX_BODY_SIZE`, `FEDERATION_MAX_MEMORY_IMPORT_SIZE` for memory exports) is reported as a failed request instead of an unhandled error
