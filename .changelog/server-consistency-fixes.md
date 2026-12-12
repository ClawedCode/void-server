---
section: Fixes
---
- **Wallet token logos, wallet API 404s and Discord `/archive` limit** - A migration rewrites old `/wallet/assets/` token logo paths in `wallets/known-tokens.json` to `/tokens/`, so logos load on installs that predate the move. Unknown `/wallet/api/` paths now answer a JSON `{ success: false, error }` 404 in production instead of the app's `index.html`. `ctx.lib` gives plugins `parseLimit`, `parsePage` and `pageResult`, and the Discord `/archive` limit uses them (1 to 500, matching its error message).
