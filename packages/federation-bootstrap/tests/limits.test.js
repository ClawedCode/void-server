// The limits that keep a public bootstrap node from being used against itself or against others: the
// rate limiter's table (bounded, pruned without scans) and the address check made when a request's
// connection is opened (a public-looking name that resolves to a private address is refused). DNS is
// mocked: nothing outside this machine is contacted.
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const dns = require('node:dns')
const http = require('node:http')
const fb = require('..')

test('the rate limiter counts per address within a window and starts again in the next', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 })
  const limiter = fb.createRateLimiter({ windowMs: 1000, max: 2 })
  assert.deepEqual([limiter.allow('a'), limiter.allow('a'), limiter.allow('a'), limiter.allow('b')], [true, true, false, true])
  t.mock.timers.tick(1000)
  assert.equal(limiter.allow('a'), true)
})

test('the rate limiter drops expired windows as it goes and never tracks more than maxEntries addresses', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 })
  const limiter = fb.createRateLimiter({ windowMs: 1000, max: 1, maxEntries: 3 })
  for (const address of ['a', 'b', 'c']) limiter.allow(address)
  assert.equal(limiter.allow('a'), false)
  assert.equal(limiter.size, 3)

  // A fourth address takes the oldest one's place: the table stays at the cap
  assert.equal(limiter.allow('d'), true)
  assert.equal(limiter.size, 3)
  assert.equal(limiter.allow('a'), true, 'the evicted address starts a new window')
  assert.equal(limiter.size, 3)

  // Once their windows are over, entries go on the next call, whoever makes it
  t.mock.timers.tick(1000)
  assert.equal(limiter.allow('e'), true)
  assert.equal(limiter.size, 1)
})

test('the rate limiter does not walk the whole table on each call', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 })
  const limiter = fb.createRateLimiter({ windowMs: 60000, max: 1, maxEntries: 10000 })
  for (let i = 0; i < 10000; i++) limiter.allow(`old-${i}`)

  // Count the entries the limiter steps through while 1000 new addresses arrive at a full table
  let steps = 0
  const entries = Map.prototype[Symbol.iterator]
  Map.prototype[Symbol.iterator] = function () {
    const iterator = entries.call(this)
    return { next: () => { steps++; return iterator.next() }, return: (value) => ({ done: true, value }), [Symbol.iterator]() { return this } }
  }
  for (let i = 0; i < 1000; i++) limiter.allow(`new-${i}`)
  Map.prototype[Symbol.iterator] = entries

  assert.equal(limiter.size, 10000)
  assert.ok(steps <= 1000, `${steps} entries visited for 1000 calls`)
})

// dns.lookup answering every name with `addresses`, recording the names asked for
const mockDns = (t, addresses) => {
  const asked = []
  t.mock.method(dns, 'lookup', (hostname, options, callback) => {
    asked.push(hostname)
    callback(null, addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 })))
  })
  return asked
}

const lookup = (hostname, options) => new Promise((resolve, reject) => {
  fb.publicOnlyLookup(hostname, options, (err, ...answer) => (err ? reject(err) : resolve(answer)))
})

test('a name is refused when any address it resolves to is not public', async (t) => {
  for (const addresses of [['169.254.169.254'], ['127.0.0.1'], ['10.1.2.3'], ['::1'], ['::ffff:192.168.0.1'], ['93.184.215.14', '192.168.1.1']]) {
    t.mock.restoreAll()
    mockDns(t, addresses)
    await assert.rejects(lookup('169.254.169.254.nip.io', { all: true }), { code: 'ENOTPUBLIC', message: /resolves to a non-public address/ }, addresses.join(', '))
  }

  t.mock.restoreAll()
  mockDns(t, ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'])
  assert.deepEqual(await lookup('peer.example', { all: true }), [[{ address: '93.184.215.14', family: 4 }, { address: '2606:2800:21f:cb07:6820:80da:af6b:8b2c', family: 6 }]])
  assert.deepEqual(await lookup('peer.example', {}), ['93.184.215.14', 4])
})

test('a request to a name that resolves to a private address is refused at the connection, before anything is sent', async (t) => {
  const received = []
  const server = http.createServer((req, res) => { received.push(req.url); res.end('{}') })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address()

  // The endpoint passes the written-form check (a dotted public-looking name)...
  const endpoint = `http://169.254.169.254.nip.io:${port}`
  const target = fb.validateEndpoint(endpoint)
  assert.deepEqual(target, { ok: true, origin: endpoint, allowPrivate: false })

  // ...and the name resolves to this machine: the connection is refused, the server sees nothing
  const asked = mockDns(t, ['127.0.0.1'])
  const answer = await fb.requestChecked(target, '/api/federation/manifest', { timeout: 2000 })
  assert.equal(answer.ok, false)
  assert.equal(answer.status, 0)
  assert.match(answer.error, /^Request refused: 169\.254\.169\.254\.nip\.io resolves to a non-public address \(127\.0\.0\.1\)$/)
  assert.deepEqual(asked, ['169.254.169.254.nip.io'])
  assert.deepEqual(received, [])
})

test('a private host the operator allowed is not held to public addresses', () => {
  assert.deepEqual(fb.validateEndpoint('http://nas.lan:4420', { allowlist: ['nas.lan'] }), { ok: true, origin: 'http://nas.lan:4420', allowPrivate: true })
  assert.deepEqual(fb.validateEndpoint('http://peer.example', { allowPrivate: true }), { ok: true, origin: 'http://peer.example', allowPrivate: true })
  assert.deepEqual(fb.validateEndpoint('https://peer.example'), { ok: true, origin: 'https://peer.example', allowPrivate: false })
})
