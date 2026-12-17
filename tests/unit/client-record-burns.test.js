// client/src/components/federation/burnView.js: the burn badge, the confirmation rows and the burn settings check.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/federation/burnView.js')

const MINT = 'ELusVXzUPHyAuPB3M7qemr2Y2KshiWnGXauK17XYpump'
const weight = (extra) => ({ verified: false, amount: 0, txs: [], pending: [], minimum: 1000, meetsMinimum: false, ...extra })

test('the burn badge says burned, under the minimum, pending or unburned', async () => {
  const { burnBadge } = await load()
  assert.deepEqual(burnBadge(weight({ verified: true, amount: 1500, meetsMinimum: true }), MINT), { tone: 'success', label: 'Burned 1,500 $CLAWED', title: 'Verified on chain' })
  const under = burnBadge(weight({ verified: true, amount: 10 }), MINT)
  assert.equal(under.tone, 'muted')
  assert.match(under.title, /under the 1,000 minimum/)
  assert.equal(burnBadge(weight({ pending: ['tx'] })).label, 'Burn pending')
  assert.equal(burnBadge(weight()).label, 'Unburned')
  assert.equal(burnBadge(undefined), null)
})

test('another mint is not called $CLAWED', async () => {
  const { tokenLabel } = await load()
  assert.equal(tokenLabel(MINT), '$CLAWED')
  assert.equal(tokenLabel('9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin'), 'tokens of 9xQe…VFin')
})

test('the confirmation shows the exact amount, mint, wallet, network and memo, and confirms those four', async () => {
  const { quoteRows, confirmOf } = await load()
  const quote = { id: 'q', amount: '1000', mint: MINT, wallet: 'W', network: 'mainnet-beta', memo: 'void-burn:v1:bafk', balance: 5000, balanceAfter: 4000 }
  const rows = Object.fromEntries(quoteRows(quote))
  assert.equal(rows['Amount to burn'], '1000 $CLAWED')
  assert.equal(rows['Token mint'], MINT)
  assert.equal(rows['From wallet'], 'W')
  assert.equal(rows.Network, 'mainnet-beta')
  assert.equal(rows.Memo, 'void-burn:v1:bafk')
  assert.equal(rows['Balance after'], '4,000 $CLAWED')
  assert.deepEqual(confirmOf(quote), { amount: '1000', mint: MINT, wallet: 'W', network: 'mainnet-beta' })
})

test('amounts and burn settings are checked before they are sent', async () => {
  const { amountProblem, burnSettingsProblem } = await load()
  assert.equal(amountProblem('1000', '1000'), null)
  assert.match(amountProblem('999', '1000'), /minimum/)
  assert.match(amountProblem('0'), /above 0/)
  assert.match(amountProblem('-1'), /above 0/)
  assert.match(amountProblem('1e3'), /above 0/)
  const ok = { network: 'mainnet-beta', mint: MINT, amounts: { publish: '1000', patch: '250', invalidate: '250', annotate: '100' } }
  assert.equal(burnSettingsProblem(ok), null)
  assert.match(burnSettingsProblem({ ...ok, network: 'moon' }), /network/)
  assert.match(burnSettingsProblem({ ...ok, mint: 'x' }), /mint/)
  assert.match(burnSettingsProblem({ ...ok, amounts: { ...ok.amounts, invalidate: '' } }), /withdrawal amount/)
})

test('only a 409 asks for a new quote; any failure that may follow the send says a burn may be pending', async () => {
  const { burnOutcome } = await load()
  const err = (status, data = null) => Object.assign(new Error('nope'), { status, data })
  assert.equal(burnOutcome({ err: err(409) }).kind, 'requote')
  for (const status of [400, 401, 403, 404]) assert.equal(burnOutcome({ err: err(status) }).kind, 'refused')
  assert.deepEqual(burnOutcome({ err: err(500, { tx: 'sig' }) }), { kind: 'unknown', message: 'nope', tx: 'sig', explorerUrl: null })
  assert.equal(burnOutcome({ err: new TypeError('Failed to fetch') }).kind, 'unknown')
  assert.equal(burnOutcome({ body: { tx: 'sig', sent: 'failed', state: 'failed' } }).kind, 'failed')
  assert.equal(burnOutcome({ body: { tx: 'sig', sent: 'confirmed', state: 'verified' } }).kind, 'verified')
  assert.deepEqual(burnOutcome({ body: { tx: 'sig', sent: 'unknown', state: 'pending', explorerUrl: 'u' } }), { kind: 'unknown', message: null, tx: 'sig', explorerUrl: 'u' })
  assert.equal(burnOutcome({ body: { tx: 'sig', sent: 'confirmed', state: 'pending' } }).kind, 'sent')
})

