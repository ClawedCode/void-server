// burnWithMemo (wallet-service) re-reads the wallet RPC's network before signing: a burn quoted on one network is never
// signed after the owner switched the wallet RPC to another (ADR 0027). A local mock JSON-RPC stands in for Solana;
// nothing leaves this machine and the wallet lives in a temp data dir.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')

const MAINNET = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
const DEVNET = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
const MINT = 'ELusVXzUPHyAuPB3M7qemr2Y2KshiWnGXauK17XYpump'
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'

const mockRpc = async (t, genesis) => {
  const methods = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      const { id, method } = JSON.parse(body)
      methods.push(method)
      const answer = method === 'getGenesisHash'
        ? { result: genesis }
        : method === 'getLatestBlockhash'
          ? { result: { context: { slot: 1 }, value: { blockhash: 'GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi', lastValidBlockHeight: 100 } } }
          : { error: { code: -32002, message: 'Transaction simulation failed', data: { logs: [] } } }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ jsonrpc: '2.0', id, ...answer }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return { url: `http://127.0.0.1:${server.address().port}`, methods }
}

test('a burn is not signed when the wallet RPC is on another network than it was quoted on', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallet-burn-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  process.env.VOID_DATA_DIR = dataDir
  t.mock.method(console, 'log', () => {})
  const rpc = await mockRpc(t, DEVNET)
  const wallet = require('../../server/services/wallet/wallet-service')
  const bip39 = require('bip39')
  wallet.configure({ rpcUrl: rpc.url })
  const owner = wallet.createWallet('Test', bip39.generateMnemonic()).addresses[0].publicKey
  const signed = []
  const args = { owner, mint: MINT, amountRaw: 1000000n, decimals: 6, memo: 'void-burn:v1:test', tokenProgram: TOKEN_PROGRAM, onSigned: (tx) => signed.push(tx) }

  await assert.rejects(wallet.burnWithMemo({ ...args, genesisHash: MAINNET }), { status: 409, message: /another network/ })
  await assert.rejects(wallet.burnWithMemo({ ...args, genesisHash: undefined }), { status: 400 })
  assert.deepEqual(signed, [])
  assert.deepEqual(rpc.methods, ['getGenesisHash'])

  // On the quoted network it signs, writes the signature down, then sends (the mock refuses it in preflight)
  const result = await wallet.burnWithMemo({ ...args, genesisHash: DEVNET })
  assert.equal(signed.length, 1)
  assert.deepEqual(result, { signature: signed[0], state: 'failed' })
  assert.deepEqual(rpc.methods.slice(1), ['getGenesisHash', 'getLatestBlockhash', 'sendTransaction'])
})
