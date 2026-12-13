// The devtools entry and its owner routes end to end (express on loopback): owner auth, processes (real ps, read
// only; kills here are all refused before any signal), git against a temp repository given as the checkout, the
// agent console with a fake checkout runner (start, stream, cancel, history) and the audit trail. A second router
// with a fake process table covers a kill that is sent. No real process is signalled and no real commit is made
// outside the temp repository.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const express = require('express')
const { buildPluginContext } = require('../../../server/plugin-loader')
const { errorHandler } = require('../../../server/middleware/error-handler')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')
const { until } = require('../../../tests/unit/helpers/until')
const { createRouter } = require('../server/routes')
const plugin = require('..')

const ADMIN = 'devtools-routes-test-token'
const saved = { ADMIN_TOKEN: process.env.ADMIN_TOKEN, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL }
const AGENTS = [
  { id: 'codex-sub', name: 'Codex', harness: 'codex', harnessLabel: 'Codex', offered: true, reason: null },
  { id: 'direct-api', name: 'Direct', harness: 'direct', harnessLabel: 'Built-in', offered: false, reason: 'Built-in presets call a model API directly; there is no CLI to run in the checkout' }
]

let servers = []
let call = null
let callFake = null
let repo = null
let dataRoot = null
const runs = []
const audits = []

const listen = (app) => new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => { servers.push(s); resolve(s.address().port) }) })
const caller = (port, base) => async (method, route, body, { auth = true } = {}) => {
  const res = await fetch(`http://127.0.0.1:${port}${base}${route}`, {
    method,
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${ADMIN}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await res.text()
  return { status: res.status, headers: res.headers, text, body: (res.headers.get('content-type') || '').includes('json') ? JSON.parse(text) : null }
}

test.before(async () => {
  process.env.ADMIN_TOKEN = ADMIN
  const base = fs.realpathSync(tmpDir('devtools-routes-'))
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  process.env.GIT_CONFIG_GLOBAL = path.join(base, 'gitconfig')
  repo = path.join(base, 'repo')
  fs.mkdirSync(repo)
  const git = (...args) => execFileSync('git', args, { cwd: repo })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Devtools Test')
  git('config', 'user.email', 'devtools@example.invalid')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n')
  git('add', '.')
  git('commit', '-q', '-m', 'initial')

  dataRoot = path.join(base, 'data')
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))
  const checkout = {
    root: repo,
    isTestCheckout: true,
    agents: () => AGENTS,
    runAgent: (opts) => new Promise((resolve) => {
      runs.push({ opts, finish: resolve })
      opts.signal.addEventListener('abort', () => resolve({ success: false, errorCode: 'cancelled', error: 'Cancelled', exitCode: null }))
    })
  }
  const ctx = buildPluginContext({
    manifest,
    pluginName: 'void-plugin-devtools',
    mountPath: '/devtools',
    core: { dataRoot, express, checkout, audit: { record: (req, action, target, detail) => audits.push({ action, target, detail }) } }
  })
  ctx.log = { info: () => {}, warn: () => {}, error: () => {} }
  const app = express()
  app.use(express.json())
  await plugin(app, ctx)
  app.use(errorHandler)
  call = caller(await listen(app), '/api/devtools')

  // The same router with a fake process table: kills are recorded, never sent
  const killed = []
  const fakeProcesses = {
    list: async () => ({ self: { pid: 1 }, processes: [] }),
    kill: async ({ pid, signal }) => { killed.push([pid, signal]); return { pid: Number(pid), signal, name: 'sleep', alive: false } }
  }
  const fakeApp = express()
  fakeApp.use(express.json())
  fakeApp.use('/api/devtools', createRouter({ express, processes: fakeProcesses, git: {}, sessions: {}, checkout, audit: ctx.audit, requireOwner: ctx.guards.requireOwner }))
  fakeApp.use(errorHandler)
  callFake = caller(await listen(fakeApp), '/api/devtools')
  callFake.killed = killed
})

test.after(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  await Promise.all(servers.map(s => new Promise(resolve => s.close(resolve))))
})

test('the manifest asks for the checkout capability only and mounts at /devtools', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.capabilities, ['checkout'])
  assert.equal(manifest.defaultMountPath, '/devtools')
})

