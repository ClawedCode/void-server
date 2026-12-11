// Self-update state machine (scripts/lib/updater.js) driven by fake git, npm, node, pm2, docker and http
// runners. Nothing here runs a real command.
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  createUpdater, assessTarget, breakingFromChangelog, breakingFromFragment, newBreakingEntries,
  installPlan, rollbackFor, parseVersion, errorLine
} = require('../../scripts/lib/updater')

const FROM = 'a'.repeat(40)
const TO = 'b'.repeat(40)
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
const exit = (code, stderr = '', stdout = '') => ({ code, stdout, stderr })
const pkg = (version) => JSON.stringify({ name: 'void-server', version })

const CHANGELOG_OLD = [
  '# Changelog', '', '## [Unreleased]', '', '## [0.18.0]', '', '### Breaking', '',
  '- **Old break** - already installed', '', '### Added', '', '- **Thing** - added'
].join('\n')

// Fake git: answers by the joined argument list; unknown commands fail the test.
const fakeGit = (o = {}) => {
  const calls = []
  let head = FROM
  const answers = {
    'rev-parse --is-inside-work-tree': () => (o.notRepo ? exit(128, 'fatal: not a git repository') : ok('true\n')),
    'status --porcelain=v1 --untracked-files=normal': () => ok(o.dirty || ''),
    'symbolic-ref --quiet --short HEAD': () => (o.detached ? exit(1) : ok(`${o.branch || 'main'}\n`)),
    'rev-parse HEAD': () => ok(`${head}\n`),
    'fetch --tags origin': () => o.fetch || ok(),
    [`merge-base --is-ancestor ${TO} HEAD`]: () => exit(o.targetInHead ? 0 : 1),
    [`merge-base --is-ancestor HEAD ${TO}`]: () => exit(o.diverged ? 1 : 0),
    [`merge --ff-only ${TO}`]: () => {
      if (o.mergeFails) return exit(128, 'fatal: Not possible to fast-forward, aborting.')
      head = TO
      return ok('Fast-forward\n')
    },
    [`diff --name-only ${FROM} ${TO}`]: () => ok((o.changed || ['server/index.js']).join('\n')),
    'show HEAD:package.json': () => ok(pkg(o.fromVersion || '0.18.0')),
    [`show ${TO}:package.json`]: () => ok(pkg(o.toVersion || '0.19.0')),
    'show HEAD:CHANGELOG.md': () => ok(o.fromChangelog ?? CHANGELOG_OLD),
    [`show ${TO}:CHANGELOG.md`]: () => ok(o.toChangelog ?? CHANGELOG_OLD),
    'ls-tree --name-only HEAD .changelog/': () => ok(Object.keys(o.fromFragments || {}).join('\n')),
    [`ls-tree --name-only ${TO} .changelog/`]: () => ok(Object.keys(o.toFragments || {}).join('\n'))
  }
  const git = async (args, opts = {}) => {
    const key = args.join(' ')
    calls.push({ key, quiet: !!opts.quiet })
    if (args[0] === 'for-each-ref') return ok(o.tags || '')
    if (args[0] === 'ls-remote') return o.lsRemote || ok(`${TO}\t${args[3]}\n`)
    if (key.startsWith('rev-parse --verify ')) return ok(`${TO}\n`)
    if (answers[key]) return answers[key]()
    const show = /^show (\S+?):(\.changelog\/.+)$/.exec(key)
    if (show) {
      const fragments = show[1] === 'HEAD' ? o.fromFragments : o.toFragments
      return fragments?.[show[2]] !== undefined ? ok(fragments[show[2]]) : exit(128, 'no such path')
    }
    throw new Error(`fake git: unexpected command "git ${key}"`)
  }
  return { git, calls, keys: () => calls.map(c => c.key) }
}

const recorder = (respond = () => ok()) => {
  const calls = []
  const run = async (args) => {
    calls.push(args.join(' '))
    return respond(args, calls.length)
  }
  return { run, calls }
}

