// Record burns service (ADR 0027): off by default, quote then confirm, the ledger written before sending, verification
// against a mocked RPC, chain scans and the burn weight governance reads. No real RPC, wallet or chain.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createRecordBurns, DEFAULTS } = require('../../server/services/federation/records/record-burns')
const { NETWORKS } = require('../../server/services/federation/records/record-burn-format')
const { AUTHOR, OTHER, MINT, CID, CID2, TX, TX2, sigOf, burnIx, memoIx, parsedTx, fakeStore } = require('./helpers/burn-fixtures')

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'

// A burn service over a temp dir. `chain` maps a signature to its parsed transaction (null: not found); rpc.calls
// counts what was asked. The wallet holds AUTHOR with `balance` raw units on mainnet.
const setup = (t, { records = [{ cid: CID, kind: 'publish', author: AUTHOR }, { cid: CID2, kind: 'patch', author: OTHER, origin: 'peer:x' }], genesis = NETWORKS['mainnet-beta'], balance = 5000000000n, walletMissing = null } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-burns-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const chain = new Map()
  const calls = { parsed: 0, signatures: [], burnContext: 0, burnWithMemo: [], fetched: [] }
  const rpc = {
    getGenesisHash: async () => genesis,
    getParsedTransaction: async (sig) => {
      calls.parsed++
      calls.fetched.push(sig)
      const value = chain.get(sig)
      if (value instanceof Error) throw value
      return value ?? null
    },
    // The author's history, newest first, paged as the RPC pages it: after `before`, down to (not including) `until`
    signatures: [],
    getSignaturesForAddress: async (address, options, commitment) => {
      calls.signatures.push({ address, options, commitment })
      const list = rpc.signatures
      const from = options.before ? list.findIndex((s) => s.signature === options.before) + 1 : 0
      const stop = options.until ? list.findIndex((s) => s.signature === options.until) : -1
      return list.slice(from, stop === -1 ? undefined : stop).slice(0, options.limit)
    }
  }
  const wallet = {
    holds: (address) => address === AUTHOR,
    available: () => walletMissing,
    walletGenesis: genesis,
    burnContext: async ({ owner, mint }) => {
      calls.burnContext++
      return { genesisHash: wallet.walletGenesis, tokenProgram: TOKEN_PROGRAM, decimals: 6, balanceRaw: owner === AUTHOR && mint === MINT ? balance : 0n }
    },
    sendState: 'confirmed',
    burnWithMemo: async (args) => {
      calls.burnWithMemo.push(args)
      await args.onSigned(TX)
      // The signature is on disk before anything is sent
      calls.ledgerAtSend = fs.readFileSync(path.join(dir, 'records', 'burns.jsonl'), 'utf8')
      wallet.afterSend?.()
      return { signature: TX, state: wallet.sendState }
    }
  }
  let clock = Date.parse('2026-12-13T00:00:00.000Z')
  const logs = []
  const store = fakeStore(records)
  const make = () => createRecordBurns({
    store,
    rpc,
    wallet,
    dir: path.join(dir, 'records'),
    file: path.join(dir, 'record-burns.json'),
    now: () => new Date(clock),
    log: (line) => logs.push(line)
  })
  return { burns: make(), make, chain, rpc, wallet, store, calls, dir, logs, advance: (ms) => { clock += ms } }
}

const confirmOf = (quote) => ({ amount: quote.amount, mint: quote.mint, wallet: quote.wallet, network: quote.network })

test('burning ships off: no quote and no wallet read until the owner turns it on', async (t) => {
  const { burns, calls } = setup(t)
  const settings = await burns.getSettings()
  assert.equal(settings.burning, false)
  assert.equal(settings.verify, true)
  assert.equal(settings.network, 'mainnet-beta')
  assert.equal(settings.mint, MINT)
  assert.deepEqual(settings.amounts, DEFAULTS.amounts)
  await assert.rejects(burns.quote(CID), { status: 409, message: /Burning is off/ })
  await assert.rejects(burns.burn(CID, { quoteId: 'x', confirm: {} }), { status: 409 })
  assert.equal(calls.burnContext, 0)
  assert.equal(calls.burnWithMemo.length, 0)
})