test('every route needs the owner', async () => {
  for (const [method, route] of [['GET', '/status'], ['GET', '/processes'], ['POST', '/processes/123/kill'], ['GET', '/git/status'], ['GET', '/git/diff?path=a.txt'], ['POST', '/git/stage'], ['POST', '/git/unstage'], ['POST', '/git/commit'], ['GET', '/agent/presets'], ['GET', '/agent/sessions'], ['POST', '/agent/sessions'], ['GET', '/agent/sessions/x'], ['GET', '/agent/sessions/x/stream'], ['POST', '/agent/sessions/x/cancel']]) {
    const res = await call(method, route, method === 'POST' ? {} : undefined, { auth: false })
    assert.equal(res.status, 401, `${method} ${route}`)
  }
})

test('status names the checkout and flags the test seam', async () => {
  const res = await call('GET', '/status')
  assert.equal(res.body.checkout.root, repo)
  assert.equal(res.body.checkout.isTestCheckout, true)
})

test('processes are listed with the server marked, and kills of hostile or protected pids are refused and audited', { skip: process.platform === 'win32' }, async () => {
  const res = await call('GET', '/processes')
  assert.equal(res.status, 200)
  const me = res.body.processes.find(p => p.pid === process.pid)
  assert.equal(me.role, 'server')
  assert.equal(me.protected, true)

  audits.length = 0
  assert.equal((await call('POST', '/processes/-1/kill', { signal: 'SIGTERM' })).status, 400)
  assert.equal((await call('POST', '/processes/1/kill', { signal: 'SIGKILL' })).status, 403)
  assert.equal((await call('POST', `/processes/${process.pid}/kill`, { signal: 'SIGKILL' })).status, 403)
  assert.equal((await call('POST', `/processes/${process.ppid}/kill`, { signal: 'SIGTERM' })).status, 403)
  assert.equal((await call('POST', '/processes/123/kill', { signal: 'SIGSTOP' })).status, 400)
  assert.deepEqual(audits.map(a => [a.action, a.detail.outcome, a.detail.status]), [
    ['plugin.devtools.process.kill', 'refused', 400],
    ['plugin.devtools.process.kill', 'refused', 403],
    ['plugin.devtools.process.kill', 'refused', 403],
    ['plugin.devtools.process.kill', 'refused', 403],
    ['plugin.devtools.process.kill', 'refused', 400]
  ])
})

test('a kill that is sent is audited with the pid, signal and name, never the command line', async () => {
  audits.length = 0
  const res = await callFake('POST', '/processes/4242/kill', { signal: 'SIGTERM', expectedCommand: 'sleep 100 --token=abc' })
  assert.equal(res.status, 200)
  assert.deepEqual(callFake.killed, [['4242', 'SIGTERM']])
  assert.deepEqual(audits, [{ action: 'plugin.devtools.process.kill', target: '4242', detail: { signal: 'SIGTERM', name: 'sleep', outcome: 'sent', alive: false } }])
})

test('git status, diff, stage, unstage and commit through the routes, audited without paths or messages', async () => {
  fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n')
  const status = await call('GET', '/git/status')
  assert.equal(status.body.status.branch, 'main')
  assert.deepEqual(status.body.status.files.map(f => f.path), ['a.txt'])

  const diff = await call('GET', '/git/diff?path=a.txt')
  assert.deepEqual(diff.body.diff.lines.filter(l => l.type !== 'same'), [{ type: 'del', text: 'one' }, { type: 'add', text: 'two' }])
  assert.equal((await call('GET', '/git/diff?path=../a.txt')).status, 400)
  assert.equal((await call('GET', '/git/diff')).status, 400)

  audits.length = 0
  assert.equal((await call('POST', '/git/stage', { paths: ['-A'] })).status, 400)
  assert.equal((await call('POST', '/git/stage', { paths: ['a.txt'] })).status, 200)
  assert.equal((await call('POST', '/git/unstage', { paths: ['a.txt'] })).status, 200)
  assert.equal((await call('POST', '/git/stage', { paths: ['a.txt'] })).status, 200)
  assert.equal((await call('POST', '/git/commit', { message: 'Line one\n\nbody "quoted"' })).status, 200)
  assert.equal((await call('POST', '/git/commit', { message: 'again' })).status, 409)
  assert.equal(execFileSync('git', ['log', '-1', '--format=%B'], { cwd: repo, encoding: 'utf8' }).trim(), 'Line one\n\nbody "quoted"')
  assert.deepEqual(audits.map(a => a.action), ['plugin.devtools.git.stage', 'plugin.devtools.git.unstage', 'plugin.devtools.git.stage', 'plugin.devtools.git.commit'])
  const commit = audits[3]
  assert.match(commit.target, /^[0-9a-f]{40}$/)
  assert.deepEqual(commit.detail, { files: 1, messageLength: 'Line one\n\nbody "quoted"'.length })
  assert.ok(!JSON.stringify(audits).includes('a.txt'))
})

