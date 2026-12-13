---
section: CI and tooling
---
- **Unit tests are safe to run from a git hook** - The unit test runner now drops a hook's `GIT_DIR`, index and work-tree variables before starting the tests, and the clean-tree guard always reads the checkout it was given. Before, test fixtures that ran `git init` or `git config` in a temporary directory acted on the repository itself when `npm run test:unit` was started by a hook
