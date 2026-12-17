# Testing & Coverage

## Quick Reference

```bash
# Unit tests (node:test: tests/unit, server/**/*.test.js, plugin tests); `npm test` runs the same
npm run test:unit
npm run test:unit:coverage      # Unit tests with Node's built-in coverage

# Boot smoke test (lite mode, temp data dir, random port)
npm run smoke

# Built-client smoke run (every route in headless Chrome; needs npm run build first)
npm run smoke:client

# Server, scripts, unit test and plugin server lint (correctness rules only)
npm run lint:server

# Install diagnostics (read-only; see TROUBLESHOOTING.md)
npm run doctor

# Native mode (development)
npm run test:e2e                # Full E2E against the running server (port 4420)
npm run test:e2e:smoke          # @smoke scenarios only
npm run test:e2e:api            # API scenarios against a throwaway lite-mode server
npm run test:coverage           # Full E2E with coverage report

# Docker mode
npm run test:docker             # Full E2E in Docker
npm run test:docker:api         # API-only (no browser)

# Coverage report
npm run test:coverage:report    # Generate HTML report from V8 data
```

## Unit Tests

`npm run test:unit` runs `node --test` over every `*.test.js` in `tests/unit/`, `server/`, every in-tree plugin's `plugins/void-plugin-*/tests/` and every workspace package's `packages/*/tests/` (see `scripts/test-unit.js`) in a single parallel `node --test` run. The run cannot hang: each test has a 2-minute limit (`--test-timeout`; on Node 22 the limit is per file), and the script stops the run, naming the files, when a running file starts or finishes no test for 2.5 minutes: a server, socket or timer left open after its tests, or a file stuck before registering any. Printing does not count as progress, and a file still waiting for its turn is not running yet. It does not use `--test-force-exit`, which ends a file's process before its last test results reach the runner and so loses them under load. The run also fails, naming the file, when a test file's tests are missing from the totals (`scripts/lib/test-file-reporter.js`): it sent no results, counted no tests, started a test that never reported a result, or failed without its per-file summary. A file that registers no tests, or whose process exits before its tests finish (a `process.exit` in the code under test, a killed child), is otherwise counted by `node --test` as one passing test while its own tests silently drop out of the totals. A file whose summary alone did not arrive still counts when every test it started reported a result and its process passed, since those results are already in the totals. On Node 22, and on Node 24 before 24.18 or 26 before 26.2, that runner has a bug (nodejs/node#62704) that can fail a random file with "Unable to deserialize cloned data". The script prints a note on those versions; rerun, or use Node 24.18+ for a reliable run. The Docker image does not run unit tests; the PR Checks workflow does, on the Node version in `.nvmrc` (the same major as the Dockerfile base image). `npm test` is an alias for `npm run test:unit`.

The files run in parallel, so on a loaded machine any gap between two steps of the code under test can grow. Wait for the very thing an assertion reads, never for a step before it: a broadcast is sent after the write that stores a status, so a test that saw the status on disk waits for the broadcast too; a write the code makes after answering (a session's final state, say) must be awaited before the test ends, or the file's process exits with it in flight and its temp directory cannot be removed. `npm run test:unit` runs on such a machine reliably only if each test waits this way; never raise a timeout to cover it.

### Layout

```
tests/unit/
├── *.test.js           # One file per module or route area (client-*.test.js import client/src/lib code under Node)
├── guards/             # Repo-wide rules: docs links and paths, .env.example, route prefixes, import cycles,
│                       #   label associations, theme variables, prompt lint
├── helpers/            # Fakes and fixtures builders: fake-clock, fake-embedder, fake-http, fake-neo4j,
│                       #   http-server, tmp-dir, federation-peer, hostile-ids, ...
└── fixtures/           # Static fixtures (prompt golden files, fake MCP memory)
server/**/*.test.js     # A few tests next to their module (routes, AI services, middleware)
plugins/void-plugin-*/tests/   # Each core plugin's own tests (support/ holds its fakes)
```

New tests go in `tests/unit/` unless they belong to one plugin. Use the helpers instead of a real Neo4j, model server or network, and write only to temp dirs (`helpers/tmp-dir.js`).

Tests that need a tool CI does not have skip themselves when it is missing, with the reason in the output: Chrome for the renderer end-to-end tests (the Strudel ones run a small stand-in build from `tests/unit/fixtures/`; set `VOID_TEST_STRUDEL_BUILD` to the path of the real `@strudel/web` 1.4.0 `dist/index.js` to render with it too, which the tests check against its pinned hash), ffmpeg for video, and a speech engine (`say` or `espeak-ng`) for `plugins/void-plugin-vocals/tests/engines-real.test.js`. Dictation (`tests/unit/speech-engine.test.js`) runs against a fake `docker` and `whisper-cli`; its real-engine test runs only with `whisper-cli` on `PATH` and `VOID_TEST_WHISPER_MODEL` set to a pinned model file (`ggml-tiny.en.bin`, for one), and on macOS it has `say` speak a sentence for it to transcribe. `tests/unit/speech-whisper-docker.test.js` transcribes in the Docker sandbox only when you also set `VOID_TEST_WHISPER_DOCKER=1` and have built the image; without that it runs no Docker command. No test builds the image. Everything else in the vocals plugin runs against a fake engine runner and synthetic signals. `plugins/void-plugin-blender/tests/studio-real.test.js` needs Blender. It checks that the bundled Python validator decides like the JS one, that the studio script refuses bad job files, and that each scene renders; the MP4 part also needs ffmpeg. Everything else in that plugin runs against a fake Blender behind the runner. Record burns ([ADR 0027](decisions/0027-record-burns.md)) are tested against parsed-transaction fixtures and mocked RPCs; `tests/unit/record-burns-validator.test.js` burns a test mint for a record through the wallet service on a local `solana-test-validator` it starts itself (temp ledger, 127.0.0.1) and verifies it from the chain, when you set `VOID_TEST_SOLANA_VALIDATOR=1` and the validator is installed. No test ever sends a transaction to devnet or mainnet.

`tests/unit/audio-supercollider-docker.test.js` renders real SuperCollider code in the Docker sandbox, including the checks that the code cannot write into the audio output. It is opt-in, because the render containers share the Docker VM's memory with whatever else runs there (a local Neo4j, IPFS or Ollama): set `VOID_TEST_SUPERCOLLIDER_DOCKER=1` to run it. It also needs Docker running and the `void-supercollider:local` image built from the current `docker/supercollider` files (Settings › AI › Software). Without them every test in the file is skipped with the reason. It runs one container at a time, each with at most 256 MB of memory. Everything else about the engine is tested against a fake `docker` in `audio-supercollider-engine.test.js` and `audio-supercollider-wiring.test.js`, which always run.

### Unit coverage

`npm run test:unit:coverage` runs the same suite with `--experimental-test-coverage`: a line/branch/function table per file at the end of the spec output, and an LCOV file at `coverage/unit/lcov.info` (git-ignored) for editors and coverage tools. Test files, `tests/` helpers and `node_modules` are left out of the numbers.

### Clean-tree guard

Tests must write only to temp dirs or git-ignored paths. `scripts/lib/clean-tree.js` snapshots `git status --porcelain` (tracked changes plus untracked, non-ignored files, each with a SHA-256 of its content) before a run and compares after it. `npm run test:unit` (`scripts/test-unit.js`) and every Cucumber script (`test:e2e`, `test:e2e:smoke`, `test:e2e:api`, `test:docker`, `test:docker:api`, all through `scripts/test-e2e.js`) fail when the run created, modified, deleted or reverted a file, and list the files:

```
❌ The unit test run changed 1 file(s) in the working tree. Tests must write only to temp dirs or ignored paths:
   ?? tests/unit/out.json (created)
```

Your own uncommitted edits are fine: a file already dirty before the run is only flagged if its content changes during it, so don't edit files while the suite runs. A run that already failed keeps its own exit status. Outside a git checkout of the repo (Docker builds, archive installs, or no `git` on the PATH) the guard does nothing. Generated E2E reports go to the ignored `tests/e2e/reports/`.

### Neo4j test guard

Test code may only connect to the throwaway Neo4j of `docker-compose.test.yml` (bolt on host port 4432), never to a real graph on 7687. `scripts/lib/test-neo4j-guard.js` exports `assertTestNeo4jUri(uri)`, which returns the URI for `bolt://localhost:4432` (or `127.0.0.1`/`[::1]`, any bolt or neo4j scheme) and throws `Refusing to connect test code to Neo4j at ...` for anything else. Call it before creating a driver in any test script or E2E helper; `scripts/seed-test-data.js` does (its default URI is now the test instance). To allow one other test database, set `VOID_TEST_NEO4J_URI` to its exact URI. Unit tests never get that far: the runner forces `NEO4J_URI=bolt://127.0.0.1:9`, a port that refuses connections, and the guard refuses that address too.

### Fake embedder

Unit tests never need Ollama for embeddings. `tests/unit/helpers/fake-embedder.js` provides:

- `fakeEmbed(text, dimension = 64)`: hashes each lower-cased word into a bucket and normalises to unit length, so texts sharing words score a higher cosine similarity. Deterministic across runs and machines.
- `fakeOllamaFetch({ dimension, models })`: a `fetch` that answers the two Ollama endpoints `EmbeddingService` calls (`GET /models`, `POST /embeddings`) with `fakeEmbed` vectors and records the calls in `.calls`.
- `createFakeEmbeddingService(options)`: a real `EmbeddingService` wired to the fake fetch through its `fetchImpl` constructor option.

Pass the service to factories that take an `embedding` dependency (`createHybridSearch`, `createMemoryIndexes`, `createMemoryHygiene`). For code that uses the `getEmbeddingService()` singleton, replace its `fetch` (and reset `available` to `null`) for the test, as `tests/unit/memory-service-scope.test.js` does. `tests/unit/memory-search.test.js` uses it to check that vector search ranks memories by similarity, both through the vector index and the in-process fallback.

## Boot Smoke Test

`npm run smoke` (`scripts/smoke-boot.js`) starts `node server/index.js` in lite mode (`VOID_LITE_MODE=true`, so no Neo4j, IPFS or Ollama) with a throwaway `VOID_DATA_DIR`, a minimal allowlisted environment and a random free port. It passes when `GET /health` returns 200 within 30s, the process is still running 2s later, API routes refuse callers without the owner key, `GET /api/system/health` answers with the owner key, and SIGTERM makes it exit 0 within 15s. It never touches `data/` or a server already running on the default ports. CI runs it after the unit tests.

`VOID_DATA_DIR` (default `<repo>/data`) relocates the whole data directory for any server run. Under the node:test runner (`node --test`, which sets `NODE_TEST_CONTEXT`) without `VOID_DATA_DIR`, `server/utils/data-dir.js` uses a fresh temporary directory instead, so running one test file directly in a real checkout never reads or overwrites `data/` (`tests/unit/guards/test-data-dir.test.js`). A test that needs to know where its files went sets `VOID_DATA_DIR` to its own temp dir before requiring server modules.

## Built-Client Smoke Run

`npm run smoke:client` (`scripts/smoke-client.js`, pure helpers in `scripts/lib/client-smoke.js`) opens every client route of the production build in headless Chrome and checks that it renders cleanly. It builds nothing: run `npm run build` first, or it stops with a message that `client/dist` is missing. It is a local check and is not part of CI.

1. **Throwaway server.** Starts `node server/index.js` with `NODE_ENV=production` on a free port in 4450-4690, from a temp dir that is also its `HOME`, `VOID_DATA_DIR`, `VOID_MIGRATIONS_APP_DIR` and `CONTENT_DIR`, with only `PATH` from your environment. Neo4j, IPFS and Ollama point at a closed port (`127.0.0.1:9`), `FEDERATION_MODE=none`, and `PM2_HOME` is a plain file so the server's PM2 calls fail at once instead of starting a daemon. It reads the owner key from the temp data dir. The server (its whole process group) is stopped and the temp dir removed when the run ends, fails, or gets Ctrl+C.
2. **Routes.** The static routes in `client/src/App.jsx` (routes with a `:param` and the catch-all are skipped) plus every page entry the command palette would list (`paletteEntries` from `client/src/lib/nav.js` over `NAV_ITEMS` and the plugins `GET /api/plugins` reports as loaded): sub-pages such as `/logs?tab=audit` and every plugin nav page included, plugin actions left out. Nothing is hardcoded, so new pages and plugins are picked up.
3. **Visits.** Each route at desktop (1280x800) and mobile (390x844) size, in a fresh browser context (empty cache) with the owner key in `localStorage`, `waitUntil: 'load'` plus a 1.5s settle (not `networkidle`, which never comes on streaming pages such as `/logs`). Four visits run at a time.
4. **Per route and size** it records console errors and uncaught page errors, horizontal overflow (the document is wider than the viewport, or the layout's scrolling `<main>` is wider than it shows, by more than 1px), a blank render (no `<main>`, or a `<main>` with no text and no visible image, svg, canvas, video, iframe or form control) and the bytes transferred on that first load (response bodies as sent plus headers, for requests finished by the end of the settle wait; on a busy machine late requests such as a plugin's lazy chunk or a page's data fetches can land after it, so the count varies a little between runs, which is why byte growth only warns).
5. **Report.** JSON in `tests/e2e/reports/client-smoke/<timestamp>.json` (gitignored), compared with the previous report there: new errors, routes newly overflowing or blank, routes whose first-load bytes grew more than 10%, and routes added or gone.

**Exit code:** non-zero on any console or page error, or any blank render. Overflow and byte growth are printed as warnings; `npm run smoke:client -- --strict` fails on them too.

**Allowlist.** The dead services make some pages log failed requests on purpose. `ALLOWLIST` in `scripts/lib/client-smoke.js` ignores exactly those, each rule matching the browser's exact message and the API path it came from (only console messages; uncaught page errors never are):

| Rule | Ignores | Why |
|------|---------|-----|
| `memory-graph-down` | `503 (Service Unavailable)` from `/api/memories` and `/api/memories/...` | Neo4j is unreachable (the Memories list; Memories › Hygiene asks for missing sources) |
| `pm2-unavailable` | `500 (Internal Server Error)` from `/api/pm2/processes` | the server is not run under PM2 (Logs page) |

Ignored errors stay in the report under `ignored` with the rule id. Add a rule only for a failure the dead services cause, taken from a real run's message, and add its case to `tests/unit/client-smoke.test.js`.

## Server Lint

`npm run lint:server` lints `server/`, `scripts/`, `tests/unit/`, each in-tree plugin's `server/` and `tests/` and each workspace package's `src/` and `tests/` with the root `eslint.config.js` (correctness rules such as `no-undef` and `no-unreachable` are errors; unused variables are warnings, and `--max-warnings 0` fails the run on any warning). It reuses the ESLint install in `client/node_modules`, so run `npm install --prefix client` first.

## Mock LLM in E2E

Scenarios tagged `@requires-mock-llm` use an OpenAI-compatible mock server through a preset named `e2e-mock` (config key `mockLlm`). The mock listens on port 1235 for native runs; in Docker mode it is the `openai-compatible-mock` compose service (port 1234 inside the network, 11234 on the host). The hooks create the preset and temporarily point the chat assignment at it, saving the original in `tests/e2e/.state/` so a crashed run can be restored on the next one.

## E2E Tests (Native)

Native mode runs tests against a locally running server.

1) Start the server (if not running):
```bash
npm start
```

2) Run E2E tests:
```bash
npm run test:e2e
```

The scenarios run in full Chromium (`channel: 'chromium'`, installed by `npm run test:install`), not Playwright's stripped-down headless shell: the shell lacks browser features the pages use, and the chat page's on-device speech check makes it kill the page.

Pushing a version tag (`v*`) runs `npm run test:e2e` from the pre-push hook. Hooks are copied into `.git/hooks`, so rerun `npm run hooks:install` after pulling hook changes.

## E2E API Tests (Lite Mode)

`npm run test:e2e:api` (`scripts/test-e2e-api.js`) needs no running server: it boots `server/index.js` in lite mode with a throwaway `VOID_DATA_DIR`, the boot smoke test's allowlisted environment and a random free port (set `VOID_E2E_PORT` to pick one), points the relay at a closed port, runs the Cucumber `api` profile with `TEST_NO_BROWSER=true`, then stops the server and deletes the temp dir. Extra arguments go to Cucumber (`npm run test:e2e:api -- --name "token gate"`).

The `api` profile in `cucumber.js` selects `@api` scenarios that are not `@ui`, `@automation`, `@not-lite`, `@requires-neo4j`, `@requires-ipfs`, `@requires-docker`, `@docker`, `@pending` or `@wip`, and runs them all instead of stopping at the first failure. The **E2E API (nightly)** workflow (`.github/workflows/e2e-api.yml`) runs it every night and on demand (Actions › E2E API › Run workflow, or `gh workflow run e2e-api.yml`); it is not a PR check. The Cucumber reports are uploaded as the `e2e-api-report` artifact.

## E2E Tests (Docker)

Docker mode runs tests against the full containerized stack.

1) Start the test stack:
```bash
bash scripts/test-env.sh start docker
```