test('a quote names the exact amount, mint, wallet, network and memo, and reads the balance', async (t) => {
  const { burns } = setup(t)
  await burns.updateSettings({ burning: true })
  const quote = await burns.quote(CID)
  assert.equal(quote.amount, '1000')
  assert.equal(quote.amountRaw, '1000000000')
  assert.equal(quote.mint, MINT)
  assert.equal(quote.wallet, AUTHOR)
  assert.equal(quote.network, 'mainnet-beta')
  assert.equal(quote.memo, `void-burn:v1:${CID}`)
  assert.equal(quote.balance, 5000)
  assert.equal(quote.balanceAfter, 4000)
  assert.equal(quote.tokenProgram, undefined)
  assert.match(quote.id, /^[0-9a-f]{32}$/)
  assert.equal((await burns.quote(CID, { amount: '2500.5' })).amountRaw, '2500500000')
})

test('a quote is refused for a record this server did not sign, another network, a short balance or a small amount', async (t) => {
  const { burns, wallet } = setup(t, { balance: 999000000n })
  await burns.updateSettings({ burning: true })
  await assert.rejects(burns.quote(CID2), { status: 409, message: /signed by a wallet on this server/ })
  await assert.rejects(burns.quote('bafkreiaaaa'), { status: 400 })
  await assert.rejects(burns.quote('bafkreibnoelefnzgwbcacyt4vh52ymxvzbjq7mmqhtcnwarfq4lzegsiqe'), { status: 404 })
  await assert.rejects(burns.quote(CID), { status: 409, message: /holds 999, less than the 1000/ })
  await assert.rejects(burns.quote(CID, { amount: '10' }), { status: 400, message: /at least 1000/ })
  await assert.rejects(burns.quote(CID, { amount: '1000.0000001' }), { status: 400, message: /decimal places/ })
  await assert.rejects(burns.quote(CID, { amount: '200000000' }), { status: 400, message: /at most/ })
  await assert.rejects(burns.quote(CID, { amount: -5 }), { status: 400 })
  wallet.walletGenesis = NETWORKS.devnet
  await assert.rejects(burns.quote(CID, { amount: '1000' }), { status: 409, message: /on devnet, but burns count on mainnet-beta/ })
})

test('a quote is refused while the wallet feature is off', async (t) => {
  const { burns, calls } = setup(t, { walletMissing: 'The wallet feature is off, so nothing can be burned.' })
  await burns.updateSettings({ burning: true })
  await assert.rejects(burns.quote(CID), { status: 409, message: /wallet feature is off/ })
  assert.equal(calls.burnContext, 0)
})

test('a burn needs the exact confirmation, spends its quote, and writes the signature before sending', async (t) => {
  const { burns, calls, chain } = setup(t)
  await burns.updateSettings({ burning: true })
  const wrong = await burns.quote(CID)
  await assert.rejects(burns.burn(CID, { quoteId: wrong.id, confirm: { ...confirmOf(wrong), amount: '10000' } }), { status: 400, message: /does not match/ })
  // The mismatched attempt spent that quote
  await assert.rejects(burns.burn(CID, { quoteId: wrong.id, confirm: confirmOf(wrong) }), { status: 409, message: /expired or was already used/ })
  const quote = await burns.quote(CID)
  await assert.rejects(burns.burn(CID2, { quoteId: quote.id, confirm: confirmOf(quote) }), { status: 409 })
  const other = await burns.quote(CID)
  assert.equal(calls.burnWithMemo.length, 0)

  const result = await burns.burn(CID, { quoteId: other.id, confirm: confirmOf(other) })
  assert.equal(calls.burnWithMemo.length, 1)
  const sent = calls.burnWithMemo[0]
  assert.equal(sent.owner, AUTHOR)
  assert.equal(sent.mint, MINT)
  assert.equal(sent.amountRaw, 1000000000n)
  assert.equal(sent.memo, `void-burn:v1:${CID}`)
  assert.match(calls.ledgerAtSend, /"event":"signed"/)
  assert.equal(result.tx, TX)
  assert.equal(result.sent, 'confirmed')
  assert.equal(result.state, 'pending') // not finalized yet
  assert.equal(result.explorerUrl, `https://solscan.io/tx/${TX}`)
  await assert.rejects(burns.burn(CID, { quoteId: other.id, confirm: confirmOf(other) }), { status: 409 })

  assert.deepEqual((await burns.getBurnWeight(CID)).pending, [TX])
  chain.set(TX, parsedTx())
  assert.deepEqual(await burns.verifyPending(), { verified: 1 })
  const weight = await burns.getBurnWeight(CID)
  assert.equal(weight.verified, true)
  assert.equal(weight.amount, 1000)
  assert.deepEqual(weight.txs, [TX])
  assert.equal(weight.minimum, 1000)
  assert.equal(weight.meetsMinimum, true)
})

