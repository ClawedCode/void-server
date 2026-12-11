---
section: CI and tooling
---
- **Client lint routes polling through one hook** - Pages, components and in-tree plugin clients may not import `startInterval` (as well as `setInterval`); the message points to `useVisibleRefetch` and `useSocketEvent`. Ticks that make no requests (a relative-time clock, iframe playback state) are allowed with a reasoned eslint-disable comment. New client helpers: `utils/storage.js` (safe, namespaced, versioned Web Storage), `useSessionState`, and the `shortcuts/` registry; see docs/STYLE-GUIDE.md
