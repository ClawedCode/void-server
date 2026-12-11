// client/src/lib/fuzzy.js and client/src/lib/recents.js: command palette matching, ranking and the
// recent-items list (ids only, in localStorage).
const test = require('node:test')
const assert = require('node:assert/strict')

const loadFuzzy = () => import('../../client/src/lib/fuzzy.js')
const loadRecents = () => import('../../client/src/lib/recents.js')

const memoryStorage = (initial = {}) => {
  const data = { ...initial }
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v) },
    removeItem: (k) => { delete data[k] },
    data
  }
}

test('fuzzyScore: exact beats prefix beats word start beats substring beats scattered letters', async () => {
  const { fuzzyScore } = await loadFuzzy()
  const exact = fuzzyScore('logs', 'Logs')
  const prefix = fuzzyScore('log', 'Logs')
  const wordStart = fuzzyScore('log', 'Audit log')
  const inside = fuzzyScore('og', 'Logs')
  const scattered = fuzzyScore('lgs', 'Logs')
  assert.ok(exact > prefix, 'exact > prefix')
  assert.ok(prefix > wordStart, 'prefix > word start')
  assert.ok(wordStart > inside, 'word start > substring')
  assert.ok(inside > scattered, 'substring > subsequence')
  assert.ok(scattered > 0)
})

test('fuzzyScore: case-insensitive, letters in order, null when they are not', async () => {
  const { fuzzyScore } = await loadFuzzy()
  assert.ok(fuzzyScore('IPF', 'ipfs') > 0)
  assert.ok(fuzzyScore('tmpl', 'Templates') > 0)
  assert.ok(fuzzyScore('fdr', 'Federation') > 0)
  assert.equal(fuzzyScore('xyz', 'Federation'), null)
  assert.equal(fuzzyScore('sgol', 'Logs'), null, 'order matters')
  assert.equal(fuzzyScore('', 'Logs'), 0)
})

test('fuzzyScore prefers letters that start words or run together', async () => {
  const { fuzzyScore } = await loadFuzzy()
  assert.ok(fuzzyScore('bt', 'Branch tree') > fuzzyScore('bt', 'Bluetooth'), 'word starts beat scattered letters')
  assert.ok(fuzzyScore('fed', 'Federation') > fuzzyScore('fed', 'Fixed endpoint d'), 'a run beats scattered letters')
})

const ENTRIES = [
  { id: 'wallet', label: 'Wallet', keywords: ['solana', 'crypto', 'send'], parent: null },
  { id: 'settings-ai', label: 'AI', keywords: ['providers', 'models'], parent: 'Settings' },
  { id: 'settings-jobs', label: 'Jobs', keywords: ['scheduler', 'cron'], parent: 'Settings' },
  { id: 'logs', label: 'Logs', keywords: ['server logs'], parent: null },
  { id: 'logs-audit', label: 'Audit', keywords: ['audit log'], parent: 'Logs' },
  { id: 'federation', label: 'Federation', keywords: ['peers'], parent: null }
]

test('searchEntries ranks label matches above keyword and parent matches', async () => {
  const { searchEntries } = await loadFuzzy()
  assert.deepEqual(searchEntries('log', ENTRIES).map(e => e.id), ['logs', 'logs-audit'])
  assert.equal(searchEntries('solana', ENTRIES)[0].id, 'wallet', 'keywords are aliases')
  assert.equal(searchEntries('cron', ENTRIES)[0].id, 'settings-jobs')
  assert.deepEqual(searchEntries('zzz', ENTRIES), [])
})

test('searchEntries needs every word to match somewhere', async () => {
  const { searchEntries } = await loadFuzzy()
  assert.deepEqual(searchEntries('settings ai', ENTRIES).map(e => e.id), ['settings-ai'])
  assert.deepEqual(searchEntries('settings peers', ENTRIES), [])
})

test('searchEntries with an empty query returns nothing to rank', async () => {
  const { searchEntries } = await loadFuzzy()
  assert.deepEqual(searchEntries('   ', ENTRIES), [])
})

test('recents: newest first, no duplicates, capped, ids only', async () => {
  const { readRecents, pushRecent, MAX_RECENTS, RECENTS_KEY } = await loadRecents()
  const storage = memoryStorage()
  assert.deepEqual(readRecents(storage), [])
  pushRecent(storage, 'wallet')
  pushRecent(storage, 'logs')
  pushRecent(storage, 'wallet')
  assert.deepEqual(readRecents(storage), ['wallet', 'logs'])
  assert.deepEqual(JSON.parse(storage.data[RECENTS_KEY]), ['wallet', 'logs'], 'stored as a list of ids')
  for (let i = 0; i < MAX_RECENTS + 5; i++) pushRecent(storage, `page-${i}`)
  assert.equal(readRecents(storage).length, MAX_RECENTS)
  assert.equal(readRecents(storage)[0], `page-${MAX_RECENTS + 4}`)
})

test('recents: corrupt or foreign storage values are ignored', async () => {
  const { readRecents, pushRecent, RECENTS_KEY } = await loadRecents()
  assert.deepEqual(readRecents(memoryStorage({ [RECENTS_KEY]: '{oops' })), [])
  assert.deepEqual(readRecents(memoryStorage({ [RECENTS_KEY]: '{"a":1}' })), [])
  assert.deepEqual(readRecents(memoryStorage({ [RECENTS_KEY]: JSON.stringify(['ok', 7, '', 'x'.repeat(300), { id: 'obj' }]) })), ['ok'])
  const storage = memoryStorage({ [RECENTS_KEY]: '{oops' })
  assert.deepEqual(pushRecent(storage, 'wallet'), ['wallet'], 'a corrupt list is replaced')
  assert.deepEqual(readRecents(null), [], 'no storage at all')
})

test('recents: a storage that throws (private mode, quota) never breaks the palette', async () => {
  const { readRecents, pushRecent } = await loadRecents()
  const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('quota') } }
  assert.deepEqual(readRecents(broken), [])
  assert.deepEqual(pushRecent(broken, 'wallet'), ['wallet'])
})

test('recentEntries resolves stored ids against current entries, dropping ones that are gone', async () => {
  const { recentEntries } = await loadRecents()
  assert.deepEqual(recentEntries(['logs', 'gone', 'wallet'], ENTRIES).map(e => e.id), ['logs', 'wallet'])
})
