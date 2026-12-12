---
section: CI and tooling
---
- **Client smoke run in iframes** - `npm run smoke:client` sets the owner key in the top frame only, so a sandboxed iframe without `allow-same-origin` (the cards preview) no longer reports a false localStorage error
