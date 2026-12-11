---
section: CI and tooling
---
- **Unit tests cannot reach local services** - `npm run test:unit` now forces `NEO4J_URI`, `OLLAMA_URL` and `IPFS_API_URL` to a port that refuses connections (whatever the shell exports), as well as using a throwaway data dir, so a test that falls through to a real service module can never touch a running database, model server or IPFS node
