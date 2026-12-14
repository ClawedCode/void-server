// $CLAWED balance reads fail to the last known balance, never to zero: an RPC that does not answer must
// not lower a tier or revoke a feature. Only a wallet without a token account reads as 0. With no balance
// read before, a failed read is an error (503), not an empty wallet. The Solana RPC is a closed local port
// or a fake connection here: nothing outside this machine is contacted.
process.env.SOLANA_RPC_URL = 'http://127.0.0.1:9'
process.env.FEDERATION_RATE_LIMIT_MAX = '1000'

const test = require('node:test')
const assert = require('node:assert/strict')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg
const { PublicKey } = require('@solana/web3.js')
const tokenGate = require('../../server/services/federation/token-gate-service')
const { createBalanceReader, fetchClawedBalance, rpcConnection } = tokenGate
const { TOKEN_PROGRAM_ID } = require('@solana/spl-token')

const WALLET = bs58.encode(nacl.sign.keyPair().publicKey)
const API_KEY_URL = 'https://rpc.example/?api-key=SECRET123'

const T0 = Date.parse('2026-12-13T12:00:00.000Z')
const AT = new Date(T0).toISOString()

// A reader over a scripted fetch: each call takes the next answer (a number, or an Error to reject with),
// on a clock the test moves
const scripted = (answers, options = {}) => {
  const calls = []
  const logs = []
  const clock = { now: T0 }
  const reader = createBalanceReader({
    fetchBalance: async (publicKey) => {
      calls.push(publicKey)
      const answer = answers.shift()
      if (answer instanceof Error) throw answer
      return answer
    },
    ttlMs: 1000,
    failureTtlMs: 10000,
    now: () => clock.now,
    log: (line) => logs.push(line),
    ...options
  })
  return { reader, calls, logs, clock }
}
const down = () => Object.assign(new Error(`fetch failed ${API_KEY_URL}`), { code: 'ECONNREFUSED' })
const is503 = (err) => err.status === 503 && /could not be read/.test(err.message)

test('a balance read is reused and concurrent reads share one call', async () => {
  const { reader, calls } = scripted([750000])
  const [a, b] = await Promise.all([reader.read(WALLET), reader.read(WALLET)])
  assert.deepEqual(a, { balance: 750000, at: AT, stale: false })
  assert.deepEqual(b, a)
  assert.deepEqual(await reader.read(WALLET), a)
  assert.equal(calls.length, 1)
})

test('a failed read answers the last known balance, marked stale, so the tier stays', async () => {
  const { reader, calls, logs, clock } = scripted([750000, down(), down(), 800000])
  await reader.read(WALLET, { remember: true })

  clock.now += 5000 // past the reuse window: the RPC is asked again and fails
  const failed = await reader.read(WALLET)
  assert.deepEqual(failed, { balance: 750000, at: AT, stale: true })
  assert.equal(tokenGate.getTierForBalance(failed.balance), 'DISCIPLE')

  // A failed read is reused for 10 seconds, so a refused RPC is not asked on every request
  clock.now += 5000
  assert.equal((await reader.read(WALLET)).stale, true)
  assert.equal(calls.length, 2)
  clock.now += 6000
  assert.equal((await reader.read(WALLET)).stale, true)
  assert.equal(calls.length, 3)
  clock.now += 11000
  assert.deepEqual(await reader.read(WALLET), { balance: 800000, at: new Date(clock.now).toISOString(), stale: false })

  // The log names the cause, never the error's message (it can carry the RPC URL and its API key)
  assert.match(logs[0], /ECONNREFUSED/)
  assert.doesNotMatch(logs.join('\n'), /SECRET123|api-key/)
})

test('a last known balance stands in for an hour at most, then the read is an error', async () => {
  const { reader, clock } = scripted([750000, down(), down()])
  await reader.read(WALLET, { remember: true })
  clock.now += 59 * 60 * 1000
  assert.equal((await reader.read(WALLET)).stale, true)
  clock.now += 2 * 60 * 1000 // 61 minutes after the read
  await assert.rejects(reader.read(WALLET), is503)
})

test('a balance read without remember (an anonymous lookup) never becomes the last known one', async () => {
  const { reader, clock } = scripted([750000, down()])
  await reader.read(WALLET) // as GET /token-gate/check reads it
  clock.now += 5000
  await assert.rejects(reader.read(WALLET), is503)
})

test('a failed read with no last known balance is an error (503), never a 0', async () => {
  const { reader } = scripted([down()])
  await assert.rejects(reader.read(WALLET), is503)
})

test('the last known balances are bounded: the oldest wallet is forgotten first', async () => {
  const { reader, clock } = scripted([1, 2, 3, down(), down(), down()], { maxSize: 2 })
  for (const key of ['a', 'bb', 'ccc']) await reader.read(key, { remember: true })
  clock.now += 5000
  await assert.rejects(reader.read('a'), is503)
  assert.deepEqual(await reader.read('ccc'), { balance: 3, at: AT, stale: true })
  assert.equal((await reader.read('bb')).stale, true)
})

test('an address that is not a wallet is a 400, not a failed read', async () => {
  const { reader, logs } = scripted([Object.assign(new Error('Not a wallet address'), { status: 400 })])
  await assert.rejects(reader.read(WALLET, { remember: true }), (err) => err.status === 400)
  assert.deepEqual(logs, [])
})

// A fake RPC connection: getAccountInfo is all getAccount asks of it
const fakeConnection = (getAccountInfo) => ({ getAccountInfo })