const readStream = async (route) => {
  const res = await fetch(`http://127.0.0.1:${servers[0].address().port}/api/devtools${route}`, { headers: { authorization: `Bearer ${ADMIN}` } })
  assert.match(res.headers.get('content-type'), /text\/event-stream/)
  const text = await res.text()
  return text.split('\n\n').filter(b => b.startsWith('data: ')).map(b => JSON.parse(b.slice(6)))
}

test('the agent console lists presets, runs one session at a time, streams, cancels and keeps history', async () => {
  const presets = await call('GET', '/agent/presets')
  assert.deepEqual(presets.body.presets.map(p => [p.id, p.offered]), [['codex-sub', true], ['direct-api', false]])

  audits.length = 0
  assert.equal((await call('POST', '/agent/sessions', { preset: 'direct-api', prompt: 'hi' })).status, 409)
  const started = await call('POST', '/agent/sessions', { preset: 'codex-sub', prompt: 'Summarise the repo', timeoutMinutes: 2 })
  assert.equal(started.status, 201)
  const id = started.body.session.id
  assert.equal((await call('POST', '/agent/sessions', { preset: 'codex-sub', prompt: 'second' })).status, 409)
  assert.equal(runs.at(-1).opts.timeoutMs, 120000)

  const streamed = readStream(`/agent/sessions/${id}/stream`)
  runs.at(-1).opts.onOutput('hello ', 'stdout')
  runs.at(-1).opts.onOutput('world', 'stdout')
  runs.at(-1).finish({ success: true, exitCode: 0 })
  const events = await streamed
  assert.equal(events[0].type, 'snapshot')
  // however the stream and the run interleave, the snapshot plus the live chunks are the whole output
  assert.equal(events[0].session.output + events.filter(e => e.type === 'output').map(e => e.text).join(''), 'hello world')
  assert.equal(events.at(-1).type, 'end')
  assert.equal(events.at(-1).session.exitCode, 0)

  const finished = await readStream(`/agent/sessions/${id}/stream`)
  assert.deepEqual(finished.map(e => e.type), ['snapshot', 'end'])
  assert.equal(finished[0].session.output, 'hello world')

  const second = await call('POST', '/agent/sessions', { preset: 'codex-sub', prompt: 'to cancel' })
  const cancel = await call('POST', `/agent/sessions/${second.body.session.id}/cancel`)
  assert.equal(cancel.status, 200)
  const ended = await readStream(`/agent/sessions/${second.body.session.id}/stream`)
  assert.equal(ended.at(-1).session.status, 'cancelled')
  const got = await call('GET', `/agent/sessions/${second.body.session.id}`)
  assert.equal(got.body.session.status, 'cancelled')
  // The stream and the GET answer from memory as soon as the run ends, before its final state is stored
  // (sessions.js); wait for that write, or the file's process can exit and remove the data directory under it
  const stored = path.join(dataRoot, 'void-plugin-devtools', 'sessions', `${second.body.session.id}.json`)
  await until(() => JSON.parse(fs.readFileSync(stored, 'utf8')).status === 'cancelled', 'the cancelled session to be stored')

  const history = await call('GET', '/agent/sessions')
  assert.deepEqual(history.body.sessions.map(s => s.prompt), ['to cancel', 'Summarise the repo'])
  assert.equal(history.body.running, null)
  assert.ok(fs.existsSync(path.join(dataRoot, 'void-plugin-devtools', 'sessions', `${id}.json`)))
  assert.equal((await call('GET', '/agent/sessions/..%2F..%2Fx')).status, 400)

  assert.deepEqual(audits.map(a => a.action), ['plugin.devtools.agent.start', 'plugin.devtools.agent.start', 'plugin.devtools.agent.cancel'])
  assert.deepEqual(audits[0].detail, { preset: 'codex-sub', harness: 'codex', promptLength: 'Summarise the repo'.length, timeoutMinutes: 2 })
  assert.ok(!JSON.stringify(audits).includes('Summarise'))
})
