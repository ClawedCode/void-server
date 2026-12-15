// Adding a source runs every check before it writes a memory, and undoes its writes when the ledger cannot record
// them: a full ledger is refused before fetching, and a ledger write that fails removes the passages just written.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createIngest } = require('../server/ingest')
const { HttpError } = require('../../../server/lib/http-error')
const { detectInjection } = require('../../../server/lib/input-sanitizer')
const { scrub: scrubSecrets } = require('../../../server/lib/scrub')

const lib = { HttpError, withLock: (key, fn) => fn(), scrubSecrets, detectInjection }
const words = (w) => Array.from({ length: 40 }, (_, i) => `${w}${i}`).join(' ') + '.'
const article = { id: 1, key: 'Graph_database', title: 'Graph database', latest: { id: 7, timestamp: '2026-11-02T10:00:00Z' }, html: `<p>${words('a')}</p><h2>B</h2><p>${words('b')}</p>` }

const setup = ({ full = false, addFails = false } = {}) => {
  const calls = { fetch: 0, add: 0, removed: [] }
  let n = 0
  const memoryScope = {
    available: async () => true,
    add: async (items) => { calls.add += items.length; return items.map(() => ({ id: `mem_${++n}` })) },
    remove: async (ids) => { calls.removed.push(...ids); return { removed: ids.length } }
  }
  const web = { fetch: async (url) => { calls.fetch++; return { ok: true, status: 200, url, contentType: 'application/json', etag: null, lastModified: null, text: JSON.stringify(article) } } }
  const store = {
    find: async () => null,
    isFull: async () => full,
    fullError: (E) => new E(400, 'At most 500 sources: delete one first'),
    add: async (source, revision) => {
      if (addFails) throw new Error('disk full')
      return { id: 'src_1', ...source, revisions: [revision] }
    }
  }
  return { calls, ingest: createIngest({ store, memoryScope, web, lib }) }
}

test('a full ledger is refused before anything is fetched or written', async () => {
  const { calls, ingest } = setup({ full: true })
  await assert.rejects(ingest.add('Graph database'), (err) => err.status === 400 && /delete one first/.test(err.message))
  assert.deepEqual(calls, { fetch: 0, add: 0, removed: [] })
})

test('when the ledger cannot record a new source, the passages written for it are removed', async () => {
  const { calls, ingest } = setup({ addFails: true })
  await assert.rejects(ingest.add('Graph database'), /disk full/)
  assert.equal(calls.add, 2)
  assert.deepEqual(calls.removed, ['mem_1', 'mem_2'])
})

test('a recorded source keeps its passages', async () => {
  const { calls, ingest } = setup()
  const { source } = await ingest.add('Graph database')
  assert.equal(source.title, 'Graph database')
  assert.deepEqual(calls.removed, [])
})
