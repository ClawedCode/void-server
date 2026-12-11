// client/src/lib/featureStore.js and client/src/lib/navBadges.js: the shared client state behind the
// sidebar, the palette and Settings › Features (feature states) and nav item badges.
const test = require('node:test')
const assert = require('node:assert/strict')

const loadStore = () => import('../../client/src/lib/featureStore.js')
const loadBadges = () => import('../../client/src/lib/navBadges.js')

const LIST = [
  { id: 'wallet', label: 'Wallet', enabled: false, source: 'override' },
  { id: 'ipfs', label: 'IPFS', enabled: true, source: 'default' }
]

test('before anything loads every feature counts as on', async () => {
  const { createFeatureStore, isFeatureOn } = await loadStore()
  const store = createFeatureStore()
  assert.equal(store.getSnapshot().loaded, false)
  assert.equal(isFeatureOn(store.getSnapshot(), 'wallet'), true)
  assert.equal(isFeatureOn(store.getSnapshot(), undefined), true, 'items without a feature are always on')
})

test('load() fetches /api/features and notifies subscribers', async () => {
  const { createFeatureStore, isFeatureOn } = await loadStore()
  const calls = []
  const store = createFeatureStore({ fetchJson: async (url) => { calls.push(url); return { success: true, features: LIST } } })
  let notified = 0
  store.subscribe(() => { notified++ })
  await store.load()
  assert.deepEqual(calls, ['/api/features'])
  assert.equal(notified, 1)
  const snap = store.getSnapshot()
  assert.equal(snap.loaded, true)
  assert.equal(isFeatureOn(snap, 'wallet'), false)
  assert.equal(isFeatureOn(snap, 'ipfs'), true)
  assert.equal(isFeatureOn(snap, 'unknown'), true)
})

test('a failed load keeps every feature on and reports the error', async () => {
  const { createFeatureStore, isFeatureOn } = await loadStore()
  const store = createFeatureStore({ fetchJson: async () => { throw new Error('Owner key required') } })
  await store.load()
  const snap = store.getSnapshot()
  assert.equal(snap.loaded, false)
  assert.equal(snap.error, 'Owner key required')
  assert.equal(isFeatureOn(snap, 'wallet'), true)
})

test('set() PUTs the change and applies the server answer', async () => {
  const { createFeatureStore, isFeatureOn } = await loadStore()
  const requests = []
  const store = createFeatureStore({
    fetchJson: async (url, opts = {}) => {
      requests.push([opts.method || 'GET', url, opts.body])
      if (opts.method === 'PUT') return { success: true, feature: { ...LIST[0], enabled: true, source: 'default' } }
      return { success: true, features: LIST }
    }
  })
  await store.load()
  const snapshots = []
  store.subscribe(() => snapshots.push(store.getSnapshot()))
  const feature = await store.set('wallet', null)
  assert.equal(feature.enabled, true)
  assert.deepEqual(requests[1], ['PUT', '/api/features/wallet', { enabled: null }])
  assert.equal(isFeatureOn(store.getSnapshot(), 'wallet'), true)
  assert.equal(store.getSnapshot().features.length, 2)
  assert.equal(snapshots.length, 1)
  assert.notEqual(snapshots[0], undefined)
})

test('snapshots are immutable: a change produces a new object (for useSyncExternalStore)', async () => {
  const { createFeatureStore } = await loadStore()
  const store = createFeatureStore({ fetchJson: async () => ({ features: LIST }) })
  const before = store.getSnapshot()
  await store.load()
  assert.notEqual(store.getSnapshot(), before)
  const loaded = store.getSnapshot()
  assert.equal(store.getSnapshot(), loaded, 'stable between changes')
})

test('nav badges: set, clear, subscribe; zero and empty clear the badge', async () => {
  const { createBadgeStore } = await loadBadges()
  const store = createBadgeStore()
  const seen = []
  const unsubscribe = store.subscribe(() => seen.push(store.getSnapshot()))
  store.set('memories', 3)
  store.set('chat', 'new')
  assert.deepEqual(store.getSnapshot(), { memories: 3, chat: 'new' })
  store.set('memories', 0)
  assert.deepEqual(store.getSnapshot(), { chat: 'new' })
  store.clear('chat')
  assert.deepEqual(store.getSnapshot(), {})
  const count = seen.length
  store.clear('chat')
  assert.equal(seen.length, count, 'no change, no notification')
  unsubscribe()
  store.set('x', 1)
  assert.equal(seen.length, count)
})

test('the shared badge store is exported as setNavBadge / clearNavBadge', async () => {
  const { setNavBadge, clearNavBadge, navBadges } = await loadBadges()
  setNavBadge('memories', 5)
  assert.equal(navBadges.getSnapshot().memories, 5)
  clearNavBadge('memories')
  assert.equal(navBadges.getSnapshot().memories, undefined)
})
