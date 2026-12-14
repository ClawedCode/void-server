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
const { isWithdrawnImport } = require('../../server/services/memory-record-state')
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
    edited: false,
    imported: false,
    kept: false,
    keptAt: null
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

test('an imported memory says so, is never reported as edited, and carries its kept mark', () => {
  const recordContentHash = contentHash(published)
  const imported = recordOf({ recordContentHash, source: 'record', content: 'Owner-edited wording.' })
  assert.equal(imported.imported, true)
  assert.equal(imported.edited, false)
  assert.equal(imported.kept, false)
  assert.equal(recordOf({ recordContentHash, content: 'Owner-edited wording.' }).imported, false)
  const kept = recordOf({ source: 'record', recordWithdrawnAt: '2026-12-11T00:00:05.000Z', recordKeptAt: '2026-12-12T00:00:00.000Z' })
  assert.equal(kept.kept, true)
  assert.equal(kept.keptAt, '2026-12-12T00:00:00.000Z')
})

test('isWithdrawnImport: an imported memory with a withdrawn mark and no kept mark, mapped or raw', () => {
  const at = '2026-12-11T00:00:05.000Z'
  const mapped = (changes) => formatMemoryFromNeo4j({ properties: { ...props, ...pointers, ...changes } })
  assert.equal(isWithdrawnImport(mapped({ source: 'record', recordWithdrawnAt: at })), true)
  assert.equal(isWithdrawnImport(mapped({ source: 'record', recordWithdrawnAt: at, recordKeptAt: at })), false)
  assert.equal(isWithdrawnImport(mapped({ source: 'record' })), false)
  assert.equal(isWithdrawnImport(mapped({ recordWithdrawnAt: at })), false, 'an own withdrawn memory stays in recall')
  assert.equal(isWithdrawnImport({ source: 'record', recordWithdrawnAt: at }), true)
  assert.equal(isWithdrawnImport({ source: 'record', recordWithdrawnAt: at, recordKeptAt: at }), false)
  assert.equal(isWithdrawnImport({ source: 'manual', recordWithdrawnAt: at }), false)
  assert.equal(isWithdrawnImport({ source: 'record', record: null, recordWithdrawnAt: at }), true)
  assert.equal(isWithdrawnImport(null), false)
})

test('related memories: withdrawn: false leaves withdrawn imports out in the query, before its LIMIT', async (t) => {
  const { getNeo4jService } = require('../../server/services/neo4j-service')
  const service = getNeo4jService()
  const calls = []
  t.mock.method(service, 'read', async (cypher, params) => { calls.push({ cypher, params }); return [] })
  await service.getRelatedMemories('mem_1', 4, { withdrawn: false })
  await service.getRelatedMemories('mem_1', 4)
  assert.match(calls[0].cypher, /\(\$withdrawn OR NOT \(coalesce\(related\.source, ''\) = 'record' AND \(\(related\.recordWithdrawnAt IS NOT NULL AND related\.recordKeptAt IS NULL\) OR \(related\.canonRemovedAt IS NOT NULL AND coalesce\(related\.scope, ''\) STARTS WITH 'canon:'\)\)\)\)/)
  assert.ok(calls[0].cypher.indexOf('$withdrawn') < calls[0].cypher.indexOf('LIMIT'))
  assert.equal(calls[0].params.withdrawn, false)
  assert.equal(calls[1].params.withdrawn, true, 'the owner\'s related list keeps them')
})