// /health answers: a list consumed per call (the last repeats), or a function of the call number.
const fakeHttp = ({ health = [{ status: 200, body: { status: 'ok', version: '0.19.0' } }], system = null } = {}) => {
  const calls = []
  let healthCalls = 0
  let systemCalls = 0
  const http = async (url, opts = {}) => {
    calls.push({ url, auth: opts.headers?.authorization ?? null })
    if (url.endsWith('/api/system/health')) {
      systemCalls++
      return typeof system === 'function' ? system(systemCalls) : system
    }
    healthCalls++
    if (typeof health === 'function') return health(healthCalls)
    return health[Math.min(healthCalls, health.length) - 1]
  }
  return { http, calls }
}

const setup = (o = {}) => {
  const clock = { t: Date.UTC(2026, 11, 10, 9, 0, 0) }
  const g = fakeGit(o.git)
  const npm = recorder(o.npm)
  const node = recorder(o.node)
  const pm2 = recorder(o.pm2)
  const docker = recorder(o.docker)
  const h = fakeHttp(o.http)
  const snapshots = []
  const lines = []
  const updater = createUpdater({
    root: '/srv/void',
    dataDir: '/srv/void/data',
    git: g.git,
    npm: npm.run,
    node: node.run,
    pm2: pm2.run,
    docker: docker.run,
    http: h.http,
    exists: o.exists || (() => true),
    readFile: () => null,
    sleep: async (ms) => { clock.t += ms },
    now: () => clock.t,
    log: (line) => lines.push(line),
    state: { writeStatus: async (s) => { snapshots.push(JSON.parse(JSON.stringify(s))) } },
    pid: 4321,
    options: { id: 'run-1', healthTimeoutMs: 10000, healthIntervalMs: 2000, migrateRetryMs: 1000, ...o.options }
  })
  return { updater, git: g, npm, node, pm2, docker, http: h, snapshots, lines, clock }
}

const stepStates = (status) => Object.fromEntries(status.steps.map(s => [s.id, s.state]))
const mutated = (git) => git.keys().filter(k => /^(fetch|merge |reset|checkout|stash|rebase|pull)/.test(k))

// --- happy path and status transitions ---------------------------------------------------------

test('a clean update runs every step in order and ends succeeded', async () => {
  const w = setup()
  const status = await w.updater.run()
  assert.equal(status.state, 'succeeded')
  assert.equal(status.result.outcome, 'updated')
  assert.deepEqual(stepStates(status), {
    preflight: 'done', 'fast-forward': 'done', install: 'skipped', migrate: 'done', build: 'done', restart: 'done', health: 'done'
  })
  assert.deepEqual(status.from, { version: '0.18.0', commit: FROM })
  assert.deepEqual(status.to, { version: '0.19.0', commit: TO })
  assert.deepEqual(mutated(w.git), ['fetch --tags origin', `merge --ff-only ${TO}`])
  assert.deepEqual(w.npm.calls, ['run build --prefix client'])
  assert.deepEqual(w.node.calls, ['scripts/migrate.js'])
  assert.deepEqual(w.pm2.calls, ['startOrRestart ecosystem.config.js'])
  assert.deepEqual(w.docker.calls, [])
  assert.equal(status.pid, 4321)
  assert.match(status.result.message, /Updated v0\.18\.0 -> v0\.19\.0 \(aaaaaaa -> bbbbbbb\)/)
})

test('the status file moves through each step: running, then done, then the next', async () => {
  const w = setup()
  await w.updater.run()
  const trail = []
  for (const snap of w.snapshots) {
    const entry = `${snap.state}:${snap.currentStep ?? '-'}:${snap.steps.map(s => s.state[0]).join('')}`
    if (trail[trail.length - 1] !== entry) trail.push(entry)
  }
  assert.equal(trail[0], 'running:-:ppppppp')
  assert.ok(trail.includes('running:preflight:rpppppp'))
  assert.ok(trail.includes('running:fast-forward:drppppp'))
  assert.ok(trail.includes('running:migrate:ddsrppp'))
  assert.ok(trail.includes('running:health:ddsdddr'))
  assert.equal(trail[trail.length - 1], 'succeeded:health:ddsdddd')
  // timestamps are set on started and finished steps
  const last = w.snapshots[w.snapshots.length - 1]
  assert.ok(last.finishedAt)
  assert.ok(last.steps.filter(s => s.state === 'done').every(s => s.startedAt && s.finishedAt))
})

