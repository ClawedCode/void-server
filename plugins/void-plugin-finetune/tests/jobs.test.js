// Training jobs: the state machine, a local run of a fake trainer (a tiny node script printing progress lines)
// that succeeds or fails, cancel, restart recovery, the queue, the ssh target (commands faked, process real)
// and the HTTP runner contract against a fake fetch. No real training, network or ssh.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const lib = require('./support/core-lib')
const { scrub } = require('../../../server/lib/scrub')
const { createDatasetStore } = require('../server/dataset-store')
const { createJobManager, canTransition, STATES } = require('../server/jobs')
const { tmpDir } = require('../../../tests/unit/helpers/tmp-dir')

const FAKE = path.join(__dirname, '..', 'support', 'fake-axolotl.js')
const tmp = () => tmpDir('finetune-jobs-')
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const spawned = new Set()
test.after(() => {
  for (const pid of spawned) {
    try { process.kill(-pid, 'SIGKILL') } catch { /* already gone */ }
  }
})

const READY = { local: { ready: true, fake: true, axolotlCli: false, reason: null }, ssh: { available: true }, ollama: { cli: false } }

const seedDataset = async (root) => {
  const store = createDatasetStore({ dir: path.join(root, 'datasets'), lib })
  const record = { messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }] }
  const manifest = await store.save({
    name: 'Seed',
    spec: { format: 'chat', chats: {}, memories: {}, filters: {}, split: {} },
    result: { train: [record, record], val: [record], stats: { kept: 3, train: 2, val: 1, tokens: 30, dropped: {}, secretKinds: {}, untrustedSkipped: 0 } }
  })
  return { store, manifest }
}

const managerFor = async (root, overrides = {}) => {
  const { store, manifest } = overrides.seeded || await seedDataset(root)
  const notes = []
  const manager = createJobManager({
    dir: path.join(root, 'jobs'),
    lib,
    datasets: store,
    environment: async () => READY,
    settings: async () => ({ ssh: { host: 'gpu-box', remoteDir: 'void-finetune' }, http: { url: 'https://runner.example.test' } }),
    secrets: { get: async () => 'runner-token-value' },
    notify: async (n) => { notes.push(n) },
    scrub,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    fakeTrainer: FAKE,
    pollMs: 50,
    killAfterMs: 1500,
    onSpawn: (pid) => spawned.add(pid),
    ...overrides
  })
  return { manager, manifest, store, notes }
}

// Ticks until the job matches: a list of states or a predicate. Waits on what the job reports, never a fixed delay.
const waitFor = async (manager, id, want, timeoutMs = 15000) => {
  const matches = Array.isArray(want) ? (job) => want.includes(job.state) : want
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await manager.tick()
    const job = await manager.get(id)
    if (matches(job)) return job
    await sleep(50)
  }
  const job = await manager.get(id)
  throw new Error(`job ${id} did not reach ${Array.isArray(want) ? want.join('/') : 'the expected state'}: ${job.state}, step ${job.progress?.step}`)
}

const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

// The launch shim writes exit.json just before it exits, so a job can be finished while its pid is still
// alive for a moment (or not yet reaped): wait for the process to go rather than checking once.
const exited = async (pid, timeoutMs = 10000) => {
  const deadline = Date.now() + timeoutMs
  while (alive(pid) && Date.now() < deadline) await sleep(20)
  return !alive(pid)
}

