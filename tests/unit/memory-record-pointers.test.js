// The memory API's record pointers: `edited` says whether the memory now says something other than the version of
// its record the pointers name, and `withdrawnAt` passes through.
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.OLLAMA_URL = 'http://127.0.0.1:9'
const os = require('os')
const fs = require('fs')
const path = require('path')
// Own data dir, so nothing written here is seen by other test files
process.env.VOID_DATA_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-record-')), 'data')

const test = require('node:test')
const assert = require('node:assert/strict')

const { formatMemoryFromNeo4j } = require('../../server/services/memory-service')
const { snapshotOf, snapshotHash, contentHash } = require('../../server/services/federation/records/record-format')

const props = {
  id: 'mem_1',
  content: 'The loom holds.',
  context: '',
  category: 'emergence',
  tags: ['b', 'a'],
  importance: 0.5,
  stage: 1,
  timestamp: '2026-12-10T00:00:00.123456789Z',
  scope: 'shared'
}
const published = snapshotOf(formatMemoryFromNeo4j({ properties: props }))
const pointers = { recordRoot: 'bafkreiroot', recordHead: 'bafkreihead', recordAuthor: 'author', recordHash: snapshotHash(published) }
const recordOf = (changes) => formatMemoryFromNeo4j({ properties: { ...props, ...pointers, ...changes } }).record

test('a memory without a record has none', () => {
  assert.equal(formatMemoryFromNeo4j({ properties: props }).record, null)
})

test('edited compares the memory with the content hash of its record', () => {
  const recordContentHash = contentHash(published)
  assert.deepEqual(recordOf({ recordContentHash }), {
    root: 'bafkreiroot',
    head: 'bafkreihead',
    author: 'author',
    hash: snapshotHash(published),
    withdrawnAt: null,
    edited: false
  })
  assert.equal(recordOf({ recordContentHash, content: 'The loom holds, mended.' }).edited, true)
  assert.equal(recordOf({ recordContentHash, tags: ['a', 'b', 'c'] }).edited, true)
  assert.equal(recordOf({ recordContentHash, timestamp: '2026-12-12T09:30:00Z' }).edited, false)
})

test('a memory published before content hashes compares the whole snapshot hash', () => {
  assert.equal(recordOf({}).edited, false)
  assert.equal(recordOf({ content: 'The loom holds, mended.' }).edited, true)
  assert.equal(recordOf({ timestamp: '2026-12-12T09:30:00Z' }).edited, true)
  assert.equal(recordOf({ recordHash: undefined }).edited, false)
})

test('a published memory that no longer fits the record limits is reported as edited, and formatting never throws', () => {
  const recordContentHash = contentHash(published)
  assert.equal(recordOf({ recordContentHash, content: 'x'.repeat(4001) }).edited, true)
  assert.equal(recordOf({ recordContentHash, category: undefined, importance: undefined }).edited, true)
  assert.equal(recordOf({ category: undefined, importance: Number.NaN }).edited, true)
  assert.equal(recordOf({ recordHash: undefined, content: 'x'.repeat(4001) }).edited, false)
})

test('withdrawnAt passes through', () => {
  assert.equal(recordOf({ recordWithdrawnAt: '2026-12-11T00:00:05.000Z' }).withdrawnAt, '2026-12-11T00:00:05.000Z')
})
