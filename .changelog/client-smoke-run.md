---
section: CI and tooling
---
- **Built-client smoke run** - `npm run smoke:client` boots a throwaway production server (temp data dir, Neo4j/IPFS/Ollama unreachable, federation off) and opens every client route, core and plugin pages discovered from `App.jsx` and the nav manifest, in headless Chrome at desktop and mobile sizes. It fails on console or page errors (outside a small documented allowlist for the dead services) and blank renders, warns on horizontal overflow and on first-load bytes growing more than 10% since the previous JSON report in `tests/e2e/reports/client-smoke/`, and fails on those too with `--strict`. Local only, not in CI; see docs/TESTING.md