2) Run the E2E suite:
```bash
npm run test:docker
```

If your environment cannot launch a browser (CI/sandbox), run the API-only subset:
```bash
npm run test:docker:api
```

3) Stop the stack when done:
```bash
bash scripts/test-env.sh stop docker
```

## Coverage (Native)

Run E2E tests with server-side code coverage:

```bash
npm run test:coverage
```

This:
1. Starts the server with c8 on port 4450 with a throwaway data dir (isolated from the dev server and `data/`)
2. Waits for `GET /health`, then runs the full E2E test suite
3. Generates the coverage report, then exits with the E2E suite's status (a failing suite fails the command)

Outputs:
- Text summary in the terminal
- HTML report at `coverage/index.html`

## Coverage (Docker E2E)

The server writes V8 coverage data to `coverage/v8` during Docker E2E runs.

1) Run the Docker E2E tests (above).
2) Generate a report:

```bash
npm run test:coverage:report
```

Notes:
- Coverage reflects server-side Node.js execution during E2E tests.
- The report command remaps Docker paths (e.g., `/app/...`) to your local repo before generating coverage.

## Test Tags

Tests can be filtered using Cucumber tags:

| Tag | Description |
|-----|-------------|
| `@api` | API-only tests (no browser) |
| `@requires-neo4j` | Requires Neo4j connection |
| `@requires-ipfs` | Requires IPFS daemon |
| `@requires-docker` | Requires Docker environment |
| `@not-lite` | Uses routes lite mode doesn't mount (left out of `test:e2e:api`) |
| `@federation` | Calls `/api/federation` routes: paced to the federation rate limit (below) |