test('already up to date: nothing is merged, installed or restarted', async () => {
  const w = setup({ git: { targetInHead: true } })
  const status = await w.updater.run()
  assert.equal(status.state, 'succeeded')
  assert.equal(status.result.outcome, 'up-to-date')
  assert.deepEqual(mutated(w.git), ['fetch --tags origin'])
  assert.deepEqual([...w.npm.calls, ...w.node.calls, ...w.pm2.calls], [])
  assert.equal(stepStates(status).health, 'skipped')
})

// --- preflight refusals ------------------------------------------------------------------------

const assertRefused = (w, status, code) => {
  assert.equal(status.state, 'refused')
  assert.equal(status.result.code, code)
  assert.equal(stepStates(status).preflight, 'failed')
  assert.ok(status.steps.slice(1).every(s => s.state === 'skipped'))
  assert.deepEqual(mutated(w.git).filter(k => k.startsWith('merge')), [])
  assert.deepEqual([...w.npm.calls, ...w.node.calls, ...w.pm2.calls, ...w.docker.calls], [])
}

test('refuses a dirty working tree and never stashes', async () => {
  const w = setup({ git: { dirty: ' M server/index.js\n?? notes.txt\n' } })
  const status = await w.updater.run()
  assertRefused(w, status, 'dirty-tree')
  assert.match(status.result.message, /server\/index\.js/)
  assert.match(status.result.message, /notes\.txt/)
  assert.match(status.result.message, /nothing is stashed/)
  assert.deepEqual(mutated(w.git), [])
})

test('refuses a detached HEAD', async () => {
  const w = setup({ git: { detached: true } })
  const status = await w.updater.run()
  assertRefused(w, status, 'detached-head')
  assert.deepEqual(mutated(w.git), [])
})

test('refuses a branch other than the configured one', async () => {
  const w = setup({ git: { branch: 'feature/x' } })
  const status = await w.updater.run()
  assertRefused(w, status, 'wrong-branch')
  assert.match(status.result.message, /feature\/x/)

  const configured = setup({ git: { branch: 'stable' }, options: { branch: 'stable' } })
  assert.equal((await configured.updater.run()).state, 'succeeded')
  assert.ok(configured.git.keys().includes('ls-remote --exit-code origin refs/heads/stable'))
})

test('refuses when the remote cannot be reached', async () => {
  const w = setup({ git: { lsRemote: exit(128, "fatal: unable to access 'https://example.invalid/': Could not resolve host") } })
  const status = await w.updater.run()
  assertRefused(w, status, 'remote-unreachable')
  assert.match(status.result.message, /Could not resolve host/)
  assert.deepEqual(mutated(w.git), [])
})

test('refuses when the fetch fails', async () => {
  const w = setup({ git: { fetch: exit(1, 'error: would clobber existing tag') } })
  const status = await w.updater.run()
  assertRefused(w, status, 'fetch-failed')
})

test('refuses a major version update: manual update required', async () => {
  const w = setup({ git: { fromVersion: '0.18.0', toVersion: '1.0.0' } })
  const status = await w.updater.run()
  assertRefused(w, status, 'major-version')
  assert.equal(status.result.manualUpdateRequired, true)
  assert.match(status.result.message, /major version/)
  assert.deepEqual(status.to.version, '1.0.0')
  assert.ok(w.lines.some(line => /Manual update required/.test(line)))
})

