# 0005. Changelog fragments instead of editing CHANGELOG.md

**Status:** Superseded by [0013](0013-issues-and-release-notes.md)

## Context

Every branch edited the `[Unreleased]` section of `CHANGELOG.md`, so parallel branches conflicted on it constantly.

## Decision

- Each change adds one small file under `.changelog/` with front matter `section:` (one of `Breaking Changes`, `Added`, `Changed`, `Security`, `Fixes`, `Removed`, `Documentation`, `CI and tooling`) and one or more bullet lines.
- `scripts/changelog.js` previews (`npm run changelog`), validates (`npm run changelog:check`, also run by the unit tests), folds fragments in (`--write`) and cuts a release section (`--release <version>`).
- PR Checks require a fragment unless the PR touches only docs, CI, tests or markdown.

## Consequences

- No changelog merge conflicts; the release commit is the only one that edits `CHANGELOG.md`.
- The self-updater reads `Breaking Changes` from fragments as well as `CHANGELOG.md`, so a breaking fragment makes it refuse an automatic update.

Sources: `.changelog/README.md` (removed), `.github/workflows/pr-checks.yml`, [TROUBLESHOOTING.md](../TROUBLESHOOTING.md#refusals-nothing-was-changed).
