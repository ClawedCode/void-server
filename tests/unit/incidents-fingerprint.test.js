// server/lib/incidents.js: an error's fingerprint ignores what varies between occurrences (numbers,
// ids, timestamps, addresses, data-dir paths, line numbers) and changes with what identifies it.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { fingerprintError, normalizeMessage, stackFrames } = require('../../server/lib/incidents')

const REPO = '/srv/void-server'
const DATA = '/srv/void-server/data'
const opts = { repoRoot: REPO, dataDir: DATA }

const errorWith = (message, frames, name = 'Error') => {
  const err = new Error(message)
  err.name = name
  err.stack = [`${name}: ${message}`, ...frames.map(f => `    at ${f}`)].join('\n')
  return err
}

const peerFrames = (line) => [
  `PeerService.checkPeer (${REPO}/server/services/federation/peer-service.js:${line}:17)`,
  `async Promise.all (index 0)`,
  `PeerService.runHealthChecks (${REPO}/server/services/federation/peer-service.js:${line + 40}:5)`,
  `Object.<anonymous> (${REPO}/node_modules/express/lib/router/index.js:12:3)`
]

const fp = (err) => fingerprintError(err, opts).fingerprint

test('numbers, ids, timestamps, addresses and data-dir paths do not change the fingerprint', () => {
  const pairs = [
    ['Peer 42 timed out after 3000ms', 'Peer 7 timed out after 15000ms'],
    ['Job 3f2a9c1be0d47712 failed', 'Job 9b0c33e1aa21f005 failed'],
    ['Session 0x7fffa3b2 expired', 'Session 0x10c4 expired'],
    ['Memory 5d0c7c0e-1f0a-4b7e-9c1a-2a3b4c5d6e7f missing', 'Memory a1b2c3d4-0000-4000-8000-123456789abc missing'],
    ['Backup at 2026-12-10T09:00:00.000Z failed', 'Backup at 2027-01-02T23:59:59Z failed'],
    ['connect ECONNREFUSED 127.0.0.1:7687', 'connect ECONNREFUSED 10.0.0.12:7688'],
    ['fetch failed for http://localhost:4401/api/x', 'fetch failed for http://localhost:5000/api/x'],
    ['connect ECONNREFUSED [fe80::1]:443', 'connect ECONNREFUSED [2001:db8::42]:8443'],
    [`ENOENT: no such file or directory, open '${DATA}/backups/2026-12-10/neo4j.dump'`, `ENOENT: no such file or directory, open '${DATA}/chats/abc.json'`],
    ['Peer 4Nd1mYkUq8pZQ3vX9rT2sW7a timed out', 'Peer 9Zx2LmQq1pR7tY3uV5wB8c timed out'],
    ['GET http://x.test/api/a?token=1&t=2 failed', 'GET http://x.test/api/a?token=9 failed']
  ]
  for (const [a, b] of pairs) {
    assert.equal(fp(errorWith(a, peerFrames(100))), fp(errorWith(b, peerFrames(200))), `${a} vs ${b}`)
  }
})

test('line and column numbers and repo location do not change the fingerprint', () => {
  const a = errorWith('boom', peerFrames(10))
  const b = errorWith('boom', peerFrames(999))
  const elsewhere = errorWith('boom', peerFrames(10).map(f => f.replaceAll(REPO, '/home/other/void')))
  assert.equal(fp(a), fp(b))
  assert.equal(fingerprintError(elsewhere, { repoRoot: '/home/other/void', dataDir: '/home/other/void/data' }).fingerprint, fp(a))
})

test('different errors give different fingerprints', () => {
  const base = errorWith('Peer 1 timed out', peerFrames(10))
  const variants = [
    errorWith('Peer 1 refused the connection', peerFrames(10)),
    errorWith('Peer 1 timed out', peerFrames(10), 'TypeError'),
    errorWith('Peer 1 timed out', [`DhtService.refresh (${REPO}/server/services/federation/dht-service.js:10:1)`])
  ]
  const prints = new Set([base, ...variants].map(fp))
  assert.equal(prints.size, 4)
})

test('accepts strings, plain objects and non-errors', () => {
  assert.match(fp('just a string'), /^[0-9a-f]{16}$/)
  assert.equal(fp({ name: 'TypeError', message: 'x is 1' }), fp({ name: 'TypeError', message: 'x is 2' }))
  assert.match(fp(undefined), /^[0-9a-f]{16}$/)
  assert.match(fp(42), /^[0-9a-f]{16}$/)
  assert.equal(fingerprintError({ message: 'Uncaught TypeError: a is undefined' }, opts).errorClass, 'TypeError')
})

test('normalizeMessage keeps the words and replaces the variable parts', () => {
  assert.equal(
    normalizeMessage(`Peer 42 at 10.1.2.3:9000 failed at 2026-12-10T09:00:00Z reading ${DATA}/peers/x.json`, opts),
    'Peer <n> at <ip> failed at <time> reading <data>'
  )
  assert.equal(normalizeMessage('open localhost:7687 refused', opts), 'open localhost:<port> refused')
})

test('stackFrames keeps the top in-repo frames, relative and without line numbers', () => {
  const frames = stackFrames(errorWith('x', peerFrames(5)).stack, opts)
  assert.deepEqual(frames, [
    'PeerService.checkPeer server/services/federation/peer-service.js',
    'PeerService.runHealthChecks server/services/federation/peer-service.js'
  ])
  const browser = stackFrames([
    'TypeError: a is undefined',
    '    at render (http://localhost:4401/assets/index-B9x_2kQe.js?v=3:12:5)',
    '    at http://localhost:4401/node_modules/.vite/deps/react-dom.js:9:1',
    'onClick@http://localhost:4401/plugins/x/main.js:4:2',
    '    at chrome-extension://abc/content.js:1:1'
  ].join('\n'), opts)
  assert.deepEqual(browser, ['render /assets/index-<hash>.js', 'onClick /plugins/x/main.js'])
  assert.equal(stackFrames(undefined, opts).length, 0)
  assert.equal(path.isAbsolute(frames[0].split(' ')[1]), false)
})
