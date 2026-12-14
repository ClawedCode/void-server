// client/src/components/federation/remotePinsView.js: what the remote pin views show for Pinata's state and a job.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/federation/remotePinsView.js')

const supported = { configured: true, reason: null, capability: { supported: true, api: 'v3', reason: null }, jobs: [] }
const unknown = { configured: true, reason: null, capability: { supported: null, api: null, reason: null }, jobs: [] }
const unsupported = { configured: true, reason: null, capability: { supported: false, api: null, reason: 'No pin by CID on this plan' }, jobs: [] }
const notSetUp = { configured: false, reason: 'Pinata is not set up.', capability: { supported: null }, jobs: [] }

test('pinataNotice says when Pinata is not set up or cannot pin by CID', async () => {
  const { pinataNotice } = await load()
  assert.deepEqual(pinataNotice(notSetUp), { kind: 'setup', text: 'Pinata is not set up.' })
  assert.deepEqual(pinataNotice(unsupported), { kind: 'unsupported', text: 'No pin by CID on this plan' })
  assert.equal(pinataNotice(supported), null)
  assert.equal(pinataNotice(unknown), null)
  assert.equal(pinataNotice(null), null)
})

test('pinAction offers a pin only when it can help', async () => {
  const { pinAction } = await load()
  assert.equal(pinAction(notSetUp, null), null)
  assert.equal(pinAction(null, null), null)
  assert.deepEqual(pinAction(unknown, null), { label: 'Pin on Pinata' })
  assert.deepEqual(pinAction(supported, null), { label: 'Pin on Pinata' })
  // The plan may have changed since the refusal
  assert.deepEqual(pinAction(unsupported, null), { label: 'Try again' })
  assert.deepEqual(pinAction(supported, { state: 'failed' }), { label: 'Try again' })
  for (const state of ['queued', 'searching', 'pinned']) assert.equal(pinAction(supported, { state }), null, state)
})

test('active jobs keep the view polling and ask for a reachable node unless this one was public', async () => {
  const { isActive, anyActive, needsReachableNode } = await load()
  assert.equal(isActive({ state: 'queued' }), true)
  assert.equal(isActive({ state: 'searching' }), true)
  assert.equal(isActive({ state: 'pinned' }), false)
  assert.equal(anyActive([{ state: 'pinned' }, { state: 'searching' }]), true)
  assert.equal(anyActive([{ state: 'failed' }]), false)
  assert.equal(anyActive(undefined), false)
  assert.equal(needsReachableNode({ state: 'searching', reachability: { status: 'relay' } }), true)
  assert.equal(needsReachableNode({ state: 'searching', reachability: { status: 'public' } }), false)
  assert.equal(needsReachableNode({ state: 'pinned', reachability: { status: 'relay' } }), false)
})

test('stateTag labels each state and an unknown one', async () => {
  const { stateTag } = await load()
  assert.equal(stateTag('pinned').label, 'Pinned on Pinata')
  assert.equal(stateTag('failed').label, 'Failed')
  assert.equal(stateTag('queued').label, 'Queued')
  assert.equal(stateTag('searching').label, 'Searching')
  assert.equal(stateTag('weird').label, 'Unknown')
})

test('jobDetail shows Pinata\'s own status and the API, jobFor and typedCid find what is asked', async () => {
  const { jobDetail, jobFor, typedCid } = await load()
  const detail = jobDetail({ state: 'queued', remoteStatus: 'prechecking', api: 'legacy', requestedAt: '2026-12-13T00:00:00.000Z' })
  assert.match(detail, /^Pinata: prechecking · legacy pinByHash · asked /)
  assert.doesNotMatch(jobDetail({ state: 'searching', remoteStatus: 'searching', api: 'v3' }), /Pinata:/)
  assert.equal(jobFor({ jobs: [{ cid: 'a' }, { cid: 'b' }] }, 'b').cid, 'b')
  assert.equal(jobFor(null, 'b'), null)
  assert.equal(typedCid('  bafk  '), 'bafk')
  assert.equal(typedCid('   '), null)
})

test('checkAction offers Check now while active and Check again once pinned', async () => {
  const { checkAction } = await load()
  assert.deepEqual(checkAction(supported, { state: 'queued' }), { label: 'Check now' })
  assert.deepEqual(checkAction(supported, { state: 'pinned' }), { label: 'Check again' })
  assert.equal(checkAction(supported, { state: 'failed' }), null)
  assert.equal(checkAction(supported, null), null)
  assert.equal(checkAction(notSetUp, { state: 'pinned' }), null)
})

test('reusedPinMessage tells a pinned record from a pin under way', async () => {
  const { reusedPinMessage } = await load()
  assert.equal(reusedPinMessage({ reused: false, job: { state: 'queued' } }), 'Pinata is looking for the record')
  assert.match(reusedPinMessage({ reused: true, job: { state: 'pinned' } }), /already holds/)
  assert.match(reusedPinMessage({ reused: true, job: { state: 'searching' } }), /under way/)
})
