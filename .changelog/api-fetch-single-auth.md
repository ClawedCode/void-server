---
section: Changed
---
- **One place for request auth** - `apiFetch` is now plain fetch through the fetch interceptor, which alone adds the owner key and asks for an unlock on a 401, so a 401 opens the unlock prompt once instead of twice and a failed sign-in no longer asks for sign-in. The Plugins page, Memories (Neo4j start), the update check in the sidebar, the Logs process list and the app shell's plugin list now go through `apiJson`: a network error no longer leaves a plugin action's button busy, and a failed process list load shows a toast. Lint now rejects importing `apiFetch` in pages and components unless a commented exception gives the reason (streams, uploads, binary downloads)
