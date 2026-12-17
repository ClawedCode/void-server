---
name: ship
description: Use before committing a finished change in void-server and before opening a pull request. The full local check list that mirrors PR Checks (unit tests, zero-warning server lint, boot smoke, client lint and build, leak check, hidden-content scan), plus Node version and ffmpeg-less CI notes, commit, PR and merge conventions, and the release steps.
---

# Ship a change

CI (`.github/workflows/pr-checks.yml`, on every PR to `main`) runs three jobs: **lint** (client lint, `npm run lint:server`, the hidden-content scan of the PR diff), **build** (client build) and **test** (`npm run test:unit` with `VOID_IN_CONTAINER=1`, then `npm run smoke`). There is no CI on direct pushes to `main`, so run everything below locally first.

## 1. Sync

```bash
git fetch -q origin && git merge origin/main     # resolve conflicts keeping both sides' intent
```

## 2. Checks (all must pass)

```bash
npm run test:unit                                  # node:test: tests/unit, server/**/*.test.js, plugins/*/tests, packages/*/tests
npm run lint:server                                # --max-warnings 0 over server, scripts, tests/unit, plugins, packages
npm run smoke                                      # boot smoke: lite mode, temp data dir, random port
cd client && npx eslint . && npm run build && cd ..   # or: npm run lint --prefix client (also lints plugin clients)
node scripts/leak-check.js                         # private literals, home paths, identity
git add -A && git commit ...                       # see Commits below
node scripts/scan-diff.js origin/main...HEAD       # hidden-content scan of what the branch adds (run after committing)
```

- `npm run lint:server` fails on any warning, not only errors.
- The unit tests also run the guard tests in `tests/unit/guards/` (docs links, `.env.example`, route prefixes, import cycles, theme variables, prompt lint). Docs-only changes still need `npm run test:unit`: `tests/unit/guards/docs-links.test.js` checks every relative link in tracked markdown (stage new `.md` files first, it reads `git ls-files`).
- UI changes: also `npm run smoke:client` after the build (every route at 1280 px and 390 px; local only, not in CI). See [docs/TESTING.md](../../../docs/TESTING.md).
- Server code changes: restart a throwaway server rather than the live one. Never point tests at a real `data/` directory.

## 3. Issues and upgrade notes

- There is no plan file and no changelog fragment. Open work is in [GitHub issues](https://github.com/ClawedCode/void-server/issues); a follow-up you leave behind becomes an issue, not a note in a doc.
- A change that needs manual steps on upgrade adds an entry to [UPGRADING.md](../../../UPGRADING.md): a `### Breaking Changes` heading under the coming version's heading, one bullet per change. The self-updater then refuses the automatic update and asks for a manual one (see [docs/TROUBLESHOOTING.md](../../../docs/TROUBLESHOOTING.md)); add an entry only when an upgrade really needs manual steps.

## 4. Docs

- [ ] The matching `docs/*.md` for the area you changed.
- [ ] `docs/SECURITY.md` for a new route, action or credential (routes, owner gate, limits, what is audited).
- [ ] `docs/DATA.md` for a new file or directory under `data/`.
- [ ] `.env.example` for a new environment variable (`tests/unit/guards/env-example.test.js` checks it).
- [ ] The docs index in `AGENTS.md` only when you add a new doc file.

## 5. Node and CI environment

- `engines.node` is `>=22`. CI (`node-version-file: .nvmrc`) and the Docker image use Node 24; `nvm use` picks it up locally. On Node 22, Node 24 before 24.18 and Node 26 before 26.2, `node --test` can fail a random file with "Unable to deserialize cloned data" (a runner bug; `scripts/test-unit.js` prints a note). Rerun, or use a newer Node for a reliable run.
- CI has no ffmpeg (and ffmpeg is never downloaded by tests). Tests that need a tool CI lacks (ffmpeg, ffprobe, Chrome, a speech engine) must skip themselves with the reason when it is missing, as `tests/unit/media-render-e2e.test.js` does ([docs/TESTING.md](../../../docs/TESTING.md)). To check, run the affected test files with ffmpeg off `PATH` and a fresh data dir (ffmpeg is also looked up in `<data>/bin`):

  ```bash
  env -i HOME="$HOME" PATH="<a directory with node but no ffmpeg>:/usr/bin:/bin" VOID_DATA_DIR="$(mktemp -d)" node --test tests/unit/<file>.test.js
  ```

- CI sets `VOID_IN_CONTAINER=1` because the runner cannot start Chromium's sandbox.
- `scripts/test-unit.js` points every service endpoint at a port that refuses connections and gives each run a throwaway data dir (`tests/unit/unit-runner-offline.test.js`), and fails the run when a test created or changed a file in the working tree (clean-tree guard, [docs/TESTING.md](../../../docs/TESTING.md)). Write only to temp dirs.

## 6. Self-review

Before the final commit, read your own diff: reuse helpers in `server/lib/` and the UI kit (see [docs/STYLE-GUIDE.md](../../../docs/STYLE-GUIDE.md), Shared server helpers), remove dead code and speculative options, keep try/catch to the places that need it. Re-run the checks after any change.

## 7. Commits and pull requests

- Branch from `main`: `feat/...`, `fix/...`, `refactor/...`, `docs/...`, `chore/...`.
- Conventional commit subjects with a scope: `feat(server): ...`, `fix(client): ...`, `refactor(federation): ...`, `docs: ...`, `test(e2e): ...`, `chore: ...`.
- Commit with the identity the leak check expects (`identity:` lines in `.leakcheck.local`); the `commit-msg` and `pre-push` hooks check messages and every pushed commit. Install the hooks once with `npm run hooks:install`.
- The codebase is worked on autonomously: push the branch, open a PR to `main`, and merge it with a merge commit (`gh pr merge --merge`) once PR Checks pass. No review is needed first.
- Write the PR title and description for someone upgrading: GitHub builds the release notes from them. Put `Closes #N` in the description for each issue the PR resolves, and file anything left over as a new issue.
- The pre-commit hook formats and lints staged client files, scans for secrets and runs the leak check; never bypass it.

## 8. Releases

If `UPGRADING.md` has a `## Next release` heading, rename it to the version (`## 0.x.x`) in the release commit.

```bash
npm version 0.x.x --no-git-tag-version       # bump package.json and package-lock.json
git commit -am "Release v0.x.x" && git tag v0.x.x && git push origin main --tags
```

The tag runs `.github/workflows/docker.yml`: unit and boot smoke tests, then the Docker image build, smoke test, push and a GitHub release whose notes GitHub generates from the PRs merged since the last tag. When `UPGRADING.md` gained an entry, make the tag annotated with a `BREAKING:` line (`git tag -a v0.x.x -m "BREAKING: ..."`) so older installs refuse the automatic update too. To exercise the image build without publishing, run that workflow manually (its `dry_run` input defaults to on).

The `@clawedcode/federation-bootstrap` package is released separately: bump its version and the root dependency together in a PR, then push a plain `federation-bootstrap-v<version>` tag from `main`. That runs `.github/workflows/publish-federation-bootstrap.yml` (package tests, tag and tarball check, `npm publish --provenance` with the `NPM_TOKEN` secret); a manual run is a dry run. Details in the [package README](../../../packages/federation-bootstrap/README.md#publishing-maintainers).
