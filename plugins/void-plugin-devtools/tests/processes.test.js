// Processes: ps runs with fixed arguments through an injected runner, only the server user's processes are
// listed, the server, its PM2 daemon, its parent and its children are marked, and kill refuses hostile pids,
// protected processes, other users' processes and processes that changed since the list was loaded.
// Nothing here signals a real process: kill is a fake.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createProcesses, parsePid, parsePsStats, parsePsArgs } = require('../server/processes')

const SELF = { pid: 500, ppid: 400, uid: 501, daemonPid: 400 }

// ps -A -ww -o pid=,ppid=,uid=,pcpu=,pmem=,etime=,comm= and ps -A -ww -o pid=,args=
const STATS = [
  '    1     0     0   0.0  0.1 10-01:02:03 /sbin/launchd',
  '  400     1   501   0.1  0.5    02:00:00 PM2 v6.0.0: God Daemon (~/.pm2)',
  '  500   400   501   3.5  2.0       10:00 node',
  '  510   500   501  50.0  1.0       00:05 /usr/local/bin/ffmpeg',
  '  511   510   501   0.0  0.0       00:01 sleep',
  '  600     1   501   0.0  0.0       01:00 /Applications/Some App.app/Contents/MacOS/Some App',
  '  700     1     0   0.0  0.0       01:00 sshd'
].join('\n')
const ARGS = [
  '    1 /sbin/launchd',
  '  400 PM2 v6.0.0: God Daemon (~/.pm2)',
  '  500 node /srv/void/server/index.js',
  `  510 ffmpeg -i in.mp4 ${'x'.repeat(400)}`,
  '  511 sleep 100',
  '  600 /Applications/Some App.app/Contents/MacOS/Some App --flag',
  '  700 sshd: me@ttys001'
].join('\n')

const fakeRun = (over = {}) => {
  const calls = []
  const run = async (program, args) => {
    calls.push([program, ...args])
    if (over.fail) return { code: 'ENOENT', stdout: '', stderr: '' }
    const fields = args[args.indexOf('-o') + 1]
    return { code: 0, stdout: fields.includes('args=') ? (over.args ?? ARGS) : (over.stats ?? STATS), stderr: '' }
  }
  return { run, calls }
}

const make = (over = {}) => {
  const { run, calls } = fakeRun(over)
  const kills = []
  const alive = new Set(over.alive || [])
  const kill = (pid, signal) => {
    kills.push([pid, signal])
    if (signal === 0 && !alive.has(pid)) throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
    if (over.killError && signal !== 0) throw Object.assign(new Error('nope'), { code: over.killError })
  }
  const processes = createProcesses({ run, kill, self: over.self || SELF, waitMs: 0 })
  return { processes, calls, kills }
}

test('parsePid accepts plain positive integers only', () => {
  assert.equal(parsePid(42), 42)
  assert.equal(parsePid('42'), 42)
  for (const hostile of [-1, '-1', 0, '0', 1.5, '1.5', '1e3', ' 42', '42 ', '42abc', '0x2a', '+42', '−1', NaN, Infinity, null, undefined, {}, [42], '99999999999', 2 ** 40, '-9 1']) {
    assert.equal(parsePid(hostile), null, `refuses ${JSON.stringify(hostile)}`)
  }
})

test('ps output parses, command names with spaces included', () => {
  const stats = parsePsStats(STATS)
  assert.equal(stats.length, 7)
  assert.deepEqual(stats[1], { pid: 400, ppid: 1, uid: 501, cpu: 0.1, mem: 0.5, elapsed: '02:00:00', comm: 'PM2 v6.0.0: God Daemon (~/.pm2)' })
  assert.equal(stats[5].comm, '/Applications/Some App.app/Contents/MacOS/Some App')
  const args = parsePsArgs(`${ARGS}\n  999\n`)
  assert.equal(args.get(600), '/Applications/Some App.app/Contents/MacOS/Some App --flag')
  assert.equal(args.get(999), '')
  assert.deepEqual(parsePsStats('garbage\n\n  12 x'), [])
})

