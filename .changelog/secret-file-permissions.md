---
section: Security
---
- **Credential files are owner-only** - The federation signing key (`data/federation/identity.json`), the relay session token (`data/federation-session.json`), `data/ai-providers.json` (and its pre-v2 backup), `data/neo4j.json`, `data/ipfs.json` and `data/wallets/settings.json` were written readable by every local user (0644); they are now written 0600, and each browser profile directory is created 0700. On start the server makes every credential file listed in `server/lib/secret-files.js` that group or others can read owner-only again and logs each one it changed (nothing on Windows), and `npm run doctor` has a **Secret files** check in place of **Wallet file** that flags any that are still open.
