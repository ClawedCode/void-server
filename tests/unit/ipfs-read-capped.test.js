// readCapped: collect a stream, give up as soon as it passes the cap.
const test = require('node:test')
const assert = require('node:assert/strict')
const { Readable } = require('stream')
const { readCapped } = require('../../server/services/ipfs-service')

test('a stream over the cap rejects with TOO_LARGE and is destroyed', async () => {
  const stream = Readable.from([Buffer.alloc(40000), Buffer.alloc(40000)])
  await assert.rejects(readCapped(stream, 65536), (err) => err.code === 'TOO_LARGE')
  assert.equal(stream.destroyed, true)
})

test('a small stream resolves to its bytes', async () => {
  const bytes = Buffer.alloc(100, 7)
  assert.deepEqual(await readCapped(Readable.from([bytes]), 65536), bytes)
})
