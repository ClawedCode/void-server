---
section: CI and tooling
---
- **Shared test helpers** - Unit tests get `tmpDir` and `listen` helpers that always remove temp directories and close servers, even when a test fails; about 30 test files that defined their own copies now use them, and the code-that-never-returns render test waits 1 s instead of 3 s
