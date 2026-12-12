# Contributing to void-server

## Development Setup

Node.js 22 or newer (`engines` in `package.json`); CI and the Docker image use Node 24 (`.nvmrc`).

```bash
# Fork the repo on GitHub first, then clone your fork
git clone https://github.com/YOUR-USERNAME/void-server.git
cd void-server

# Add upstream remote for syncing
git remote add upstream https://github.com/ClawedCode/void-server.git

# Install dependencies
npm install
npm install --prefix client

# Install git hooks (secret scan, leak check, client format and lint)
npm run hooks:install

# Build the client and start the server with PM2
npm run build
npm start
```

[AGENTS.md](AGENTS.md) maps where things live in the repo; `client/`, `server/`, `plugins/` and `scripts/` each have their own `AGENTS.md`.

## Code Quality

### Git hooks
`npm run hooks:install` (`bash .githooks/install-hooks.sh`) installs three hooks:

- **pre-commit**
  1. **Secret scanning** - blocks commits containing API keys, passwords, etc. (patterns in `scripts/lib/secret-patterns.txt`, allowlist in `.githooks/secrets-allowlist.json`)
  2. **Leak check** - blocks private literals, home-directory paths and wrong git identities (see `docs/SECURITY.md`; set up `.leakcheck.local` from `.leakcheck.local.example`)
  3. **Prettier** - formats staged files under `client/src/`
  4. **ESLint** - blocks the commit on lint errors when files in `client/src/` or a plugin's `client/` are staged
- **commit-msg** - the leak check on the commit message
- **pre-push** - the leak check on every pushed commit, the identity and the remote; pushing a `v*` tag also runs `npm run test:e2e`

### Running checks manually
```bash
npm run test:unit               # unit tests and guards (tests/unit, server, plugins/*/tests)
npm run lint:server             # server, scripts, unit tests and plugin servers; fails on any warning
npm run lint --prefix client    # client and plugin clients
npm run build --prefix client
npm run smoke                   # boots the server in lite mode against a temp data dir
```

`npm run smoke:client` (after a build) opens every page in headless Chrome at desktop and phone size. See [docs/TESTING.md](docs/TESTING.md).

## Changelog fragments

Don't edit `CHANGELOG.md`. Add one small file under `.changelog/` describing your change for someone upgrading; [.changelog/README.md](.changelog/README.md) has the format and sections. `npm run changelog:check` validates the fragments, and PR checks fail when a change outside docs, tests and CI has no fragment.

## Pull Request Process

1. Fork the repository
2. Create a branch from `main` (`feat/...`, `fix/...`, `docs/...`, `refactor/...`, `chore/...`)
3. Make your changes, with tests for behaviour changes and a changelog fragment
4. Run the checks above
5. Commit with a conventional message (`fix(server): ...`, `docs: ...`); the hooks validate it
6. Push to your fork
7. Open a PR to `main`

### PR Checks
`.github/workflows/pr-checks.yml` runs on every PR:
- **lint** - client lint, `npm run lint:server`, the hidden-content scan of the PR diff (`scripts/scan-diff.js`) and the changelog fragment check
- **build** - the client build
- **test** - `npm run test:unit`, then the boot smoke test (`npm run smoke`)

## Code Conventions

- **No hardcoded colors** - use CSS variables or Tailwind theme classes
- **No `window.alert`** - use `toast` from react-hot-toast
- **Functional components** - prefer functions over classes
- **No try/catch** where avoidable - let errors propagate
- **No shell strings** - `execFile`/`spawn` with argument arrays
- **All user data in `data/`**

See [docs/STYLE-GUIDE.md](docs/STYLE-GUIDE.md) for detailed coding standards.

## Release Process

Releases are managed by maintainers:
1. Changes are merged to `main` through PRs
2. E2E tests run locally before release (the pre-push hook runs them for a version tag)
3. `node scripts/changelog.js --release 0.x.x` folds the `.changelog/` fragments into `CHANGELOG.md`; commit it as `Release v0.x.x`
4. Version tagged (`git tag v0.x.x`) and pushed with `git push origin main --tags`
5. The tag runs `.github/workflows/docker.yml`: unit and boot smoke tests, then it builds and smoke-tests the Docker image, pushes it and creates the GitHub release from the changelog. To exercise the image build without publishing, run that workflow manually (its `dry_run` input defaults to on)

## Questions?

Open an issue for questions or suggestions.