test('refuses a release whose changelog adds a breaking change', async () => {
  const toChangelog = CHANGELOG_OLD.replace('## [0.18.0]', '## [0.19.0]\n\n### Breaking Changes\n\n- **Config moved** - data/x.json is now data/y/x.json\n\n## [0.18.0]')
  const w = setup({ git: { toChangelog } })
  const status = await w.updater.run()
  assertRefused(w, status, 'breaking-change')
  assert.equal(status.result.manualUpdateRequired, true)
  assert.match(status.result.message, /Config moved/)
  assert.doesNotMatch(status.result.message, /Old break/)
})

test('breaking entries already in the current changelog do not block', async () => {
  const w = setup()
  const status = await w.updater.run()
  assert.equal(status.state, 'succeeded')
})

test('refuses a target whose changelog fragments add a breaking change', async () => {
  const fragment = '---\nsection: Breaking Changes\n---\n- **Plugin API v2** - plugins must export init()\n'
  const w = setup({ git: { toFragments: { '.changelog/plugin-api.md': fragment, '.changelog/README.md': 'readme' } } })
  const status = await w.updater.run()
  assertRefused(w, status, 'breaking-change')
  assert.match(status.result.message, /Plugin API v2/)
})

test('refuses when a release tag annotation is marked breaking', async () => {
  const tags = `tag\0v0.19.0\0Release 0.19.0\n\nBREAKING: Neo4j 6 required\n\0\0\ncommit\0v0.18.9\0BREAKING: lightweight tags are ignored\0\0\n`
  const w = setup({ git: { tags } })
  const status = await w.updater.run()
  assertRefused(w, status, 'breaking-change')
  assert.match(status.result.message, /v0\.19\.0/)
  assert.doesNotMatch(status.result.message, /v0\.18\.9/)
})

// --- fast-forward only -------------------------------------------------------------------------

test('refuses when the branch cannot be fast-forwarded (local commits): no merge is attempted', async () => {
  const w = setup({ git: { diverged: true } })
  const status = await w.updater.run()
  assert.equal(status.state, 'refused')
  assert.equal(status.result.code, 'not-fast-forward')
  assert.equal(stepStates(status)['fast-forward'], 'failed')
  assert.equal(stepStates(status).preflight, 'done')
  assert.deepEqual(mutated(w.git), ['fetch --tags origin'])
  assert.deepEqual([...w.npm.calls, ...w.node.calls, ...w.pm2.calls], [])
})

test('a failed git merge --ff-only that changed nothing is a refusal', async () => {
  const w = setup({ git: { mergeFails: true } })
  const status = await w.updater.run()
  assert.equal(status.state, 'refused')
  assert.equal(status.result.code, 'not-fast-forward')
  assert.match(status.result.message, /Not possible to fast-forward/)
  assert.ok(!w.git.keys().some(k => /rebase|merge --no-ff|reset/.test(k)))
})

// --- install -----------------------------------------------------------------------------------

test('installPlan: a side installs only when its lockfile changed or node_modules is missing', () => {
  assert.deepEqual(installPlan({ changed: ['server/index.js', 'README.md'] }), { root: false, client: false })
  assert.deepEqual(installPlan({ changed: ['package-lock.json'] }), { root: true, client: false })
  // a version bump in package.json alone does not reinstall while a lockfile exists
  assert.deepEqual(installPlan({ changed: ['package.json', 'client/package.json'] }), { root: false, client: false })
  assert.deepEqual(installPlan({ changed: ['package.json'], rootHasLock: false }), { root: true, client: false })
  assert.deepEqual(installPlan({ changed: ['client/package-lock.json'] }), { root: false, client: true })
  assert.deepEqual(installPlan({ changed: ['plugins/x/package-lock.json'] }), { root: false, client: false })
  assert.deepEqual(installPlan({ changed: [], clientHasModules: false }), { root: false, client: true })
  assert.deepEqual(installPlan({ changed: [], archive: true }), { root: true, client: true })
})