Run tagged tests:
```bash
npm run test:e2e -- --tags "@api"
npm run test:e2e -- --tags "not @requires-neo4j"
```

### Federation rate limit

Every `/api/federation` route counts against one limit per client address (60 calls a minute by default, [FEDERATION.md](FEDERATION.md)), and the federation scenarios make more calls than that. A `Before` hook for `@federation` scenarios (`tests/e2e/support/hooks.js`) notes the `RateLimit-Remaining` and `RateLimit-Reset` headers of each federation response and, before a scenario that would start with fewer than 15 calls left, waits for the window to reset. With the default limit a full run waits once, for up to a minute. Tag a new feature that calls federation routes `@federation`; the server needs no test setting.

## E2E Test Structure

```
tests/e2e/
├── features/           # Gherkin feature files: backup, browsers, chat, core, federation, ipfs,
│                       #   memories, plugins, prompts, version, wallet
├── steps/              # Step definitions, one directory per feature area plus common/
├── support/            # World, hooks, native and Docker configs, the mock LLM launcher
├── mocks/              # OpenAI-compatible mock LLM server (with its Dockerfile) and an IPFS mock
└── fixtures/           # Test data
```

## CI

- **PR Checks** (`.github/workflows/pr-checks.yml`, every PR to `main`): client and server lint, the hidden-content scan, the client build, `npm run test:unit` and `npm run smoke`.
- **Release** (`.github/workflows/docker.yml`, `v*` tags): unit and boot smoke tests, then the Docker image build and an image smoke test before it is pushed.
- **E2E API (nightly)** (`.github/workflows/e2e-api.yml`): `npm run test:e2e:api`, see above.
- **Publish federation-bootstrap** (`.github/workflows/publish-federation-bootstrap.yml`, `federation-bootstrap-v*` tags; a manual run is a dry run): the package's tests, the workspace package guard and `scripts/check-package-release.js` (tag matches the version, tarball holds only `src/`, `README.md`, `LICENSE`, `package.json`) and a check that the tagged commit is on `main` before `npm publish --provenance`.
- The full E2E suite and E2E coverage run locally only; pushing a version tag runs `npm run test:e2e` from the pre-push hook.
