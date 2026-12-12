---
section: CI and tooling
---
- **`npm test` runs the unit suite; duplicate E2E scripts removed** - `npm test` now runs `npm run test:unit`. `test:native` and `test:ci` are gone: use `npm run test:e2e` (they ran the same Cucumber suite). The tag pre-push hook now calls `npm run test:e2e` directly; rerun `npm run hooks:install` so an installed hook picks this up. The unused `ci` Cucumber profile and its config are removed
- **Unit test coverage** - `npm run test:unit:coverage` runs the unit suite with Node's built-in coverage and writes `coverage/unit/lcov.info`
- **`npm run test:coverage` no longer always passes** - it waits for `GET /health` instead of sleeping 3 seconds, runs against a throwaway data dir instead of `data/`, and exits with the E2E suite's status after generating the report
- **Nightly API E2E job** - `npm run test:e2e:api` boots a lite-mode server with a temp data dir on a free port and runs the API scenarios that need no Neo4j, IPFS, browser or AI provider (the new `api` Cucumber profile); the new E2E API workflow runs it nightly and on demand, outside the PR checks. Scenarios for routes lite mode doesn't mount are tagged `@not-lite`
