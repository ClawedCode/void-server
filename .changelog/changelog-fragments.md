---
section: CI and tooling
---
- **Changelog fragments** - Changes add a file to `.changelog/` (front matter `section:` plus bullet lines) instead of editing `CHANGELOG.md`, so parallel branches stop conflicting. `scripts/changelog.js` previews (`npm run changelog`), validates (`npm run changelog:check`, also run by the unit tests), folds fragments into `[Unreleased]` (`--write`) and cuts a release section (`--release <version>`); see `.changelog/README.md`