test('changed lockfiles run npm ci for root and client', async () => {
  const w = setup({ git: { changed: ['package-lock.json', 'client/package-lock.json', 'server/a.js'] } })
  const status = await w.updater.run()
  assert.equal(status.state, 'succeeded')
  assert.deepEqual(w.npm.calls, ['ci', 'ci --prefix client', 'run build --prefix client'])
  assert.equal(stepStates(status).install, 'done')
})

test('without a lockfile the install uses npm install', async () => {
  const w = setup({
    git: { changed: ['package.json'] },
    exists: (p) => !p.endsWith('package-lock.json')
  })
  await w.updater.run()
  assert.deepEqual(w.npm.calls, ['install', 'run build --prefix client'])
})

test('a failed install stops the run and reports the rollback', async () => {
  const w = setup({ git: { changed: ['package-lock.json'] }, npm: (args) => (args[0] === 'ci' ? exit(1, 'npm ERR! network') : ok()) })
  const status = await w.updater.run()
  assert.equal(status.state, 'failed')
  assert.equal(status.result.code, 'install-failed')
  assert.deepEqual(w.node.calls, [])
  assert.equal(status.result.rollback.commit, FROM)
  assert.deepEqual(status.result.rollback.commands, [`git reset --hard ${FROM}`, 'npm ci', 'npm run build --prefix client', 'pm2 restart void-server'])
})

// --- migrations --------------------------------------------------------------------------------

test('a failed migration aborts before build and restart, with the framework message', async () => {
  const output = '🔄 Running migration core:009-split-config - Split config\n❌ Migration core:009-split-config failed: EACCES: permission denied\n'
  const w = setup({ node: () => exit(1, '', output) })
  const status = await w.updater.run()
  assert.equal(status.state, 'failed')
  assert.equal(status.result.code, 'migration-failed')
  assert.match(status.result.message, /Migration core:009-split-config failed: EACCES: permission denied/)
  assert.deepEqual(stepStates(status), {
    preflight: 'done', 'fast-forward': 'done', install: 'skipped', migrate: 'failed', build: 'skipped', restart: 'skipped', health: 'skipped'
  })
  assert.deepEqual(w.npm.calls, [])
  assert.deepEqual(w.pm2.calls, [])
  assert.equal(status.result.rollback.command, `git reset --hard ${FROM} && npm run build --prefix client && pm2 restart void-server`)
})

test('a migration lock held by the restarting server is waited for, then the run continues', async () => {
  const w = setup({ node: (_args, n) => (n < 3 ? exit(1, '❌ Another migration run holds data/migrations/.lock (pid 99)') : ok()) })
  const status = await w.updater.run()
  assert.equal(status.state, 'succeeded')
  assert.equal(w.node.calls.length, 3)
})

// --- restart, health and recovery --------------------------------------------------------------

const down = null
const healthy = { status: 200, body: { status: 'ok', version: '0.19.0' } }

test('health is polled until the new version answers; no recovery needed', async () => {
  const w = setup({ http: { health: [down, down, { status: 200, body: { status: 'ok', version: '0.18.0' } }, healthy] } })
  const status = await w.updater.run()
  assert.equal(status.state, 'succeeded')
  assert.deepEqual(w.pm2.calls, ['startOrRestart ecosystem.config.js'])
  assert.equal(w.http.calls.filter(c => c.url.endsWith('/health')).length, 4)
  assert.ok(w.http.calls.every(c => c.url.startsWith('http://127.0.0.1:4420/')))
})

test('one recovery restart when the server stays unhealthy, then success', async () => {
  // 10 s timeout / 2 s interval: 6 probes before the deadline, then the recovery restart
  const w = setup({ http: { health: (n) => (n <= 6 ? down : healthy) } })
  const status = await w.updater.run()
  assert.equal(status.state, 'succeeded')
  assert.deepEqual(w.pm2.calls, ['startOrRestart ecosystem.config.js', 'restart void-server'])
  assert.match(status.warnings.join('\n'), /restarting once more/)
  assert.equal(status.steps.find(s => s.id === 'health').detail, 'Healthy after one recovery restart')
})

