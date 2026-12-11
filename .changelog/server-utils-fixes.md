---
section: Fixes
---
- **A corrupt federation session file no longer risks stopping the server** - the relay client's connect handler authenticated inside an async socket listener, so a throw there (an unreadable `data/federation-session.json` or `data/federation-settings.json`) became an unhandled rejection. It is now logged and reported as a relay auth failure