test('a burn the network refused before it landed is written down as failed and weighs nothing', async (t) => {
  const { burns, wallet } = setup(t)
  await burns.updateSettings({ burning: true })
  wallet.sendState = 'failed'
  const quote = await burns.quote(CID)
  const result = await burns.burn(CID, { quoteId: quote.id, confirm: confirmOf(quote) })
  assert.equal(result.state, 'failed')
  const { weight, proofs } = await burns.recordBurns(CID)
  assert.equal(weight.verified, false)
  assert.equal(proofs[0].state, 'failed')
})

test('changing the settings voids every open quote', async (t) => {
  const { burns } = setup(t)
  await burns.updateSettings({ burning: true })
  const quote = await burns.quote(CID)
  await burns.updateSettings({ amounts: { publish: '2000' } })
  await assert.rejects(burns.burn(CID, { quoteId: quote.id, confirm: confirmOf(quote) }), { status: 409 })
})

test('a proof the owner names is verified on chain; a wrong one is rejected for good', async (t) => {
  const { burns, chain, calls } = setup(t)
  await assert.rejects(burns.addProof(CID, 'not a signature'), { status: 400 })
  chain.set(TX, parsedTx())
  chain.set(TX2, parsedTx({ instructions: [burnIx(), memoIx(`void-burn:v1:${CID2}`)] }))
  assert.equal((await burns.addProof(CID, TX)).state, 'verified')
  const rejected = await burns.addProof(CID, TX2)
  assert.equal(rejected.state, 'rejected')
  assert.equal(rejected.error, 'the memo names another record')
  const before = calls.parsed
  await burns.verifyPending()
  await burns.addProof(CID, TX2)
  assert.equal(calls.parsed, before) // final states are never asked again
  const weight = await burns.getBurnWeight(CID)
  assert.equal(weight.amount, 1000)
  assert.deepEqual(weight.txs, [TX])
})

test('a burn by another wallet than the record author does not count, even with the right memo', async (t) => {
  const { burns, chain } = setup(t)
  chain.set(TX, parsedTx({ instructions: [burnIx({ authority: OTHER }), memoIx(`void-burn:v1:${CID}`)], signers: [OTHER] }))
  assert.equal((await burns.addProof(CID, TX)).state, 'rejected')
  assert.equal((await burns.getBurnWeight(CID)).verified, false)
})

test('nothing is verified against an RPC on another network, and an unreadable RPC leaves a proof pending', async (t) => {
  const devnet = setup(t, { genesis: NETWORKS.devnet })
  devnet.chain.set(TX, parsedTx())
  const proof = await devnet.burns.addProof(CID, TX)
  assert.equal(proof.state, 'pending')
  assert.match(proof.error, /on devnet, but burns count on mainnet-beta/)
  assert.equal(devnet.calls.parsed, 0)

  const down = setup(t)
  down.chain.set(TX, Object.assign(new Error('fetch failed https://rpc.example/?api-key=SECRET'), { code: 'ECONNREFUSED' }))
  assert.equal((await down.burns.addProof(CID, TX)).state, 'pending')
  assert.ok(down.logs.every((line) => !line.includes('SECRET')))
})

test('a transaction never found lapses after a day; until then it stays pending', async (t) => {
  const { burns, advance } = setup(t)
  assert.equal((await burns.addProof(CID, TX)).state, 'pending')
  advance(23 * 60 * 60 * 1000)
  assert.deepEqual(await burns.verifyPending(), { pending: 1 })
  advance(2 * 60 * 60 * 1000)
  assert.deepEqual(await burns.verifyPending(), { lapsed: 1 })
})

