// End-to-end self-update against throwaway git repositories: a bare "remote" and a clone in a temp dir.
// The git steps run for real (scripts/update.js runners); npm, node, pm2, docker and the health probe are
// fakes. Nothing here touches this checkout, its remote, PM2 or a real port.
const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createUpdater } = require('../../scripts/lib/updater')
const { createRunners } = require('../../scripts/update')

const CHECKOUT = path.resolve(__dirname, '../..')

// Isolated from the user's and system git config (signing, hooks, URL rewrites).
const GIT_ENV = (() => {
  const { GIT_DIR: _d, GIT_WORK_TREE: _w, GIT_INDEX_FILE: _i, ...rest } = process.env
  return { ...rest, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
})()
const IDENTITY = ['-c', 'user.name=Update Test', '-c', 'user.email=update-test@example.invalid',
  '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', `core.hooksPath=${os.devNull}`]

const git = (cwd, ...args) => execFileSync('git', [...IDENTITY, ...args], { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
  fs.writeFileSync(path.join(dir, file), text)
}

const pkg = (version) => `${JSON.stringify({ name: 'void-server', version }, null, 2)}\n`
const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n## [0.18.0]\n\n### Breaking\n\n- **Old break** - shipped long ago\n'

// remote.git (bare) <- seed (where "upstream" commits are made) ; clone = the install being updated
const makeRepos = (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'update-e2e-')))
  assert.ok(!tmp.startsWith(CHECKOUT), 'temp repos must live outside the checkout')
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const remote = path.join(tmp, 'remote.git')
  const seed = path.join(tmp, 'seed')
  const clone = path.join(tmp, 'clone')

  git(tmp, 'init', '--quiet', '--bare', '-b', 'main', remote)
  git(tmp, 'init', '--quiet', '-b', 'main', seed)
  write(seed, '.gitignore', 'data/\nnode_modules/\nclient/node_modules/\nclient/dist/\n')
  write(seed, 'package.json', pkg('0.18.0'))
  write(seed, 'package-lock.json', '{"lockfileVersion":3,"v":1}\n')
  write(seed, 'client/package-lock.json', '{"lockfileVersion":3,"v":1}\n')
  write(seed, 'CHANGELOG.md', CHANGELOG)
  write(seed, 'docker-compose.yml', 'services: {}\n')
  write(seed, 'server/index.js', '// v0.18.0\n')
  git(seed, 'add', '-A')
  git(seed, 'commit', '--quiet', '-m', 'v0.18.0')
  git(seed, 'tag', '-a', 'v0.18.0', '-m', 'Release 0.18.0')
  git(seed, 'remote', 'add', 'origin', remote)
  git(seed, 'push', '--quiet', '--tags', 'origin', 'main')
  git(tmp, 'clone', '--quiet', remote, clone)
  fs.mkdirSync(path.join(clone, 'node_modules'))
  fs.mkdirSync(path.join(clone, 'client', 'node_modules'))
  return { tmp, remote, seed, clone }
}

// One upstream commit: files is { path: text }; tag is { name, message } for an annotated tag.
const publish = (seed, { files, message = 'upstream change', tag } = {}) => {
  for (const [file, text] of Object.entries(files)) write(seed, file, text)
  git(seed, 'add', '-A')
  git(seed, 'commit', '--quiet', '-m', message)
  if (tag) git(seed, 'tag', '-a', tag.name, '-m', tag.message)
  git(seed, 'push', '--quiet', '--tags', 'origin', 'main')
  return git(seed, 'rev-parse', 'HEAD')
}

const recorder = (respond = () => ({ code: 0, stdout: '', stderr: '' })) => {
  const calls = []
  return { calls, run: async (args) => { calls.push(args.join(' ')); return respond(args) } }
}

// Runs the updater in `clone` with real git and fake everything else.
const update = async (clone, { health = () => ({ status: 200, body: { status: 'ok', version: '0.19.0' } }), options = {} } = {}) => {
  const lines = []
  const log = (line) => lines.push(line)
  const { git: realGit } = createRunners({ root: clone, log, env: GIT_ENV })
  const npm = recorder()
  const node = recorder()
  const pm2 = recorder()
  const docker = recorder()
  const statuses = []
  const clock = { t: Date.UTC(2026, 11, 10) }
  const updater = createUpdater({
    root: clone,
    dataDir: path.join(clone, 'data'),
    git: realGit,
    npm: npm.run,
    node: node.run,
    pm2: pm2.run,
    docker: docker.run,
    http: async (url) => (url.endsWith('/health') ? health() : null),
    exists: fs.existsSync,
    readFile: (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null),
    sleep: async (ms) => { clock.t += ms },
    now: () => clock.t,
    log,
    state: { writeStatus: async (s) => { statuses.push(s.state) } },
    options: { id: 'e2e', healthTimeoutMs: 4000, healthIntervalMs: 1000, ...options }
  })
  const status = await updater.run()
  return { status, lines, npm, node, pm2, docker, statuses }
}