test('the state machine allows only forward transitions', () => {
  assert.deepEqual(STATES, ['queued', 'preparing', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted'])
  assert.equal(canTransition('queued', 'preparing'), true)
  assert.equal(canTransition('queued', 'cancelled'), true)
  assert.equal(canTransition('preparing', 'running'), true)
  assert.equal(canTransition('running', 'succeeded'), true)
  assert.equal(canTransition('running', 'interrupted'), true)
  assert.equal(canTransition('queued', 'running'), false)
  assert.equal(canTransition('succeeded', 'running'), false)
  assert.equal(canTransition('failed', 'queued'), false)
  assert.equal(canTransition('cancelled', 'succeeded'), false)
})

test('a local job runs the fake trainer to success with progress, a log tail, an adapter and a notification', async () => {
  const root = tmp()
  const { manager, manifest, notes } = await managerFor(root)
  const job = await manager.create({ datasetId: manifest.id, target: 'local', form: { baseModel: 'fake/ok' } })
  assert.equal(job.state, 'queued')
  assert.match(job.id, /^job-\d{8}-[0-9a-f]{6}$/)
  const config = fs.readFileSync(path.join(root, 'jobs', job.id, 'config.yml'), 'utf8')
  assert.match(config, new RegExp(`path: "${path.join(root, 'datasets', manifest.id, 'train.jsonl').replace(/[/\\.]/g, '\\$&')}"`))

  const done = await waitFor(manager, job.id, ['succeeded', 'failed'])
  assert.equal(done.state, 'succeeded', JSON.stringify(done.tail))
  assert.deepEqual({ step: done.progress.step, total: done.progress.total }, { step: 5, total: 5 })
  assert.equal(done.progress.loss, 1.5)
  assert.ok(done.tail.some(line => line.includes('fake-axolotl')))
  assert.equal(done.adapterPath, path.join(root, 'jobs', job.id, 'out'))
  assert.equal(done.exitCode, 0)
  assert.ok(done.startedAt && done.endedAt)
  assert.equal(notes.length, 1)
  assert.match(notes[0].title, /finished/)
  assert.equal(notes[0].priority, 'normal')
})

test('a failing trainer marks the job failed with its exit code and notifies at high priority', async () => {
  const root = tmp()
  const { manager, manifest, notes } = await managerFor(root)
  const job = await manager.create({ datasetId: manifest.id, target: 'local', form: { baseModel: 'fake/fail' } })
  const done = await waitFor(manager, job.id, ['succeeded', 'failed'])
  assert.equal(done.state, 'failed')
  assert.equal(done.exitCode, 1)
  assert.ok(done.tail.some(line => line.includes('out of memory')))
  assert.equal(notes[0].priority, 'high')
  assert.match(notes[0].title, /failed/)
})

test('create validates the dataset, target and form', async () => {
  const root = tmp()
  const { manager, manifest } = await managerFor(root)
  await assert.rejects(manager.create({ datasetId: 'nope', target: 'local', form: { baseModel: 'org/m' } }), /dataset/i)
  await assert.rejects(manager.create({ datasetId: manifest.id, target: 'cloud', form: { baseModel: 'org/m' } }), /target/i)
  await assert.rejects(manager.create({ datasetId: manifest.id, target: 'local', form: { baseModel: 'bad model' } }), /baseModel/)
  const notReady = await managerFor(root, { environment: async () => ({ ...READY, local: { ready: false, reason: 'no CUDA' } }), seeded: { store: createDatasetStore({ dir: path.join(root, 'datasets'), lib }), manifest } })
  await assert.rejects(notReady.manager.create({ datasetId: manifest.id, target: 'local', form: { baseModel: 'org/m' } }), /no CUDA/)
})

test('cancel stops a running local job (its process group) and a queued one at once', async () => {
  const root = tmp()
  const { manager, manifest, notes } = await managerFor(root)
  const slow = await manager.create({ datasetId: manifest.id, target: 'local', form: { baseModel: 'fake/slow' } })
  const queued = await manager.create({ datasetId: manifest.id, target: 'local', form: { baseModel: 'fake/ok' } })
  const running = await waitFor(manager, slow.id, ['running'])
  assert.ok(alive(running.pid))
  assert.equal((await manager.get(queued.id)).state, 'queued', 'one job runs at a time')

  const cancelledQueued = await manager.cancel(queued.id)
  assert.equal(cancelledQueued.state, 'cancelled')

  await manager.cancel(slow.id)
  const done = await waitFor(manager, slow.id, ['cancelled', 'failed', 'succeeded'])
  assert.equal(done.state, 'cancelled')
  assert.equal(await exited(running.pid), true)
  assert.equal(notes.length, 0, 'the owner cancelled: no notification')
  await assert.rejects(manager.cancel(slow.id), /cannot be cancelled/)
})

test('jobs created in the same millisecond keep their creation order', async (t) => {
  const { manager, manifest } = await managerFor(tmp())
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T00:00:00.000Z') })
  const first = await manager.create({ datasetId: manifest.id, target: 'local', form: { baseModel: 'fake/ok' } })
  const second = await manager.create({ datasetId: manifest.id, target: 'local', form: { baseModel: 'fake/ok' } })
  t.mock.timers.reset()
  assert.ok(second.createdAt > first.createdAt, `${second.createdAt} after ${first.createdAt}`)
  assert.deepEqual((await manager.list()).map(j => j.id), [second.id, first.id], 'newest first')
})

test('restart: a live process that is ours is reattached; a dead one or a stranger is interrupted', async () => {
  const root = tmp()
  const first = await managerFor(root)
  const job = await first.manager.create({ datasetId: first.manifest.id, target: 'local', form: { baseModel: 'fake/slow' } })
  const running = await waitFor(first.manager, job.id, ['running'])
  first.manager.stop()
  const stepBefore = (await first.manager.get(job.id)).progress.step || 0

  // A second job record claims to be running with a pid that is alive but not ours (this test process),
  // a third with a pid that is gone.
  const stranger = await first.manager.create({ datasetId: first.manifest.id, target: 'local', form: { baseModel: 'fake/ok' } })
  const gone = await first.manager.create({ datasetId: first.manifest.id, target: 'local', form: { baseModel: 'fake/ok' } })
  const patch = (id, fields) => lib.updateJson(path.join(root, 'jobs', id, 'job.json'), null, j => ({ ...j, ...fields }))
  await patch(stranger.id, { state: 'running', pid: process.pid })
  await patch(gone.id, { state: 'running', pid: 2147483646 })

  const second = await managerFor(root, { seeded: { store: first.store, manifest: first.manifest } })
  await second.manager.recover()
  assert.equal((await second.manager.get(job.id)).state, 'running')
  assert.equal((await second.manager.get(stranger.id)).state, 'interrupted')
  assert.equal((await second.manager.get(gone.id)).state, 'interrupted')
  assert.ok(second.notes.some(n => /interrupted/.test(n.title)))

  // Progress keeps coming from the reattached process (a step past the last one the first manager saw), and
  // it can still be cancelled
  const progressed = await waitFor(second.manager, job.id, j => j.state !== 'running' || (j.progress.step || 0) > stepBefore)
  assert.equal(progressed.state, 'running')
  assert.ok(progressed.progress.step > stepBefore, `step ${progressed.progress.step} after ${stepBefore}`)
  await second.manager.cancel(job.id)
  const done = await waitFor(second.manager, job.id, ['cancelled', 'failed', 'succeeded'])
  assert.equal(done.state, 'cancelled')
  assert.equal(await exited(running.pid), true)
})

test('restart: a job whose process finished while the server was down is finalised from its exit record', async () => {
  const root = tmp()
  const first = await managerFor(root)
  const job = await first.manager.create({ datasetId: first.manifest.id, target: 'local', form: { baseModel: 'fake/ok' } })
  const running = await waitFor(first.manager, job.id, ['running'])
  first.manager.stop()
  assert.equal(await exited(running.pid), true)

  const second = await managerFor(root, { seeded: { store: first.store, manifest: first.manifest } })
  await second.manager.recover()
  const done = await second.manager.get(job.id)
  assert.equal(done.state, 'succeeded')
  assert.equal(done.progress.step, 5)
})

test('the worker interface starts and stops the poller', async () => {
  const root = tmp()
  const { manager, manifest } = await managerFor(root)
  await manager.start()
  const job = await manager.create({ datasetId: manifest.id, target: 'local', form: { baseModel: 'fake/ok' } })
  const deadline = Date.now() + 15000
  while ((await manager.get(job.id)).state !== 'succeeded' && Date.now() < deadline) await sleep(50)
  assert.equal((await manager.get(job.id)).state, 'succeeded')
  await manager.stop()
})

test('ssh jobs create the remote directory, copy files and launch with argument arrays; cancel also stops the remote process', async () => {
  const root = tmp()
  const calls = []
  const run = async (file, args) => { calls.push([file, ...args]); return { ok: true, code: 0, stdout: '', stderr: '', error: null } }
  const launched = []
  // The launch seam receives the ssh command; it runs the slow fake trainer in its place.
  const { manager, manifest } = await managerFor(root, {
    run,
    launchCommand: (cmd, job) => { launched.push(cmd); return { file: process.execPath, args: [FAKE, path.join(root, 'jobs', job.id, 'config.yml')] } }
  })
  const job = await manager.create({ datasetId: manifest.id, target: 'ssh', form: { baseModel: 'fake/slow' } })
  const yaml = fs.readFileSync(path.join(root, 'jobs', job.id, 'config.yml'), 'utf8')
  assert.match(yaml, new RegExp(`path: "void-finetune/${job.id}/train.jsonl"`), 'the remote config names remote paths')
  assert.match(yaml, new RegExp(`output_dir: "void-finetune/${job.id}/out"`))

  const running = await waitFor(manager, job.id, ['running'])
  assert.deepEqual(calls[0], ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '--', 'gpu-box', 'mkdir', '-p', `void-finetune/${job.id}`])
  assert.equal(calls[1][0], 'scp')
  assert.equal(calls[1].at(-1), `gpu-box:void-finetune/${job.id}/`)
  assert.deepEqual(launched[0].args.slice(-3), ['axolotl', 'train', `void-finetune/${job.id}/config.yml`])
  assert.deepEqual(running.remote, { host: 'gpu-box', dir: `void-finetune/${job.id}` })

  await manager.cancel(job.id)
  const done = await waitFor(manager, job.id, ['cancelled', 'failed', 'succeeded'])
  assert.equal(done.state, 'cancelled')
  assert.ok(calls.some(c => c[0] === 'ssh' && c.includes('pkill')))
})

test('ssh preparation failures fail the job with the step that failed', async () => {
  const root = tmp()
  const run = async (file) => (file === 'scp'
    ? { ok: false, code: 1, stdout: '', stderr: 'Permission denied (publickey).', error: new Error('scp failed') }
    : { ok: true, code: 0, stdout: '', stderr: '', error: null })
  const { manager, manifest, notes } = await managerFor(root, { run })
  const job = await manager.create({ datasetId: manifest.id, target: 'ssh', form: { baseModel: 'org/model' } })
  const done = await waitFor(manager, job.id, ['failed', 'running'])
  assert.equal(done.state, 'failed')
  assert.match(done.error, /copy/)
  assert.match(done.error, /Permission denied/)
  assert.equal(notes[0].priority, 'high')
})

const fakeRunner = () => {
  const calls = []
  let polls = 0
  const json = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) })
  const fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', headers: options.headers || {}, body: options.body ? JSON.parse(options.body) : null })
    const { pathname, searchParams } = new URL(url)
    if (pathname === '/jobs' && options.method === 'POST') return json(200, { id: 'remote-42' })
    if (pathname === '/jobs/remote-42') {
      polls += 1
      return json(200, polls < 2
        ? { state: 'running', progress: { step: 3, total: 10, loss: 1.25 } }
        : { state: 'succeeded', progress: { step: 10, total: 10, loss: 0.5 }, adapterPath: '/srv/out/remote-42' })
    }
    if (pathname === '/jobs/remote-42/logs') return json(200, { lines: [`line after ${searchParams.get('since')}`], next: Number(searchParams.get('since')) + 1 })
    if (pathname === '/jobs/remote-42/cancel') return json(200, { ok: true })
    return json(404, { error: 'nope' })
  }
  return { fetch, calls }
}

