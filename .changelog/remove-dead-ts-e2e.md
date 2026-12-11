---
section: CI and tooling
---
- **Dead TypeScript e2e suite removed** - Deleted the unused `.ts` step, page-object and config files under `tests/e2e`, `playwright.config.ts`, `tsconfig.test.json` and the unused `ts-node`, `typescript`, `wait-on`, `@types/node` and `dockerode` dependencies; `pm2` (required at runtime by the Splash runtime control) moves to `dependencies`
