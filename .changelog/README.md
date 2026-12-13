# Changelog fragments

Don't edit `CHANGELOG.md` for an ordinary change. Add one small file here instead, so parallel branches never conflict on the changelog:

```markdown
---
section: Fixes
---
- **Short title** - What changed and why, written for someone upgrading
```

- **File name:** anything unique ending in `.md`, e.g. `owner-gate.md` or the branch name.
- **`section`:** one of `Breaking Changes`, `Added`, `Changed`, `Security`, `Fixes`, `Removed`, `Documentation`, `CI and tooling`.
- **Body:** one or more markdown bullet lines.

Commands:

| Command | What it does |
|---------|--------------|
| `npm run changelog` | Preview `[Unreleased]` with the fragments folded in |
| `npm run changelog:check` | Validate the fragments (the unit tests run this too) |
| `node scripts/changelog.js --write` | Fold the fragments into `CHANGELOG.md` and delete them |
| `node scripts/changelog.js --release 0.19.0` | Fold, then turn `[Unreleased]` into `[0.19.0] - <today>` |
| `node scripts/changelog.js --notes 0.19.0` | Print that version's section, shortened to fit a GitHub release body (the release workflow uses it) |

Run `--release` when tagging a version, before `git tag`, so the release workflow finds the notes for the tag in `CHANGELOG.md`.