test('still unhealthy after the recovery restart: failed with the previous commit and the rollback command', async () => {
  const w = setup({ http: { health: [{ status: 200, body: { status: 'degraded', version: '0.19.0' } }] } })
  const status = await w.updater.run()
  assert.equal(status.state, 'failed')
  assert.equal(status.result.code, 'unhealthy')
  assert.equal(stepStates(status).health, 'failed')
  assert.match(status.result.message, /degraded/)
  assert.match(status.result.message, /Git was not rolled back/)
  assert.deepEqual(w.pm2.calls, ['startOrRestart ecosystem.config.js', 'restart void-server'])
  assert.equal(status.result.rollback.commit, FROM)
  assert.equal(status.result.rollback.command, `git reset --hard ${FROM} && npm run build --prefix client && pm2 restart void-server`)
  assert.ok(w.lines.some(line => line.includes(`Previous commit: ${FROM}`)))
  assert.ok(w.lines.some(line => line.includes(`To roll back: git reset --hard ${FROM}`)))
  // git itself was never moved back
  assert.ok(!w.git.keys().some(k => k.startsWith('reset') || k.startsWith('checkout')))
})

test('with the owner key, /api/system/health must show the new commit and no new failures', async () => {
  const subsystems = (ipfs) => [{ id: 'neo4j', label: 'Neo4j', status: 'fail', message: 'down' }, { id: 'ipfs', label: 'IPFS', status: ipfs, message: ipfs === 'ok' ? 'up' : 'unreachable' }]
  const report = (commit, ipfs) => ({ status: 200, body: { status: 'fail', version: { commit }, subsystems: subsystems(ipfs) } })
  // baseline (call 1): neo4j already failing. After the restart: old commit, then IPFS newly failing, then fine.
  const answers = [report(FROM, 'ok'), report(FROM, 'ok'), report(TO, 'fail'), report(TO, 'ok')]
  const w = setup({ options: { ownerKey: 'k'.repeat(64) }, http: { system: (n) => answers[Math.min(n, answers.length) - 1] } })
  const status = await w.updater.run()
  assert.equal(status.state, 'succeeded')
  const systemCalls = w.http.calls.filter(c => c.url.endsWith('/api/system/health'))
  assert.equal(systemCalls.length, 4)
  assert.ok(systemCalls.every(c => c.auth === `Bearer ${'k'.repeat(64)}`))
})

test('a subsystem that fails only since the update makes the run unhealthy', async () => {
  const report = (ipfs) => ({ status: 200, body: { version: { commit: TO }, subsystems: [{ id: 'ipfs', label: 'IPFS', status: ipfs, message: 'unreachable' }] } })
  const w = setup({ options: { ownerKey: 'key' }, http: { system: (n) => (n === 1 ? report('ok') : report('fail')) } })
  const status = await w.updater.run()
  assert.equal(status.state, 'failed')
  assert.match(status.result.message, /failing since the update: IPFS \(unreachable\)/)
})

test('docker compose runs only when docker-compose.yml changed, and a docker failure is a warning', async () => {
  const w = setup({ git: { changed: ['docker-compose.yml'] }, docker: () => exit(1, 'Cannot connect to the Docker daemon') })
  const status = await w.updater.run()
  assert.equal(status.state, 'succeeded')
  assert.deepEqual(w.docker.calls, ['compose up -d'])
  assert.match(status.warnings.join('\n'), /docker-compose\.yml changed but "docker compose up -d" failed/)
  assert.ok(w.lines.some(line => /docker-compose\.yml changed: applying it/.test(line)))

  const off = setup({ git: { changed: ['docker-compose.yml'] }, options: { compose: false } })
  const quiet = await off.updater.run()
  assert.deepEqual(off.docker.calls, [])
  assert.match(quiet.warnings.join('\n'), /run "docker compose up -d"/)
})

