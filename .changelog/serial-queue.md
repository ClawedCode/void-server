---
section: Changed
---
- **One shared render/generation queue** - Audio render, media render and image generation now share one serial job queue (`server/lib/serial-queue.js`) instead of three copies; queue limits, retained failed or finished jobs and progress events behave as before