test('only burns on the configured network and mint count toward the weight', async (t) => {
  const { burns, chain } = setup(t)
  chain.set(TX, parsedTx())
  await burns.addProof(CID, TX)
  assert.equal((await burns.getBurnWeight(CID)).amount, 1000)
  await burns.updateSettings({ mint: OTHER })
  assert.equal((await burns.getBurnWeight(CID)).verified, false)
  await burns.updateSettings({ mint: MINT, network: 'devnet' })
  assert.equal((await burns.getBurnWeight(CID)).verified, false)
})

test('the ledger is read back by a new instance; a half-written line is skipped', async (t) => {
  const { burns, chain, make, dir } = setup(t)
  chain.set(TX, parsedTx())
  await burns.addProof(CID, TX)
  fs.appendFileSync(path.join(dir, 'records', 'burns.jsonl'), '{"event":"verif')
  const again = make()
  assert.equal((await again.getBurnWeight(CID)).amount, 1000)
  chain.set(TX2, parsedTx({ instructions: [burnIx({ amount: '500000000' }), memoIx(`void-burn:v1:${CID}`)] }))
  await again.addProof(CID, TX2)
  const lines = fs.readFileSync(path.join(dir, 'records', 'burns.jsonl'), 'utf8').split('\n').filter(Boolean)
  assert.ok(lines.every((line, i) => i === 2 || JSON.parse(line)))
  assert.equal((await make().getBurnWeight(CID)).amount, 1500)
})

test('a chain scan finds the author\'s burn memos for held records only, and resumes where it stopped', async (t) => {
  const { burns, rpc, chain, calls } = setup(t, { records: [{ cid: CID, kind: 'publish', author: AUTHOR }, { cid: CID2, kind: 'annotate', author: OTHER }] })
  chain.set(TX, parsedTx())
  rpc.signatures = [
    { signature: TX, memo: `[72] void-burn:v1:${CID}`, err: null },
    // Names a record by someone else: not this author's to burn for
    { signature: TX2, memo: `[72] void-burn:v1:${CID2}`, err: null },
    { signature: TX2.slice(0, -1) + 'b', memo: `[72] void-burn:v1:${CID}`, err: { InstructionError: [0, 'x'] } }
  ]
  assert.deepEqual(await burns.discover(AUTHOR), { found: 1, scanned: 3, caughtUp: true })
  assert.equal(calls.signatures[0].commitment, 'finalized')
  assert.equal(calls.signatures[0].options.until, undefined)
  assert.equal((await burns.getBurnWeight(CID)).amount, 1000)
  rpc.signatures = []
  await burns.discover(AUTHOR)
  assert.equal(calls.signatures[1].options.until, TX)
  await assert.rejects(burns.discover('x'), { status: 400 })
})

test('a chain scan and checks do nothing while verification is off', async (t) => {
  const { burns, calls } = setup(t)
  await burns.updateSettings({ verify: false })
  assert.equal((await burns.discover(AUTHOR)).found, 0)
  assert.equal(calls.signatures.length, 0)
  assert.equal((await burns.addProof(CID, TX)).state, 'pending')
  assert.equal(calls.parsed, 0)
  assert.deepEqual(await burns.runOnce(), { skipped: 'Verification is off' })
})

test('the scheduled run checks pending proofs, then scans each author of held records at most every six hours', async (t) => {
  const { burns, calls, advance } = setup(t)
  const first = await burns.runOnce()
  assert.equal(first.scanned, 2)
  assert.deepEqual(calls.signatures.map((c) => c.address).sort(), [AUTHOR, OTHER].sort())
  assert.equal((await burns.runOnce()).scanned, 0)
  advance(6 * 60 * 60 * 1000)
  assert.equal((await burns.runOnce()).scanned, 2)
})

test('meetsMinimum scans the author once in a while, then answers from the ledger', async (t) => {
  const { burns, rpc, chain, calls } = setup(t)
  chain.set(TX, parsedTx({ instructions: [burnIx({ amount: '999999999' }), memoIx(`void-burn:v1:${CID}`)] }))
  rpc.signatures = [{ signature: TX, memo: `void-burn:v1:${CID}`, err: null }]
  assert.equal(await burns.meetsMinimum(CID), false) // 999.999999 is under the 1000 minimum
  assert.equal((await burns.getBurnWeight(CID)).verified, true)
  await burns.meetsMinimum(CID)
  assert.equal(calls.signatures.length, 1)
  assert.equal(await burns.meetsMinimum('bafkreibnoelefnzgwbcacyt4vh52ymxvzbjq7mmqhtcnwarfq4lzegsiqe'), false)
})

