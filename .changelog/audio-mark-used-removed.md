---
section: Removed
---
- **`POST /api/audio/library/:trackId/mark-used`** - Nothing called it (not the Audio pages, plugins, MCP tools, tests or scripts). Tracks keep their `usedInPosts` field and `GET /api/audio/library?used=` still filters on it. `POST /api/audio/training/generate-batch` stays: the mood training page uses it to number a batch's tracks.