test('an inbox record item shows its burn; other items, and an older server without burns, show none', async () => {
  const { inboxBurnBadge } = await load()
  const record = { kind: 'record', source: { cid: 'bafk1' } }
  const recordBurns = { mint: MINT, weights: { bafk1: weight({ verified: true, amount: 1500, meetsMinimum: true }), bafk2: weight() } }
  assert.equal(inboxBurnBadge(record, recordBurns).label, 'Burned 1,500 $CLAWED')
  assert.equal(inboxBurnBadge({ kind: 'record', source: { cid: 'bafk2' } }, recordBurns).label, 'Unburned')
  assert.match(inboxBurnBadge({ kind: 'record', source: { cid: 'bafk2' } }, recordBurns).title, /ranks lower/)
  assert.equal(inboxBurnBadge({ kind: 'model', source: {} }, recordBurns), null)
  assert.equal(inboxBurnBadge(record, undefined), null)
  assert.equal(inboxBurnBadge({ kind: 'record', source: { cid: 'bafk3' } }, recordBurns), null)
  assert.deepEqual(inboxBurnBadge(record, { error: 'Record burns could not be read' }), { tone: 'muted', label: 'Burn unknown', title: 'Record burns could not be read' })
})

test('an inbox record item whose burn waits to be finalized shows Burn pending, with its explanation', async () => {
  const { inboxBurnBadge } = await load()
  const recordBurns = { mint: MINT, weights: { bafk1: weight({ pending: ['tx'] }) } }
  assert.deepEqual(inboxBurnBadge({ kind: 'record', source: { cid: 'bafk1' } }, recordBurns), {
    tone: 'warning',
    label: 'Burn pending',
    title: 'A burn is waiting to be finalized on chain'
  })
  // A verified burn beside a pending one is Burned: only verified proofs count
  const both = { mint: MINT, weights: { bafk1: weight({ verified: true, amount: 1000, meetsMinimum: true, pending: ['tx2'] }) } }
  assert.equal(inboxBurnBadge({ kind: 'record', source: { cid: 'bafk1' } }, both).label, 'Burned 1,000 $CLAWED')
})

