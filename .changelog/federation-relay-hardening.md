---
section: Security
---
- **A known peer's key is not replaced by a report** - A relay join, a bootstrap node's peer list, a DHT announcement or an endpoint that reports a known server ID with a different public key is ignored (adding by endpoint answers `409`) and raises a notification; the peer keeps its key, address and trust. The owner can enter a new key with `POST /api/federation/peers/neo4j`, and a configured bootstrap node still at its endpoint may bring one; trust then starts again and a block stays
- **Relayed data messages pass the trust gate** - `audio_query` and `audio_share` arriving through the relay now need what the HTTP export routes need: a known peer at `verified` or `trusted` whose signed identity (`requesterSignature`, `requesterTimestamp`) is in the payload. Before, any peer on the relay was answered
- **Malformed relayed messages are refused** - A chunked payload that is not JSON or is over `FEDERATION_MAX_BODY_SIZE`, a message without a payload and a handler that throws are answered with an error instead of throwing out of the socket listener