test('archive installs skip the git steps and always install', async () => {
  const w = setup({ options: { archive: true, fromVersion: '0.18.0', composeChanged: true } })
  w.updater.status.to = null
  const status = await w.updater.run()
  assert.equal(status.state, 'succeeded')
  assert.deepEqual(w.git.calls, [])
  assert.equal(stepStates(status).preflight, 'skipped')
  assert.equal(stepStates(status)['fast-forward'], 'skipped')
  assert.deepEqual(w.npm.calls, ['ci', 'ci --prefix client', 'run build --prefix client'])
  assert.deepEqual(w.docker.calls, ['compose up -d'])
})

test('a crash inside a step is recorded as failed instead of staying running', async () => {
  const w = setup({ node: () => { throw new Error('spawn exploded') } })
  const status = await w.updater.run().catch(err => w.updater.crash(err))
  assert.equal(status.state, 'failed')
  assert.equal(status.result.code, 'crashed')
  assert.match(status.result.message, /spawn exploded/)
  assert.equal(stepStates(status).migrate, 'failed')
  assert.equal(status.result.rollback.commit, FROM)
})

// --- pure helpers ------------------------------------------------------------------------------

test('parseVersion and assessTarget', () => {
  assert.deepEqual(parseVersion('v1.2.3'), [1, 2, 3])
  assert.equal(parseVersion('x'), null)
  assert.equal(assessTarget({ fromVersion: '0.18.0', toVersion: '0.19.0' }), null)
  assert.equal(assessTarget({ fromVersion: '1.4.0', toVersion: '1.9.9' }), null)
  assert.equal(assessTarget({ fromVersion: '1.4.0', toVersion: '2.0.0' }).code, 'major-version')
  assert.equal(assessTarget({ fromVersion: '1.4.0', toVersion: 'garbage' }).code, 'unreadable-target')
  assert.equal(assessTarget({ fromVersion: '1.0.0', toVersion: '1.1.0', breaking: ['x'] }).code, 'breaking-change')
  assert.equal(assessTarget({ fromVersion: '1.0.0', toVersion: '1.1.0', tagNotes: [{ tag: 'v1.1.0', message: 'Notes\n## Breaking\n- x' }] }).code, 'breaking-change')
  assert.equal(assessTarget({ fromVersion: '1.0.0', toVersion: '1.1.0', tagNotes: [{ tag: 'v1.1.0', message: 'Fixes only; nothing breaking here' }] }), null)
})

test('breaking entries come from Breaking headings and Breaking Changes fragments only', () => {
  const text = '## [1.0.0]\n### Breaking Changes\n- **A** - one\n  - nested detail\n- **B** -   two\n### Added\n- **C** - not breaking\n## [0.9.0]\n### Breaking\n- **D** - four'
  assert.deepEqual(breakingFromChangelog(text), ['**A** - one', '**B** - two', '**D** - four'])
  assert.deepEqual(breakingFromFragment('---\nsection: Breaking Changes\n---\n- **E** - five\n'), ['**E** - five'])
  assert.deepEqual(breakingFromFragment('---\nsection: Added\n---\n- **F** - six\n'), [])
  assert.deepEqual(newBreakingEntries(['a', 'b'], ['b', 'c', 'c']), ['c'])
})

test('rollbackFor and errorLine', () => {
  const r = rollbackFor({ fromCommit: FROM, plan: { root: true, client: true }, clientCommand: 'install' })
  assert.deepEqual(r.commands, [`git reset --hard ${FROM}`, 'npm ci', 'npm install --prefix client', 'npm run build --prefix client', 'pm2 restart void-server'])
  assert.match(r.note, /not undone/)
  assert.equal(errorLine({ code: 1, stdout: 'a\n❌ boom\nlater', stderr: '' }), 'boom')
  assert.equal(errorLine({ code: 1, stdout: '', stderr: 'first\nlast\n' }), 'last')
  assert.equal(errorLine({ code: 7, stdout: '', stderr: '' }), 'exit code 7')
})
