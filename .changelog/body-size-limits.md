---
section: Fixes
---
- **Request body limits** - Federation memory imports now accept JSON up to 10 MB and messages and audio imports up to 5 MB (`FEDERATION_MAX_MEMORY_IMPORT_SIZE`, `FEDERATION_MAX_BODY_SIZE`); they were cut off at 100 kB. Uploaded backup restores accept exports up to 64 MB, parsed only after the owner check. The limits live in `server/middleware/body-parser.js`; plugin `bodyLimit` works as before
- **IPFS uploads and directory pins** - A `.json` file uploaded to `POST /api/ipfs/pin/file` is pinned as its raw bytes instead of failing, and its temp file is removed even when pinning fails. `POST /api/ipfs/pin/directory` now only pins an existing directory inside the data directory (`VOID_DATA_DIR`), refusing sibling directories and symlinks that lead out of it