test('settings are checked key by key and a refused change writes nothing', async (t) => {
  const { burns } = setup(t)
  for (const bad of [{ burning: 'yes' }, { network: 'moon' }, { mint: 'x' }, { decimals: 13 }, { amounts: { publish: '0' } }, { amounts: { spam: '1' } }, { amounts: { publish: '1.0000001' } }, { other: 1 }, [], null]) {
    await assert.rejects(burns.updateSettings(bad), { status: 400 })
  }
  await burns.updateSettings({ amounts: { publish: '1.5' } })
  // Every amount must fit the mint's decimals, so this whole change is refused, burning included
  await assert.rejects(burns.updateSettings({ burning: true, decimals: 0 }), { status: 400, message: /decimal places/ })
  assert.equal((await burns.getSettings()).burning, false)
  assert.equal((await burns.getSettings()).decimals, 6)
  const settings = await burns.updateSettings({ network: 'localnet', amounts: { annotate: 5 } })
  assert.equal(settings.network, 'localnet')
  assert.equal(settings.amounts.annotate, '5')
  assert.equal(settings.amounts.publish, '1.5')
})

test('weights() answers many records in one pass; a record not held has no minimum', async (t) => {
  const { burns } = setup(t)
  const weights = await burns.weights([CID, CID2, 'bafkreibnoelefnzgwbcacyt4vh52ymxvzbjq7mmqhtcnwarfq4lzegsiqe', 'nope'])
  assert.deepEqual([...weights.keys()], [CID, CID2, 'bafkreibnoelefnzgwbcacyt4vh52ymxvzbjq7mmqhtcnwarfq4lzegsiqe'])
  assert.equal(weights.get(CID).minimum, 1000)
  assert.equal(weights.get(CID2).minimum, 250)
  assert.equal(weights.get('bafkreibnoelefnzgwbcacyt4vh52ymxvzbjq7mmqhtcnwarfq4lzegsiqe').minimum, null)
})

test('reload() reads the ledger again after a restore appended lines to it', async (t) => {
  const { burns, make, chain } = setup(t)
  chain.set(TX, parsedTx())
  assert.equal((await burns.getBurnWeight(CID)).amount, 0) // loaded before the other writer
  await make().addProof(CID, TX)
  assert.equal((await burns.getBurnWeight(CID)).amount, 0)
  await burns.reload()
  assert.equal((await burns.getBurnWeight(CID)).amount, 1000)
})

