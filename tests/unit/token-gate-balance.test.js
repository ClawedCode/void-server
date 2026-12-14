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
const { createBalanceReader, fetchClawedBalance } = tokenGate

const WALLET = bs58.encode(nacl.sign.keyPair().publicKey)
const API_KEY_URL = 'https://rpc.example/?api-key=SECRET123'

// A reader over a scripted fetch: each call takes the next answer (a number, or an Error to reject with)
const scripted = (answers, { now = () => Date.parse('2026-12-13T12:00:00.000Z'), ttlMs = 60000 } = {}) => {
  const calls = []
  const logs = []
  const reader = createBalanceReader({
    fetchBalance: async (publicKey) => {
      calls.push(publicKey)
      const answer = answers.shift()
      if (answer instanceof Error) throw answer
      return answer
    },
    ttlMs,
    now,
    log: (line) => logs.push(line)
  })
  return { reader, calls, logs }
}

test('a balance read is reused for a minute and concurrent reads share one call', async () => {
  const { reader, calls } = scripted([750000])
  const [a, b] = await Promise.all([reader.read(WALLET), reader.read(WALLET)])
  assert.deepEqual(a, { balance: 750000, at: '2026-12-13T12:00:00.000Z', stale: false })
  assert.deepEqual(b, a)
  assert.deepEqual(await reader.read(WALLET), a)
  assert.equal(calls.length, 1)
})

test('a failed read answers the last balance read, marked stale, so the tier stays', async () => {
  let clock = Date.parse('2026-12-13T12:00:00.000Z')
  const { reader, calls, logs } = scripted([750000, Object.assign(new Error(`fetch failed ${API_KEY_URL}`), { code: 'ECONNREFUSED' }), new Error('again')], { now: () => clock, ttlMs: 1000 })
  const first = await reader.read(WALLET)
  assert.equal(tokenGate.getTierForBalance(first.balance), 'DISCIPLE')

  clock += 5000 // past the reuse window: the RPC is asked again and fails
  const failed = await reader.read(WALLET)
  assert.deepEqual(failed, { balance: 750000, at: '2026-12-13T12:00:00.000Z', stale: true })
  assert.equal(tokenGate.getTierForBalance(failed.balance), 'DISCIPLE')

  // A failed read is not reused: the next call asks the RPC again
  await reader.read(WALLET)
  assert.equal(calls.length, 3)

  // The log names the cause, never the error's message (it can carry the RPC URL and its API key)
  assert.match(logs[0], /ECONNREFUSED/)
  assert.doesNotMatch(logs.join('\n'), /SECRET123|api-key/)
})

test('a failed read with no earlier balance is an error (503), never a 0', async () => {
  const { reader } = scripted([new Error('rpc down')])
  await assert.rejects(reader.read(WALLET), (err) => err.status === 503 && /could not be read/.test(err.message))
})

test('the last balances kept are bounded: the oldest wallet is forgotten first', async () => {
  let up = true
  const reader = createBalanceReader({
    fetchBalance: async (key) => { if (!up) throw new Error('down'); return key.length },
    maxSize: 2,
    ttlMs: 0,
    now: () => Date.parse('2026-12-13T12:00:00.000Z'),
    log: () => {}
  })
  for (const key of ['a', 'bb', 'ccc']) await reader.read(key)
  up = false
  await assert.rejects(reader.read('a'), (err) => err.status === 503)
  assert.deepEqual(await reader.read('ccc'), { balance: 3, at: '2026-12-13T12:00:00.000Z', stale: true })
  assert.equal((await reader.read('bb')).stale, true)
})

// A fake RPC connection: getAccountInfo is all getAccount asks of it
const fakeConnection = (getAccountInfo) => ({ getAccountInfo })

test('no token account is a balance of 0; an RPC failure is not', async () => {
  assert.equal(await fetchClawedBalance(WALLET, fakeConnection(async () => null)), 0)
  // An account owned by another program is not a token account of the mint either
  const foreign = { owner: new PublicKey(bs58.encode(nacl.sign.keyPair().publicKey)), data: Buffer.alloc(165), lamports: 1, executable: false }
  assert.equal(await fetchClawedBalance(WALLET, fakeConnection(async () => foreign)), 0)
  await assert.rejects(fetchClawedBalance(WALLET, fakeConnection(async () => { throw new Error('429 Too Many Requests') })), /429/)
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
