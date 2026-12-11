---
section: Fixes
---
- **A failing API route no longer stops the server** - an error inside an async route handler (such as a request to a service that is down) was never passed to Express's error handler, so Node treated it as an unhandled rejection and exited. Those errors now get the usual `{ success: false, error }` JSON response. Opening the IPFS page or dashboard with the IPFS daemon stopped was one way to hit this; the IPFS status now just reports the daemon as offline
