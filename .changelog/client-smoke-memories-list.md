---
section: CI and tooling
---
- **Client smoke run ignores the Memories list's 503** - `npm run smoke:client` turns off Neo4j on purpose, so the memory API answers 503. The `memory-graph-down` allowlist rule ignored that answer only on `/api/memories/...` paths. It now also covers `/api/memories?...`, which the Memories list requests since its reads stopped falling back to a file.
