---
section: Fixes
---
- **IPFS config on first start** - Concurrent first-time loads of the IPFS config share one initialization, and the template is written atomically, so a fresh install no longer crashes at boot with "Unexpected end of JSON input" when two callers read `data/ipfs.json` while it is being created