test('no token account is a balance of 0; an RPC failure is not; a non-wallet address is a 400', async () => {
  assert.equal(await fetchClawedBalance(WALLET, fakeConnection(async () => null)), 0)
  // An account owned by another program is not a token account of the mint either
  const foreign = { owner: new PublicKey(bs58.encode(nacl.sign.keyPair().publicKey)), data: Buffer.alloc(165), lamports: 1, executable: false }
  assert.equal(await fetchClawedBalance(WALLET, fakeConnection(async () => foreign)), 0)
  await assert.rejects(fetchClawedBalance(WALLET, fakeConnection(async () => { throw new Error('429 Too Many Requests') })), /429/)

  const never = fakeConnection(async () => { throw new Error('the RPC must not be asked') })
  // A program address, off the Ed25519 curve, cannot own a token account
  const [offCurve] = PublicKey.findProgramAddressSync([Buffer.from('x')], TOKEN_PROGRAM_ID)
  await assert.rejects(fetchClawedBalance(offCurve.toBase58(), never), (err) => err.status === 400)
  await assert.rejects(fetchClawedBalance('not-base58-0OIl', never), (err) => err.status === 400)
})

// A local stand-in for the RPC: answers each request with `respond`, counting them
const fakeRpc = async (t, respond) => {
  const http = require('http')
  let requests = 0
  const server = http.createServer((req, res) => { requests++; respond(req, res) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  return { url: `http://127.0.0.1:${server.address().port}`, requests: () => requests }
}

test('the RPC connection does not retry a 429 and gives up on a request that hangs', async (t) => {
  const limited = await fakeRpc(t, (req, res) => { res.writeHead(429, { 'content-type': 'application/json' }); res.end('{}') })
  const started = Date.now()
  await assert.rejects(fetchClawedBalance(WALLET, rpcConnection(limited.url)))
  assert.equal(limited.requests(), 1)
  assert.ok(Date.now() - started < 400, 'no retry delay')

  const hung = await fakeRpc(t, () => {}) // never answers
  const before = Date.now()
  await assert.rejects(fetchClawedBalance(WALLET, rpcConnection(hung.url, { timeoutMs: 200 })))
  assert.ok(Date.now() - before < 3000)
})

// The real module against an RPC that refuses connections
test('with the RPC down and no earlier balance, the token gate refuses with 503, not 403', async (t) => {
  t.mock.method(console, 'log', () => {})
  const wallet = nacl.sign.keyPair()
  const address = bs58.encode(wallet.publicKey)
  await assert.rejects(tokenGate.checkAccess(address, 'federation:read_memories'), (err) => err.status === 503)

  const { challenge, message } = await tokenGate.createWalletChallenge(address, 'void-test')
  const signature = bs58.encode(nacl.sign.detached(Buffer.from(message), wallet.secretKey))
  const req = { headers: { 'x-wallet-address': address, 'x-wallet-challenge': challenge, 'x-wallet-signature': signature }, query: {}, body: {} }
  const res = { status: () => res, json: () => res }
  let nextCalled = false
  await assert.rejects(tokenGate.requireTokens('federation:read_memories')(req, res, () => { nextCalled = true }), (err) => err.status === 503)
  assert.equal(nextCalled, false)
})

test('GET /token-gate/check answers 503 when the balance cannot be read, and the relay status still answers', async (t) => {
  const http = require('http')
  const express = require('express')
  const { listen } = require('./helpers/http-server')
  const { createErrorHandler } = require('../../server/middleware/error-handler')
  const federationModule = require('../../server/services/federation/federation-service')
  require('../../server/services/core-notices').setNoticeStore({ notify: async () => {} })
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  const federation = federationModule.getFederationService()
  federationModule.stop()
  t.mock.method(federation, 'getRelayStatus', () => ({ mode: 'relay', relayEnabled: true, connected: false, peers: [], authWallet: { publicKey: WALLET, label: 'Main' }, availableWallets: [] }))

  const app = express()
  app.use(express.json())
  app.use('/api/federation', require('../../server/routes/federation'))
  app.use(createErrorHandler())
  const { port } = await listen(app, t)
  const get = (path) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: `/api/federation${path}` }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }))
    }).on('error', reject)
  })

  const check = await get(`/token-gate/check?wallet=${WALLET}`)
  assert.equal(check.status, 503)
  assert.match(check.body.error, /could not be read/)

  const relay = await get('/relay/status')
  assert.equal(relay.status, 200)
  assert.deepEqual(relay.body.discipleInfo, { balance: null, tier: null, isDisciple: false, unavailable: true })
})

test('GET /token-gate/check is rate-limited more tightly than the other federation routes', async (t) => {
  const http = require('http')
  const express = require('express')
  const { listen } = require('./helpers/http-server')
  const { BALANCE_CHECK_MAX } = require('../../server/routes/federation/rate-limits')
  for (const method of ['log', 'error']) t.mock.method(console, method, () => {})
  const app = express()
  app.use('/api/federation', require('../../server/routes/federation'))
  const { port } = await listen(app, t)
  const status = () => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/api/federation/token-gate/check?wallet=bad' }, res => { res.resume(); resolve(res.statusCode) }).on('error', reject)
  })
  // Earlier tests in this file used up part of the same window, so the limit is reached by request BALANCE_CHECK_MAX + 1
  const seen = []
  for (let i = 0; i <= BALANCE_CHECK_MAX; i++) seen.push(await status())
  assert.ok(BALANCE_CHECK_MAX < 60) // tighter than the general federation limit
  assert.equal(seen[seen.length - 1], 429)
})