test('backing by other wallets has its own badge, apart from the author\'s burn (ADR 0036)', async () => {
  const { endorsementBadge, burnBadge } = await load()
  const backed = weight({ endorsements: { amount: 350, raw: '350000000', wallets: 2, txs: ['a', 'b'] } })
  assert.equal(endorsementBadge(backed, MINT).label, 'Backed 350 $CLAWED by 2 wallets')
  assert.match(endorsementBadge(backed, MINT).title, /never counts toward the author's minimum/)
  assert.equal(endorsementBadge(weight({ endorsements: { amount: 100, raw: '1', wallets: 1, txs: ['a'] } }), MINT).label, 'Backed 100 $CLAWED by 1 wallet')
  // The author's badge is unchanged by backing
  assert.equal(burnBadge(backed, MINT).label, 'Unburned')
  assert.equal(endorsementBadge(weight({ endorsements: { amount: 0, raw: '0', wallets: 0, txs: [] } })), null)
  assert.equal(endorsementBadge(weight()), null) // an older server sends none
})

test('a record can be backed only from this server\'s wallets, while burning is on, and never one a wallet here signed', async () => {
  const { backingWallets } = await load()
  const mine = { publicKey: 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB', label: 'Main' }
  const overview = { settings: { burning: true }, wallet: { available: true, addresses: [mine] } }
  assert.deepEqual(backingWallets(overview, 'someone-else'), [mine])
  assert.deepEqual(backingWallets(overview, mine.publicKey), [])
  assert.deepEqual(backingWallets({ ...overview, settings: { burning: false } }, 'someone-else'), [])
  assert.deepEqual(backingWallets({ settings: { burning: true }, wallet: { available: true } }, 'someone-else'), [])
  assert.deepEqual(backingWallets(null, 'someone-else'), [])
})

test('a backing quote says whose record it backs', async () => {
  const { quoteRows } = await load()
  const rows = quoteRows({ amount: '100', mint: MINT, wallet: 'W', network: 'mainnet-beta', memo: 'm', balance: 1, balanceAfter: 0, backing: true, author: 'A' })
  assert.deepEqual(rows[0], ['Backing a record by', 'A'])
  assert.equal(quoteRows({ amount: '100', mint: MINT, backing: false, author: 'A' })[0][0], 'Amount to burn')
})

test('a transaction signature is checked before it is named', async () => {
  const { signatureProblem } = await load()
  const sig = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW'
  assert.equal(signatureProblem(sig), null)
  assert.equal(signatureProblem(`  ${sig}  `), null)
  assert.match(signatureProblem(''), /Paste/)
  assert.match(signatureProblem('0OIl'.repeat(20)), /base58/)
  assert.match(signatureProblem('abc'), /base58/)
})

test('each burn proof says whose burn it is, its state and why it does or does not count', async () => {
  const { proofSummary } = await load()
  const settings = { network: 'mainnet-beta', mint: MINT }
  const verified = { tx: 't', state: 'verified', source: 'chain', amount: 1000, raw: '1000000000', decimals: 6, burner: 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB', endorsement: false, network: 'mainnet-beta', counts: true }
  assert.deepEqual(proofSummary(verified, settings), { label: "Author's burn: 1,000 $CLAWED", tone: 'success', detail: 'Verified on chain; counts', source: 'Found on chain' })
  const backed = proofSummary({ ...verified, source: 'owner', amount: 150, raw: '150000000', endorsement: true }, settings)
  assert.equal(backed.label, 'Backing by GmaD…AEGB: 150 $CLAWED')
  assert.equal(backed.source, 'Named by you')
  assert.equal(proofSummary({ ...verified, endorsement: true, counts: false }, settings).detail, 'Verified, under the note minimum: shown, not counted')
  assert.equal(proofSummary({ ...verified, counts: false, network: 'devnet' }, settings).detail, 'Verified on devnet, not where burns count')
  assert.equal(proofSummary({ ...verified, counts: false }, settings).detail, 'Verified for another mint: not counted')
  assert.deepEqual(proofSummary({ tx: 't', state: 'pending', source: 'own', error: 'Not finalized on chain yet' }, settings), { label: 'Pending', tone: 'warning', detail: 'Not finalized on chain yet', source: 'Burned here' })
  assert.equal(proofSummary({ tx: 't', state: 'pending', source: 'owner' }, settings).detail, 'Waiting for its check on chain')
  assert.deepEqual(proofSummary({ tx: 't', state: 'rejected', source: 'owner', error: 'the memo names another record' }, settings), { label: 'Rejected', tone: 'muted', detail: 'the memo names another record', source: 'Named by you' })
  assert.equal(proofSummary({ tx: 't', state: 'lapsed', source: 'owner', error: 'The transaction was never found on chain' }, settings).label, 'Lapsed')
  assert.equal(proofSummary({ tx: 't', state: 'failed', source: 'own', error: 'x' }, settings).label, 'Failed')
})

test('naming a proof answers with what became of it', async () => {
  const { namedProofMessage } = await load()
  assert.deepEqual(namedProofMessage({ state: 'verified', endorsement: false, counts: true }), { ok: true, text: "Verified: the author's burn" })
  assert.deepEqual(namedProofMessage({ state: 'verified', endorsement: true, counts: true }), { ok: true, text: 'Verified: a backing burn by another wallet' })
  assert.deepEqual(namedProofMessage({ state: 'verified', endorsement: true, counts: false }), { ok: true, text: 'Verified, but it does not count (see the list)' })
  assert.deepEqual(namedProofMessage({ state: 'rejected', error: 'no void-burn memo' }), { ok: false, text: 'Rejected: no void-burn memo' })
  assert.deepEqual(namedProofMessage({ state: 'pending', error: 'Not finalized on chain yet' }), { ok: true, text: 'Pending: Not finalized on chain yet' })
  assert.deepEqual(namedProofMessage({ state: 'pending' }), { ok: true, text: 'Pending: it is checked again on the next run' })
})

test('a proof shows its exact amount from raw units: every decimal, and digits beyond 2^53', async () => {
  const { proofSummary, rawToText } = await load()
  const settings = { network: 'mainnet-beta', mint: MINT }
  const proof = (raw, amount) => ({ tx: 't', state: 'verified', source: 'chain', amount, raw, decimals: 6, burner: 'W', endorsement: false, network: 'mainnet-beta', counts: true })
  assert.equal(rawToText('1250000001', 6), '1250.000001')
  assert.equal(proofSummary(proof('1250000001', 1250.000001), settings).label, "Author's burn: 1,250.000001 $CLAWED")
  // 9007199254740993.100001 tokens: a float would show 9,007,199,254,740,992
  const big = '9007199254740993100001'
  assert.equal(rawToText(big, 6), '9007199254740993.100001')
  assert.equal(proofSummary(proof(big, Number(big) / 1e6), settings).label, "Author's burn: 9,007,199,254,740,993.100001 $CLAWED")
  assert.equal(rawToText('100000000', 6), '100')
  assert.equal(rawToText('5', 0), '5')
  // An older server sends no raw: the number is shown
  assert.equal(proofSummary({ ...proof(undefined, 1000), raw: undefined }, settings).label, "Author's burn: 1,000 $CLAWED")
  assert.equal(rawToText('1.5', 6), null)
})
