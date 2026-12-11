---
section: CI and tooling
---
- **Structural guard tests** (`tests/unit/guards/`) - The unit suite now fails when:
  - a theme misses a themed CSS variable, or the client uses `var(--x)` without a fallback for a variable that nothing declares (theme data moved to `client/src/theme/themes.js`)
  - the code reads an environment variable that the new `.env.example` doesn't document, or `.env.example` lists one that is never read
  - a relative markdown link is broken (fixed one in AGENTS.md)
  - server code gains a new `require()` cycle (three known ones are listed)
  - a core or bundled-plugin route registers outside the owner-gated `/api` and `/wallet/api` prefixes