const ledgerLines = (dir) => fs.readFileSync(path.join(dir, 'records', 'burns.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
// A transaction that merely names the record: the author's address is in it, the burn is by someone else
const junkTx = () => parsedTx({ instructions: [burnIx({ authority: OTHER }), memoIx(`void-burn:v1:${CID}`)], signers: [OTHER] })

test('junk transactions that name a record cannot crowd out its real burn on a chain scan', async (t) => {
  const { burns, rpc, chain, calls, dir } = setup(t)
  // 40 junk transactions, newest first, then the author's real burn
  const junk = Array.from({ length: 40 }, (_, i) => sigOf(i))
  for (const sig of junk) chain.set(sig, junkTx())
  chain.set(TX, parsedTx())
  rpc.signatures = [...junk.map((signature) => ({ signature, memo: `void-burn:v1:${CID}`, err: null })), { signature: TX, memo: `void-burn:v1:${CID}`, err: null }]

  // One scan fetches at most 25 transactions, then keeps its place
  const first = await burns.discover(AUTHOR)
  assert.deepEqual(first, { found: 0, scanned: 25, caughtUp: false })
  assert.equal(calls.fetched.length, 25)
  const second = await burns.discover(AUTHOR)
  assert.equal(calls.signatures[1].options.before, junk[24])
  assert.equal(calls.signatures[1].options.until, undefined)
  assert.deepEqual(second, { found: 1, scanned: 16, caughtUp: true })
  const weight = await burns.getBurnWeight(CID)
  assert.equal(weight.amount, 1000)
  assert.deepEqual(weight.pending, [])
  // Junk leaves no trace in the ledger: only the real burn's hint and verified lines
  assert.deepEqual(ledgerLines(dir).map((l) => [l.event, l.tx]), [['hint', TX], ['verified', TX]])
  // Caught up: the next scan reads only what is newer than this pass's newest signature
  await burns.discover(AUTHOR)
  assert.deepEqual(calls.signatures[2].options, { limit: 1000, until: junk[0] })
})

test('a burn under more transactions than one scan reads is reached by the scans after it', async (t) => {
  const { burns, rpc, chain, calls } = setup(t)
  const busy = Array.from({ length: 3500 }, (_, i) => ({ signature: sigOf(i), memo: null, err: null }))
  chain.set(TX, parsedTx())
  rpc.signatures = [...busy, { signature: TX, memo: `void-burn:v1:${CID}`, err: null }]

  assert.deepEqual(await burns.discover(AUTHOR), { found: 0, scanned: 3000, caughtUp: false })
  assert.equal(calls.signatures.length, 3)
  assert.deepEqual(await burns.discover(AUTHOR), { found: 1, scanned: 501, caughtUp: true })
  assert.equal(calls.signatures[3].options.before, busy[2999].signature)
  assert.equal(calls.signatures[3].options.until, undefined)
  assert.equal((await burns.getBurnWeight(CID)).verified, true)

  // A newer burn later on: the next scan starts at the newest signature of the pass that caught up
  rpc.signatures = [{ signature: TX2, memo: null, err: null }, ...rpc.signatures]
  assert.deepEqual(await burns.discover(AUTHOR), { found: 0, scanned: 1, caughtUp: true })
  assert.equal(calls.signatures[4].options.until, busy[0].signature)
  assert.equal(calls.signatures[4].options.before, undefined)
})

test('a scan that cannot fetch a transaction keeps its place before it', async (t) => {
  const { burns, rpc, chain, calls } = setup(t)
  const newer = sigOf('newer')
  rpc.signatures = [{ signature: newer, memo: null, err: null }, { signature: TX, memo: `void-burn:v1:${CID}`, err: null }]
  chain.set(TX, Object.assign(new Error('down'), { code: 'ECONNREFUSED' }))
  assert.deepEqual(await burns.discover(AUTHOR), { found: 0, scanned: 1, caughtUp: false })
  chain.set(TX, parsedTx())
  assert.deepEqual(await burns.discover(AUTHOR), { found: 1, scanned: 1, caughtUp: true })
  assert.equal(calls.signatures[1].options.before, newer)
  // An RPC on another network is not scanned at all, and the place is kept
  const other = setup(t)
  other.rpc.getGenesisHash = async () => NETWORKS.devnet
  assert.match((await other.burns.discover(AUTHOR)).skipped, /devnet/)
  assert.equal(other.calls.signatures.length, 0)
})

test('rejected proofs do not count toward the cap of unchecked proofs per record', async (t) => {
  const { burns, chain } = setup(t)
  for (let i = 0; i < 40; i++) {
    chain.set(sigOf(i), junkTx())
    assert.equal((await burns.addProof(CID, sigOf(i))).state, 'rejected')
  }
  chain.set(TX, parsedTx())
  assert.equal((await burns.addProof(CID, TX)).state, 'verified')
  // Unchecked ones do: 32 waiting proofs, then the next is refused until they are checked
  for (let i = 100; i < 132; i++) assert.equal((await burns.addProof(CID, sigOf(i))).state, 'pending')
  await assert.rejects(burns.addProof(CID, sigOf(200)), { status: 409, message: /unchecked/ })
})

test('a burn passes the quoted network to the wallet, and answers with its signature even when the check after sending fails', async (t) => {
  const { burns, calls, wallet, store } = setup(t)
  await burns.updateSettings({ burning: true })
  const quote = await burns.quote(CID)
  assert.equal(quote.genesisHash, undefined) // not shown
  const entryByDigest = store.entryByDigest
  wallet.afterSend = () => { store.entryByDigest = async () => { throw new Error('disk') } }
  const result = await burns.burn(CID, { quoteId: quote.id, confirm: confirmOf(quote) })
  store.entryByDigest = entryByDigest
  assert.equal(calls.burnWithMemo[0].genesisHash, NETWORKS['mainnet-beta'])
  assert.equal(result.tx, TX)
  assert.equal(result.state, 'pending')
  assert.deepEqual((await burns.getBurnWeight(CID)).pending, [TX])
})
