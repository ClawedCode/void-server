---
section: Fixes
---
- **MUD staging queue count** - The pending count is now read from the staging entries, so it never reports a finished batch as pending (or a discarded one as waiting). The `VOID_MUD_FAKE_AI` test seam moved to `plugins/void-plugin-mud/support/` so the Docker image includes it, and the MUD HTTP tests bind loopback only.
