---
section: CI and tooling
---
- **Leak check covers the agent docs** - `scripts/leak-check.js` now also scans `client/AGENTS.md` and the repo skills in `.claude/skills/`; `.gitignore` tracks `.claude/skills/` while keeping `.claude/worktrees/` and `.claude/settings.local.json` out