const head = (repo) => git(repo, 'rev-parse', 'HEAD')

test('e2e: fast-forwards a clean clone to the new release and runs every later step', async (t) => {
  const { seed, clone } = makeRepos(t)
  const before = head(clone)
  const target = publish(seed, {
    files: { 'package.json': pkg('0.19.0'), 'package-lock.json': '{"lockfileVersion":3,"v":2}\n', 'server/index.js': '// v0.19.0\n' },
    tag: { name: 'v0.19.0', message: 'Release 0.19.0\n\nFixes and features.' }
  })

  const run = await update(clone)
  assert.equal(run.status.state, 'succeeded', run.status.result?.message)
  assert.equal(run.status.result.outcome, 'updated')
  assert.equal(head(clone), target)
  assert.deepEqual(run.status.from, { version: '0.18.0', commit: before })
  assert.deepEqual(run.status.to, { version: '0.19.0', commit: target })
  assert.equal(fs.readFileSync(path.join(clone, 'server/index.js'), 'utf8'), '// v0.19.0\n')
  // root lockfile changed, client's did not
  assert.deepEqual(run.npm.calls, ['ci', 'run build --prefix client'])
  assert.deepEqual(run.node.calls, ['scripts/migrate.js'])
  assert.deepEqual(run.pm2.calls, ['startOrRestart ecosystem.config.js'])
  assert.deepEqual(run.docker.calls, [])
  // fast-forward only: no merge commit was created
  assert.equal(git(clone, 'rev-list', '--merges', '--count', `${before}..HEAD`), '0')
  assert.ok(run.lines.some(line => line.startsWith(`$ git merge --ff-only ${target}`)))
  assert.equal(run.statuses[run.statuses.length - 1], 'succeeded')
})

test('e2e: a changed docker-compose.yml is applied with docker compose up -d', async (t) => {
  const { seed, clone } = makeRepos(t)
  publish(seed, { files: { 'package.json': pkg('0.19.0'), 'docker-compose.yml': 'services: { neo4j: {} }\n' } })
  const run = await update(clone)
  assert.equal(run.status.state, 'succeeded', run.status.result?.message)
  assert.deepEqual(run.docker.calls, ['compose up -d'])
  assert.deepEqual(run.npm.calls, ['run build --prefix client'])
})

test('e2e: up to date when the remote has nothing new', async (t) => {
  const { clone } = makeRepos(t)
  const run = await update(clone)
  assert.equal(run.status.state, 'succeeded')
  assert.equal(run.status.result.outcome, 'up-to-date')
  assert.deepEqual([...run.npm.calls, ...run.pm2.calls], [])
})

test('e2e: refuses a dirty tree, leaves the change in place and stashes nothing', async (t) => {
  const { seed, clone } = makeRepos(t)
  publish(seed, { files: { 'package.json': pkg('0.19.0') } })
  const before = head(clone)
  write(clone, 'data/ignored.json', '{}')            // ignored paths do not count
  write(clone, 'server/index.js', '// local edit\n')
  write(clone, 'notes.txt', 'untracked')
  const run = await update(clone)
  assert.equal(run.status.state, 'refused')
  assert.equal(run.status.result.code, 'dirty-tree')
  assert.match(run.status.result.message, /server\/index\.js/)
  assert.match(run.status.result.message, /notes\.txt/)
  assert.doesNotMatch(run.status.result.message, /ignored\.json/)
  assert.equal(head(clone), before)
  assert.equal(fs.readFileSync(path.join(clone, 'server/index.js'), 'utf8'), '// local edit\n')
  assert.equal(git(clone, 'stash', 'list'), '')
})

test('e2e: ignored files alone do not make the tree dirty', async (t) => {
  const { seed, clone } = makeRepos(t)
  const target = publish(seed, { files: { 'package.json': pkg('0.19.0') } })
  write(clone, 'data/update/status.json', '{}')
  const run = await update(clone)
  assert.equal(run.status.state, 'succeeded', run.status.result?.message)
  assert.equal(head(clone), target)
})

