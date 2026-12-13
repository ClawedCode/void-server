---
section: Added
---
- **Publish a memory as a permanent record** - An owner can publish a shared memory from the Memories page as an immutable record, signed with the wallet and stored on IPFS. The memory shows a Published badge with the record's CID, and a memory pinned the old way shows a Legacy pin badge with Publish as record. Published records are refused by every unpin route, under any spelling of their CID, and the app never deletes or changes them; an unpin now takes only a single CID. New owner routes: `GET /api/federation/records/status`, `GET /api/federation/records/own` and `POST /api/federation/records/publish/:memoryId`. Records are kept in `data/federation/records/`. A snapshot restore keeps published records: it brings back the ones the disk lacks and merges their log.
