---
section: Documentation
---
- **Contributor docs match the repo** - `AGENTS.md` gains a "Where things live" map and an accurate hooks and CI summary (including the nightly API E2E workflow); `CONTRIBUTING.md` lists every hook, the real PR checks, changelog fragments and the `changelog.js --release` step; `docs/TESTING.md` describes the unit-test layout and the workflows that exist; `README.md`, `docs/PLUGINS.md`, `docs/DATA.md` (a table of all core migrations, no stale plugin entries) and the curl examples (port 4420, owner key) are corrected. Finished plans move from `PLAN.md` to `docs/ROADMAP-COMPLETED.md`; the stale coverage-gaps report and shipped design notes are removed.
- **Node version in one place** - `setup.sh` and `setup.ps1` require Node 22 like `engines`, and a new `.nvmrc` (24) is what every workflow installs.
- **Docs path guard** - `tests/unit/guards/docs-links.test.js` also checks that the repo paths named in backticks in every `AGENTS.md`, `README.md`, `CONTRIBUTING.md` and `docs/*.md` exist (git-ignored outputs and a small allowlist excepted).