test('e2e: refuses another branch and a detached HEAD', async (t) => {
  const { seed, clone } = makeRepos(t)
  publish(seed, { files: { 'package.json': pkg('0.19.0') } })
  git(clone, 'checkout', '--quiet', '-b', 'experiment')
  const wrong = await update(clone)
  assert.equal(wrong.status.result.code, 'wrong-branch')

  git(clone, 'checkout', '--quiet', '--detach', 'main')
  const detached = await update(clone)
  assert.equal(detached.status.result.code, 'detached-head')
  assert.equal(git(clone, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD')
})

test('e2e: refuses when the remote cannot be reached', async (t) => {
  const { tmp, clone } = makeRepos(t)
  git(clone, 'remote', 'set-url', 'origin', path.join(tmp, 'missing.git'))
  const before = head(clone)
  const run = await update(clone)
  assert.equal(run.status.state, 'refused')
  assert.equal(run.status.result.code, 'remote-unreachable')
  assert.equal(head(clone), before)
})

test('e2e: refuses a major version and leaves the checkout alone', async (t) => {
  const { seed, clone } = makeRepos(t)
  const before = head(clone)
  publish(seed, { files: { 'package.json': pkg('1.0.0') } })
  const run = await update(clone, { health: () => ({ status: 200, body: { status: 'ok', version: '1.0.0' } }) })
  assert.equal(run.status.state, 'refused')
  assert.equal(run.status.result.code, 'major-version')
  assert.equal(run.status.result.manualUpdateRequired, true)
  assert.equal(head(clone), before)
  // the fetch happened (remote-tracking refs only); the branch did not move
  assert.notEqual(git(clone, 'rev-parse', 'origin/main'), before)
})

test('e2e: refuses a release whose changelog adds a breaking change', async (t) => {
  const { seed, clone } = makeRepos(t)
  const before = head(clone)
  publish(seed, {
    files: {
      'package.json': pkg('0.19.0'),
      'CHANGELOG.md': CHANGELOG.replace('## [0.18.0]', '## [0.19.0]\n\n### Breaking Changes\n\n- **Data layout** - memories moved\n\n## [0.18.0]')
    }
  })
  const run = await update(clone)
  assert.equal(run.status.result.code, 'breaking-change')
  assert.match(run.status.result.message, /Data layout/)
  assert.equal(head(clone), before)
})

test('e2e: refuses when a breaking changelog fragment arrives', async (t) => {
  const { seed, clone } = makeRepos(t)
  publish(seed, { files: { '.changelog/new-api.md': '---\nsection: Breaking Changes\n---\n- **New API** - plugins need init()\n' } })
  const run = await update(clone)
  assert.equal(run.status.result.code, 'breaking-change')
  assert.match(run.status.result.message, /New API/)
})

test('e2e: refuses when a new annotated release tag is marked breaking; older tags are ignored', async (t) => {
  const { seed, clone } = makeRepos(t)
  const before = head(clone)
  publish(seed, { files: { 'package.json': pkg('0.19.0') }, tag: { name: 'v0.19.0', message: 'Release 0.19.0\n\nBREAKING: requires Neo4j 6' } })
  const run = await update(clone)
  assert.equal(run.status.result.code, 'breaking-change')
  assert.match(run.status.result.message, /v0\.19\.0/)
  assert.equal(head(clone), before)
})

test('e2e: refuses to update a branch with local commits (not fast-forwardable) and creates no merge', async (t) => {
  const { seed, clone } = makeRepos(t)
  publish(seed, { files: { 'package.json': pkg('0.19.0') } })
  write(clone, 'local.txt', 'mine')
  git(clone, 'add', 'local.txt')
  git(clone, 'commit', '--quiet', '-m', 'local work')
  const before = head(clone)
  const run = await update(clone)
  assert.equal(run.status.state, 'refused')
  assert.equal(run.status.result.code, 'not-fast-forward')
  assert.equal(head(clone), before)
  assert.equal(git(clone, 'status', '--porcelain'), '')
  assert.deepEqual(run.npm.calls, [])
})

test('e2e: unhealthy after the update: one recovery restart, then the rollback command restores the previous commit', async (t) => {
  const { seed, clone } = makeRepos(t)
  const before = head(clone)
  const target = publish(seed, { files: { 'package.json': pkg('0.19.0') } })
  const run = await update(clone, { health: () => null })
  assert.equal(run.status.state, 'failed')
  assert.equal(run.status.result.code, 'unhealthy')
  assert.deepEqual(run.pm2.calls, ['startOrRestart ecosystem.config.js', 'restart void-server'])
  assert.equal(head(clone), target, 'git is not rolled back automatically')
  const { rollback } = run.status.result
  assert.equal(rollback.commit, before)
  assert.equal(rollback.commands[0], `git reset --hard ${before}`)

  // The printed git command works as given
  git(clone, ...rollback.commands[0].split(' ').slice(1))
  assert.equal(head(clone), before)
  assert.equal(git(clone, 'status', '--porcelain'), '')
})
