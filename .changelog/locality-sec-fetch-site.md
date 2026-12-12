---
section: Security
---
- **Locality checks read `Sec-Fetch-Site`** - A browser request counts as coming from this machine only when its `Sec-Fetch-Site` is `same-origin` (the app itself, also behind the Vite dev proxy) or `none` (an address typed into the browser). A page on another site or on another port of this machine, or a sandboxed frame such as the audio preview, could otherwise send a `GET` without `Origin` that passed the owner key auto-unlock, the federation local role, `requireLoopback`/`requireLocalOrAdmin`, MCP over HTTP or the sign-in terminal checks. Clients that send no such header (curl, the CLI, MCP clients) are judged as before.
