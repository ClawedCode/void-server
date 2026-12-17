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
