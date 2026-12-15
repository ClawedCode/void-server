// Record burns against a real local Solana cluster (ADR 0027): a wallet on this server burns a test mint for a record
// through wallet-service, and the burn service finds and verifies the finalized transaction from the chain. Nothing
// here touches devnet or mainnet: it starts its own solana-test-validator in a temp ledger on 127.0.0.1. Opt in with
// VOID_TEST_SOLANA_VALIDATOR=1 (it takes about half a minute); skipped without it or without solana-test-validator.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const net = require('net')
const { spawn, execFileSync } = require('child_process')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'record-burns-validator-'))
// Wallets are written under the data dir: never the checkout's
process.env.VOID_DATA_DIR = path.join(tmp, 'data')

const hasValidator = () => {
  try {
    execFileSync('solana-test-validator', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const skip = process.env.VOID_TEST_SOLANA_VALIDATOR !== '1'
  ? 'set VOID_TEST_SOLANA_VALIDATOR=1 to run against a local solana-test-validator'
  : hasValidator() ? false : 'solana-test-validator not found'

const portFree = (port) => new Promise((resolve) => {
  const server = net.createServer()
  server.once('error', () => resolve(false))
  server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
})
// Four free ports in a row: RPC, its websocket (RPC + 1, where web3.js confirms), the faucet and gossip
const freeBlock = async () => {
  for (let tries = 0; tries < 50; tries++) {
    const base = 41000 + Math.floor(Math.random() * 8000)
    if ((await Promise.all([0, 1, 2, 3].map((i) => portFree(base + i)))).every(Boolean)) return base
  }
  throw new Error('No free ports for the validator')
}

const until = async (check, { timeoutMs, everyMs = 500, what }) => {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await check().catch(() => null)
    if (value) return value
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, everyMs))
  }
}

test('a burn sent by the wallet is found on chain and verified; the weight counts it', { skip, timeout: 180000 }, async (t) => {
  const { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } = require('@solana/web3.js')
  const { createMint, getOrCreateAssociatedTokenAccount, mintTo, getAccount } = require('@solana/spl-token')
  const bip39 = require('bip39')
  const walletService = require('../../server/services/wallet/wallet-service')
  const { rpcConnection } = require('../../server/services/federation/token-gate-service')
  const { createRecordBurns } = require('../../server/services/federation/records/record-burns')
  const { CID, fakeStore } = require('./helpers/burn-fixtures')

  const rpcPort = await freeBlock()
  const faucetPort = rpcPort + 2
  const gossipPort = rpcPort + 3
  const low = rpcPort + 10
  const validator = spawn('solana-test-validator', [
    '--ledger', path.join(tmp, 'ledger'), '--reset', '--quiet', '--bind-address', '127.0.0.1',
    '--rpc-port', String(rpcPort), '--faucet-port', String(faucetPort), '--gossip-port', String(gossipPort),
    '--dynamic-port-range', `${low}-${low + 50}`
  ], { stdio: 'ignore' })
  t.after(() => {
    validator.kill('SIGTERM')
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  const url = `http://127.0.0.1:${rpcPort}`
  const connection = new Connection(url, 'confirmed')
  await until(async () => (await connection.getSlot()) > 0, { timeoutMs: 90000, what: 'the validator' })

  // A wallet on this server, funded, holding 5000 of a fresh 6-decimal test mint
  walletService.configure({ rpcUrl: url })
  const owner = walletService.createWallet('burn test', bip39.generateMnemonic()).addresses[0].publicKey
  const ownerKey = new PublicKey(owner)
  await connection.confirmTransaction(await connection.requestAirdrop(ownerKey, 2 * LAMPORTS_PER_SOL), 'confirmed')
  const payer = Keypair.generate()
  await connection.confirmTransaction(await connection.requestAirdrop(payer.publicKey, 2 * LAMPORTS_PER_SOL), 'confirmed')
  const mint = await createMint(connection, payer, payer.publicKey, null, 6)
  const account = await getOrCreateAssociatedTokenAccount(connection, payer, mint, ownerKey)
  await mintTo(connection, payer, mint, account.address, payer, 5000000000n)

  const burns = createRecordBurns({
    store: fakeStore([{ cid: CID, kind: 'publish', author: owner }]),
    rpc: {
      getGenesisHash: () => rpcConnection(url).getGenesisHash(),
      getParsedTransaction: (sig, options) => rpcConnection(url).getParsedTransaction(sig, options),
      getSignaturesForAddress: (address, options, commitment) => rpcConnection(url).getSignaturesForAddress(new PublicKey(address), options, commitment)
    },
    wallet: {
      holds: (address) => address === owner,
      available: () => null,
      burnContext: walletService.burnContext,
      burnWithMemo: walletService.burnWithMemo
    },
    dir: path.join(tmp, 'records'),
    file: path.join(tmp, 'record-burns.json'),
    log: () => {}
  })
  await burns.updateSettings({ burning: true, network: 'localnet', mint: mint.toBase58() })

  const quote = await burns.quote(CID, { amount: '1234.5' })
  assert.equal(quote.network, 'localnet')
  assert.equal(quote.wallet, owner)
  assert.equal(quote.balance, 5000)
  const result = await burns.burn(CID, { quoteId: quote.id, confirm: { amount: quote.amount, mint: quote.mint, wallet: quote.wallet, network: quote.network } })
  assert.equal(result.sent, 'confirmed')
  assert.equal(Number((await getAccount(connection, account.address)).amount), 5000000000 - 1234500000)

  // Finalized a few seconds later; then the proof verifies from the chain
  await until(async () => (await burns.verifyPending()).verified === 1, { timeoutMs: 90000, everyMs: 2000, what: 'finalization' })
  const weight = await burns.getBurnWeight(CID)
  assert.equal(weight.verified, true)
  assert.equal(weight.amount, 1234.5)
  assert.deepEqual(weight.txs, [result.tx])
  assert.equal(weight.meetsMinimum, true)

  // A fresh server that knows nothing of the burn finds it by reading the author's signatures
  const fresh = createRecordBurns({
    store: fakeStore([{ cid: CID, kind: 'publish', author: owner, origin: 'peer:x' }]),
    rpc: {
      getGenesisHash: () => rpcConnection(url).getGenesisHash(),
      getParsedTransaction: (sig, options) => rpcConnection(url).getParsedTransaction(sig, options),
      getSignaturesForAddress: (address, options, commitment) => rpcConnection(url).getSignaturesForAddress(new PublicKey(address), options, commitment)
    },
    wallet: { holds: () => false, available: () => null },
    dir: path.join(tmp, 'records-fresh'),
    file: path.join(tmp, 'record-burns-fresh.json'),
    log: () => {}
  })
  await fresh.updateSettings({ network: 'localnet', mint: mint.toBase58() })
  assert.equal((await fresh.discover(owner)).found, 1)
  assert.equal((await fresh.getBurnWeight(CID)).amount, 1234.5)
})
