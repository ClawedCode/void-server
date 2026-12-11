---
section: Security
---
- **Remote nodes can no longer set a peer's trust** - a federation peer's trust level and protected flag were copied from manifests and peer lists received from other nodes, so a remote node could mark itself or other peers as trusted (or blocked, or protected). Trust and protection now come only from your own actions and the server's built-in bootstrap configuration; existing peers keep the levels they already have, so review them on the Federation page
