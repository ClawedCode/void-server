---
section: CI and tooling
---
- **In-tree plugins found by glob** - The unit test runner, client lint, pre-commit hook and ESLint config now pick up every `plugins/void-plugin-*` directory instead of a hand-kept list, so the ascii and verify plugin clients are linted too. `npm run lint:server` now also covers `tests/unit/` and plugin `server/` and `tests/` code and fails on any warning; the unused variables, dead helpers and hook dependency findings this surfaced are fixed
