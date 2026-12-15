// client/src/components/federation/canonsView.js: pure helpers behind the Federation Canons tab.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/federation/canonsView.js')
const A = 'bafkreiffpnjpyhcrcmjkszxyjnbd63lvm4hictvujyzfkwx6lkikyrktdy'
const B = 'bafkreih2mbnajd47ewj3oislavoxewnaotyjder6slyo77ikg3wbzckf6e'

test('parseCidList keeps valid CIDs in order without repeats and names the rest', async () => {
  const { parseCidList } = await load()
  assert.deepEqual(parseCidList(`${A}\n${B}, ${A}  nope\n\n`), { cids: [A, B], invalid: ['nope'] })
  assert.deepEqual(parseCidList(''), { cids: [], invalid: [] })
})

test('stewardLine reads the threshold in words', async () => {
  const { stewardLine } = await load()
  assert.equal(stewardLine(1, ['k']), '1 of 1 steward signs each change')
  assert.equal(stewardLine(2, ['k', 'l', 'm']), '2 of 3 stewards sign each change')
  assert.equal(stewardLine(null, []), 'No stewards')
})

test('labels for outcomes, statuses, subscriptions and weights', async () => {
  const { outcomeLabel, versionStatusLabel, subscriptionLine, weightLine, shortCid, isCid, branchLine } = await load()
  assert.equal(outcomeLabel('local'), 'You already have it')
  assert.equal(outcomeLabel(undefined), 'Not tried yet')
  assert.equal(versionStatusLabel('pending'), 'Waiting for signatures')
  assert.equal(versionStatusLabel('branch'), 'On a conflicting branch')
  assert.match(branchLine({ tip: { seq: 22, records: 1 }, signers: ['GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB'], createdAt: null }), /^Leads to version 22 \(1 record\) · signed by GmaDrppBC7P5…/)
  assert.equal(subscriptionLine({ active: true, mode: 'auto' }), 'Subscribed, records accepted automatically')
  assert.equal(subscriptionLine({ active: false, unsubscribedAt: 'x' }), 'Unsubscribed: its memories are out of recall')
  assert.equal(subscriptionLine(null), 'Not subscribed')
  assert.equal(weightLine({ support: { value: 2 }, burn: { value: 1000 } }, [{ id: 'support', label: 'Support' }, { id: 'burn', label: 'Burned' }]), 'Support 2 · Burned 1,000')
  assert.equal(weightLine({ burn: { value: 2500.5, detail: { txs: 2, records: 1, network: 'mainnet-beta' } } }, [{ id: 'burn', label: 'Burned' }]), 'Burned 2,500.5 (verified on mainnet-beta)')
  // An exact amount is shown as written, grouped, never through a float
  const burned = (amount) => weightLine({ burn: { value: Number(amount), detail: { amount, txs: 2, records: 2, network: 'devnet' } } }, [{ id: 'burn', label: 'Burned' }])
  assert.equal(burned('0.3'), 'Burned 0.3 (verified on devnet)')
  assert.equal(burned('9007199254740993.100001'), 'Burned 9,007,199,254,740,993.100001 (verified on devnet)')
  assert.equal(burned('1000'), 'Burned 1,000 (verified on devnet)')
  assert.equal(shortCid(A), `${A.slice(0, 12)}…${A.slice(-6)}`)
  assert.equal(isCid(A), true)
  assert.equal(isCid('Qm123'), false)
})
