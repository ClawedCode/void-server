---
section: CI and tooling
---
- **Lint enforces the house rules** - Client lint fails on hardcoded colors (hex, `rgb()`/`hsl()` and Tailwind `[#...]` classes; `var(--x, #fallback)` is fine), `alert`/`confirm`/`prompt`, and raw `setInterval`. Server lint fails on `exec` with a template string, `child_process.exec` and `shell: true`. Five files that predate the color rule report warnings until they move to theme variables (tracked in PLAN.md)
- **Polling pauses in background tabs** - Views poll through `startInterval` (`client/src/utils/interval.js`), which skips ticks while the tab is hidden and runs once when it returns: the update check, the federation page refresh, the audio timeline and browser-status polls. Browser-status polls now also stop when the page unmounts
