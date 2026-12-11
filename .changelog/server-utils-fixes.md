---
section: Fixes
---
- **A corrupt federation session file no longer risks stopping the server** - the relay client's connect handler authenticated inside an async socket listener, so a throw there (an unreadable `data/federation-session.json` or `data/federation-settings.json`) became an unhandled rejection. It is now logged and reported as a relay auth failure
- **`SOLANA_RPC_URL` is honoured without a Helius key**. Before, an operator-precedence slip meant a configured RPC URL was ignored unless `HELIUS_API_KEY` was also set. Without the key, the Helius URL was built with `api-key=undefined`.
- **The DHT's advertised local endpoint defaults to the server's port (4401)** when `PORT` is unset, instead of 4420.
