---
section: CI and tooling
---
- **Log viewer components are never git-ignored** - `client/.gitignore` re-includes `src/components/logs/`, so a contributor whose global gitignore ignores `logs/` can still commit there
