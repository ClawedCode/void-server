---
section: CI and tooling
---
- **E2E suite passes against a fresh server again** - `npm run test:e2e` (run by the pre-push hook on a version tag) failed on locators that also matched the connection badge and the closed notification panel, on a third-party plugin and a memory it expected to find already there, and on the federation rate limit, which its own federation scenarios exceed. Steps now use the modals' test ids and the toast container, scenarios that need a memory create and delete their own, the run starts by loading the embedding model, and federation scenarios (tag `@federation`) wait for the rate-limit window to reset when the limiter's `RateLimit` headers say it is nearly used up (about a minute per run)
