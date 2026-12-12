// /wallet/api/wallet routes: failures answer a real status (400, 404, 409, 503) with { success: false, error },
// so the request log counts them as failures and the page shows the same message.
const { tmpDir } = require('./helpers/tmp-dir')

process.env.VOID_DATA_DIR = tmpDir('wallet-routes-')
process.env.SOLANA_RPC_URL = 'http://127.0.0.1:9' // nothing here reaches the chain; never mainnet if something did
delete process.env.JUPITER_API_KEY

const test = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const walletRoutes = require('../../server/routes/wallet')
const walletService = require('../../server/services/wallet/wallet-service')
const { errorHandler } = require('../../server/middleware/error-handler')

// The standard BIP39 test mnemonic: it holds nothing
const SEED = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'

let call = null
let server = null
test.before(async () => {
  const app = express()
  app.use(express.json())
  app.use('/wallet', walletRoutes)
  app.use(errorHandler)
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address()
  call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/wallet/api/wallet${route}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: res.status, body: await res.json() }
  }
})
test.after(() => new Promise(resolve => server.close(resolve)))
test.beforeEach((t) => {
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
})

// Read from the service: GET /groups would look up balances on the chain
const testGroup = () => walletService.getWalletGroups().find(g => g.name === 'Test')

const failure = (res, status, error) => {
  assert.equal(res.status, status, error)
  assert.deepEqual(res.body, { success: false, error })
}

test('creating a wallet: 200, then 409 when its addresses exist, 400 for an invalid phrase', async () => {
  const created = await call('POST', '/create', { name: 'Test', seedPhrase: SEED })
  assert.equal(created.status, 200)
  assert.equal(created.body.addresses.length, 1)

  failure(await call('POST', '/create', { name: 'Test', seedPhrase: SEED }), 409, 'All selected addresses already exist')
  failure(await call('POST', '/create', { name: 'Bad', seedPhrase: 'not a seed' }), 400,
    'Invalid seed phrase format. Expected 12/24 word mnemonic or base58 private key')
})

test('importing addresses that all exist answers 409', async () => {
  const group = testGroup()
  failure(await call('POST', `/${group.id}/import-addresses`, { accountIndices: [0] }), 409, 'All selected addresses already exist')
})

test('an unknown wallet, group or address answers 404', async () => {
  failure(await call('GET', '/wallet_missing/seed'), 404, 'Wallet group not found or has no seed')
  failure(await call('POST', '/wallet_missing/derive-more', {}), 404, 'Wallet not found or has no seed phrase')
  failure(await call('POST', '/wallet_missing/import-addresses', { accountIndices: [1] }), 404, 'Wallet not found or has no seed phrase')
  failure(await call('DELETE', '/wallet_missing'), 404, 'Wallet not found')
  failure(await call('PATCH', '/addr_missing/label', { label: 'x' }), 404, 'Address not found')
  failure(await call('POST', '/addr_missing/send', { recipient: '11111111111111111111111111111111', amount: 1 }), 404,
    'Wallet not found or has no seed phrase')
  failure(await call('POST', '/sign', { publicKey: 'unknown', message: 'hi' }), 404, 'Wallet not found')
  // A well-formed ritual receipt for a wallet this server does not hold: 404 like /sign, not 400
  const ritual = {
    payload: `CW2:1:abcdef12:1:1700000000:${'1'.repeat(32)}:void`,
    serverProof: '2'.repeat(88)
  }
  failure(await call('POST', '/sign-ritual', { publicKey: 'unknown', ...ritual }), 404, 'Wallet not found')
})

test('buying without a Jupiter API key answers 503', async () => {
  const res = await call('POST', '/addr_1/buy', { tokenMint: 'mint', solAmount: 0.1 })
  assert.equal(res.status, 503)
  assert.equal(res.body.success, false)
  assert.match(res.body.error, /Jupiter API key not configured/)
})

test('the found paths still answer 200', async () => {
  const group = testGroup()
  const [address] = group.addresses

  const seed = await call('GET', `/${group.id}/seed`)
  assert.equal(seed.status, 200)
  assert.equal(seed.body.seedPhrase, SEED)

  const label = await call('PATCH', `/${address.id}/label`, { label: 'Renamed' })
  assert.equal(label.status, 200)
  assert.equal(label.body.address.label, 'Renamed')

  const signed = await call('POST', '/sign', { publicKey: address.publicKey, message: 'hi' })
  assert.equal(signed.status, 200)
  assert.equal(signed.body.success, true)

  const deleted = await call('DELETE', `/${group.id}`)
  assert.equal(deleted.status, 200)
  assert.equal(deleted.body.deleted, 'Test')
})