test('list runs ps with fixed arguments and keeps only the server user processes, marked', async () => {
  const { processes, calls } = make()
  const { processes: list, self } = await processes.list()
  assert.deepEqual(calls, [
    ['ps', '-A', '-ww', '-o', 'pid=,ppid=,uid=,pcpu=,pmem=,etime=,comm='],
    ['ps', '-A', '-ww', '-o', 'pid=,args=']
  ])
  assert.deepEqual(list.map(p => p.pid), [400, 500, 510, 511, 600])
  const byPid = Object.fromEntries(list.map(p => [p.pid, p]))
  assert.equal(byPid[500].role, 'server')
  assert.equal(byPid[500].protected, true)
  assert.equal(byPid[400].role, 'pm2-daemon')
  assert.equal(byPid[400].name, 'PM2 v6.0.0: God Daemon (~/.pm2)')
  assert.equal(byPid[400].protected, true)
  assert.equal(byPid[510].role, 'server-child')
  assert.equal(byPid[510].protected, false)
  assert.equal(byPid[511].role, 'server-child')
  assert.equal(byPid[600].role, null)
  assert.equal(byPid[600].name, 'Some App')
  assert.equal(byPid[510].name, 'ffmpeg')
  assert.equal(byPid[510].command.length, 300)
  assert.equal(byPid[510].commandTruncated, true)
  assert.equal(self.pid, 500)
})

test('list explains when ps is missing or the platform has no user ids', async () => {
  await assert.rejects(make({ fail: true }).processes.list(), err => err.status === 503 && /ps/.test(err.message))
  await assert.rejects(make({ self: { ...SELF, uid: null } }).processes.list(), err => err.status === 501)
})

test('kill refuses hostile pids and signals without signalling anything', async () => {
  const { processes, kills } = make()
  for (const pid of ['-1', -1, 0, '0', '1e3', '510; rm -rf /', '-510', 1.5]) {
    await assert.rejects(processes.kill({ pid, signal: 'SIGTERM' }), err => err.status === 400, String(pid))
  }
  for (const signal of ['SIGHUP', 'SIGSTOP', 9, '-9', 'KILL', undefined]) {
    await assert.rejects(processes.kill({ pid: 510, signal }), err => err.status === 400, String(signal))
  }
  assert.deepEqual(kills, [])
})

test('kill never touches pid 1, the server, its parent or its PM2 daemon', async () => {
  const { processes, kills } = make()
  for (const pid of [1, 500, 400]) {
    await assert.rejects(processes.kill({ pid, signal: 'SIGKILL' }), err => err.status === 403, String(pid))
  }
  const daemonApart = make({ self: { ...SELF, daemonPid: 450, ppid: 400 } })
  await assert.rejects(daemonApart.processes.kill({ pid: 450, signal: 'SIGTERM' }), err => err.status === 403)
  await assert.rejects(daemonApart.processes.kill({ pid: 400, signal: 'SIGTERM' }), err => err.status === 403)
  assert.deepEqual(kills, [])
  assert.deepEqual(daemonApart.kills, [])
})

test('kill refuses processes of other users or that no longer exist', async () => {
  const { processes, kills } = make()
  await assert.rejects(processes.kill({ pid: 700, signal: 'SIGTERM' }), err => err.status === 404)
  await assert.rejects(processes.kill({ pid: 12345, signal: 'SIGTERM' }), err => err.status === 404)
  assert.deepEqual(kills, [])
})

test('kill is disabled while the server runs as root', async () => {
  const { processes, kills } = make({ self: { ...SELF, uid: 0 } })
  await assert.rejects(processes.kill({ pid: 510, signal: 'SIGTERM' }), err => err.status === 403 && /root/.test(err.message))
  assert.deepEqual(kills, [])
})

test('kill refuses when the command line changed since the list was loaded', async () => {
  const { processes, kills } = make()
  await assert.rejects(processes.kill({ pid: 511, signal: 'SIGTERM', expectedCommand: 'sleep 5' }), err => err.status === 409)
  assert.deepEqual(kills, [])
})

test('kill sends SIGTERM, then reports whether the process is still alive for an optional SIGKILL', async () => {
  const gone = make()
  const result = await gone.processes.kill({ pid: 511, signal: 'SIGTERM', expectedCommand: 'sleep 100' })
  assert.deepEqual(result, { pid: 511, signal: 'SIGTERM', name: 'sleep', alive: false })
  assert.deepEqual(gone.kills, [[511, 'SIGTERM'], [511, 0]])

  const stubborn = make({ alive: [510] })
  const first = await stubborn.processes.kill({ pid: '510', signal: 'SIGTERM' })
  assert.equal(first.alive, true)
  const second = await stubborn.processes.kill({ pid: 510, signal: 'SIGKILL' })
  assert.equal(second.signal, 'SIGKILL')
  assert.deepEqual(stubborn.kills.filter(([, s]) => s !== 0), [[510, 'SIGTERM'], [510, 'SIGKILL']])
})

test('kill turns a refused signal into a status', async () => {
  await assert.rejects(make({ killError: 'EPERM' }).processes.kill({ pid: 510, signal: 'SIGTERM' }), err => err.status === 403)
  await assert.rejects(make({ killError: 'ESRCH' }).processes.kill({ pid: 510, signal: 'SIGTERM' }), err => err.status === 404)
})
