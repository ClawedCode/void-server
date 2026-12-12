---
section: Security
---
- **Audio previews run in a sandboxed frame** - Track and mood preview code now runs in an iframe without same-origin access, so it cannot read the owner key from the app's storage, reach the app's page or call the API as the owner. Playback, the library timeline and the mood timeline (position, levels, lane mute, loop) work as before, driven by messages. In browsers that only start audio on a click inside the frame (Safari) the player asks for one more click the first time