test('http runner: POST job, poll status and logs with the bearer token, finish with the remote adapter path', async () => {
  const root = tmp()
  const runner = fakeRunner()
  const { manager, manifest } = await managerFor(root, { fetch: runner.fetch })
  const job = await manager.create({ datasetId: manifest.id, target: 'http', form: { baseModel: 'org/model' } })
  const done = await waitFor(manager, job.id, ['succeeded', 'failed'])
  assert.equal(done.state, 'succeeded', done.error)
  const post = runner.calls[0]
  assert.equal(post.url, 'https://runner.example.test/jobs')
  assert.equal(post.headers.authorization, 'Bearer runner-token-value')
  assert.match(post.body.config, /path: "train\.jsonl"/)
  assert.deepEqual(Object.keys(post.body.files).sort(), ['train.jsonl', 'val.jsonl'])
  assert.equal(post.body.files['train.jsonl'].trim().split('\n').length, 2)
  assert.equal(done.http.remoteId, 'remote-42')
  assert.equal(done.adapterPath, '/srv/out/remote-42')
  assert.equal(done.progress.loss, 0.5)
  assert.ok(done.tail.includes('line after 0'))
  assert.ok(runner.calls.every(c => c.headers.authorization === 'Bearer runner-token-value'))
  assert.ok(!JSON.stringify(await manager.get(job.id)).includes('runner-token-value'), 'the token is never stored in the job')
})

test('http runner: cancel calls the remote cancel endpoint; a bad job id from the runner fails the job', async () => {
  const root = tmp()
  const runner = fakeRunner()
  const { manager, manifest } = await managerFor(root, { fetch: runner.fetch })
  const job = await manager.create({ datasetId: manifest.id, target: 'http', form: { baseModel: 'org/model' } })
  await waitFor(manager, job.id, ['running'])
  const cancelled = await manager.cancel(job.id)
  assert.equal(cancelled.state, 'cancelled')
  assert.ok(runner.calls.some(c => c.url.endsWith('/jobs/remote-42/cancel') && c.method === 'POST'))

  const badFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ id: '../../etc' }) })
  const bad = await managerFor(tmp(), { fetch: badFetch })
  const badJob = await bad.manager.create({ datasetId: bad.manifest.id, target: 'http', form: { baseModel: 'org/model' } })
  const failed = await waitFor(bad.manager, badJob.id, ['failed', 'running'])
  assert.equal(failed.state, 'failed')
  assert.match(failed.error, /job id/)
})
