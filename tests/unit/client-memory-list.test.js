// client/src/components/memories/memoryList.js: the paged Memories list asks the server for one
// filtered, sorted page at a time and appends the next without repeating a memory.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/memories/memoryList.js')

test('memoryListUrl asks for one page with the sort and the server-side filters', async () => {
  const { memoryListUrl, MEMORY_PAGE_SIZE } = await load()
  const url = new URL(memoryListUrl({ sortBy: 'importance-desc', category: 'void', scope: 'space:work', offset: 100 }), 'http://x')
  assert.equal(url.pathname, '/api/memories')
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    limit: String(MEMORY_PAGE_SIZE), offset: '100', sort: 'importance', order: 'DESC', category: 'void', scope: 'space:work'
  })
  const plain = new URL(memoryListUrl({}), 'http://x')
  assert.deepEqual(Object.fromEntries(plain.searchParams), { limit: String(MEMORY_PAGE_SIZE), offset: '0', sort: 'timestamp', order: 'DESC' })
  assert.notEqual(plain.searchParams.get('limit'), '0', 'the list never asks for every memory at once')
})

test('appendPage adds the next page and skips memories already shown', async () => {
  const { appendPage } = await load()
  const shown = [{ id: 'a' }, { id: 'b' }]
  assert.deepEqual(appendPage(shown, [{ id: 'b' }, { id: 'c' }]).map(m => m.id), ['a', 'b', 'c'])
  assert.deepEqual(appendPage([], []), [])
})

test('showingLabel names the total only when more match than are shown', async () => {
  const { showingLabel } = await load()
  assert.match(showingLabel(50, 1234), /^Showing 50 of 1.234 memories$/)
  assert.equal(showingLabel(7, 7), 'Showing 7 memories')
  assert.equal(showingLabel(20, null), 'Showing 20 memories')
})
