---
section: Fixes
---
- **Rendered video soundtrack length** - code-to-video renders with audio now cut the soundtrack at the video's exact length (frames ÷ fps) instead of relying on ffmpeg's `-shortest`, which could run past the last frame when frames were rendered slowly
