---
section: Fixes
---
- **No "Owner key required" dialog on the first visit** - In a browser that had never opened the app (every new install), the first API calls went out before the automatic unlock on the server machine had answered, so the Dashboard opened behind an "Owner key required" dialog and the plugin list failed to load until a reload. Requests from a browser without a stored credential now wait for that one unlock request; other devices are still refused and shown the sign-in dialog
