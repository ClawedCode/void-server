const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('events')
const { createPm2Service, isValidAppName } = require('../../server/services/pm2-service')

const PM2_BIN = '/fake/node_modules/pm2/bin/pm2'

// Fake child_process: records every call, never runs pm2.
const fakeRunner = () => {
  const calls = []
  return {
    calls,
    execFile: (file, args, opts, cb) => {
      calls.push({ kind: 'execFile', file, args, opts })
      cb(null, 'ok\n', '')
    },
    spawn: (file, args, opts) => {
      const child = new EventEmitter()
      child.unrefCalled = false
      child.unref = () => { child.unrefCalled = true }
      calls.push({ kind: 'spawn', file, args, opts, child })
      return child
    }
  }
}

test('isValidAppName accepts pm2 app names and rejects shell or option-like input', () => {
  for (const name of ['void-server', 'void-client', 'all', '0', 'a.b_c-d']) assert.equal(isValidAppName(name), true, name)
  for (const name of ['', '-s', '--help', 'a b', 'x;id', 'x$(id)', 'a`id`', '../x', 'a'.repeat(65), null, 42]) {
    assert.equal(isValidAppName(name), false, JSON.stringify(name))
  }
})

test('runPm2 runs node with the pm2 bin and an argument array, never a shell', async () => {
  const runner = fakeRunner()
  const pm2 = createPm2Service({ ...runner, pm2Bin: PM2_BIN })
  // eslint-disable-next-line no-restricted-syntax -- the service must ignore a caller's shell: true
  const out = await pm2.runPm2(['jlist'], { shell: true })
  assert.equal(out, 'ok\n')
  const [call] = runner.calls
  assert.equal(call.file, process.execPath)
  assert.deepEqual(call.args, [PM2_BIN, 'jlist'])
  assert.equal(call.opts.shell, false)
  assert.equal(call.opts.windowsHide, true)
})

test('runPm2 inherits the environment so it talks to the daemon in PM2_HOME', async () => {
  const runner = fakeRunner()
  const pm2 = createPm2Service({ ...runner, pm2Bin: PM2_BIN })
  await pm2.runPm2(['jlist'])
  // No env override: the child inherits process.env (including PM2_HOME set by the daemon).
  assert.equal(runner.calls[0].opts.env, undefined)
})

test('runPm2 rejects with the execFile error', async () => {
  const pm2 = createPm2Service({ execFile: (f, a, o, cb) => cb(new Error('boom')), pm2Bin: PM2_BIN })
  await assert.rejects(pm2.runPm2(['jlist']), /boom/)
})

test('falls back to a pm2 on PATH (still no shell) when the local bin is missing', async () => {
  const runner = fakeRunner()
  const pm2 = createPm2Service({ ...runner, pm2Bin: null })
  await pm2.runPm2(['jlist'])
  assert.equal(runner.calls[0].file, 'pm2')
  assert.deepEqual(runner.calls[0].args, ['jlist'])
  assert.equal(runner.calls[0].opts.shell, false)
})

test('spawnPm2 spawns node with an argument array and no shell', () => {
  const runner = fakeRunner()
  const pm2 = createPm2Service({ ...runner, pm2Bin: PM2_BIN })
  // eslint-disable-next-line no-restricted-syntax -- the service must ignore a caller's shell: true
  pm2.spawnPm2(['logs', '--raw'], { shell: true })
  const [call] = runner.calls
  assert.equal(call.file, process.execPath)
  assert.deepEqual(call.args, [PM2_BIN, 'logs', '--raw'])
  assert.equal(call.opts.shell, false)
})

test('restartApps detaches and unrefs so the restart outlives this process', () => {
  const runner = fakeRunner()
  const pm2 = createPm2Service({ ...runner, pm2Bin: PM2_BIN })
  pm2.restartApps(['void-server', 'void-client'])
  const [call] = runner.calls
  assert.equal(call.kind, 'spawn')
  assert.deepEqual(call.args, [PM2_BIN, 'restart', 'void-server', 'void-client'])
  assert.equal(call.opts.detached, true)
  assert.equal(call.opts.stdio, 'ignore')
  assert.equal(call.opts.shell, false)
  assert.equal(call.child.unrefCalled, true)
})

test('restartApps refuses invalid names and runs nothing', () => {
  const runner = fakeRunner()
  const pm2 = createPm2Service({ ...runner, pm2Bin: PM2_BIN })
  for (const names of [[], ['void-server', 'x;reboot'], ['--force'], 'void-server']) {
    assert.throws(() => pm2.restartApps(names), /Invalid PM2 app name/, JSON.stringify(names))
  }
  assert.equal(runner.calls.length, 0)
})

test('spawn errors from a detached restart are logged, not thrown', () => {
  const runner = fakeRunner()
  const pm2 = createPm2Service({ ...runner, pm2Bin: PM2_BIN })
  const child = pm2.restartApps(['void-server'])
  assert.doesNotThrow(() => child.emit('error', new Error('ENOENT')))
})
