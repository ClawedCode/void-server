---
section: Changed
---
- **Audio previews load Tone.js from the app** - The sandboxed preview frame no longer fetches Tone.js 14.8.49 from a public CDN. The client build copies the installed Tone.js (15, the version the server-side renderer already uses) into its assets and the frame loads it from there, so previews work offline and make no third-party request.
