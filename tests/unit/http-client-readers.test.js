const test = require('node:test')
const assert = require('node:assert/strict')
const { Readable } = require('stream')
const { readCapped, readCappedText, parseJson, BodyTooLargeError } = require('../../server/lib/http-client')
const { toNumber } = require('../../server/lib/neo4j-number')
const { normalizeProperties } = require('../../server/services/neo4j-export')

test('readCapped returns the body as a Buffer within the cap, from a Response or a Node stream', async () => {
  assert.equal((await readCapped(new Response('hello'), 5)).toString(), 'hello')
  const streamed = { headers: new Headers(), body: Readable.from([Buffer.from('ab'), Buffer.from('cd')]) }
  assert.equal((await readCapped(streamed, 4)).toString(), 'abcd')
  assert.equal((await readCapped({ headers: new Headers() }, 4)).length, 0, 'no body')
})

test('readCapped rejects with BodyTooLargeError on a declared or an actual overrun, without reading on', async () => {
  const declared = new Response('x', { headers: { 'content-length': '999' } })
  await assert.rejects(readCapped(declared, 10), (err) => err instanceof BodyTooLargeError && err.message === 'larger than 10 bytes' && err.maxBytes === 10)
  await assert.rejects(readCapped(new Response('x'.repeat(11)), 10), BodyTooLargeError)
  const stream = Readable.from([Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8)])
  await assert.rejects(readCapped({ headers: new Headers(), body: stream }, 10), BodyTooLargeError)
  assert.equal(stream.destroyed, true, 'the stream is torn down')
})

test('readCapped leaves other stream errors as they are', async () => {
  const body = new Readable({ read() { this.destroy(new Error('reset')) } })
  await assert.rejects(readCapped({ headers: new Headers(), body }, 10), /reset/)
  await assert.rejects(readCappedText({ headers: new Headers(), body: new Readable({ read() { this.destroy(new Error('reset')) } }) }, 10), /reset/)
})

test('readCappedText is text within the cap and null (not a rejection) over it', async () => {
  assert.equal(await readCappedText(new Response('héllo'), 100), 'héllo')
  assert.equal(await readCappedText(new Response('x'.repeat(11)), 10), null)
  assert.equal(await readCappedText(new Response('x', { headers: { 'content-length': '999' } }), 10), null)
})

test('parseJson answers { value } or null, so a literal null is told apart from bad JSON', () => {
  assert.deepEqual(parseJson('{"a":1}'), { value: { a: 1 } })
  assert.deepEqual(parseJson('null'), { value: null })
  assert.equal(parseJson('{"a":'), null)
})

test('toNumber reads driver integers, their JSON form, BigInt, numbers and strings', () => {
  assert.equal(toNumber({ toNumber: () => 7 }), 7)
  assert.equal(toNumber({ low: 5, high: 0 }), 5)
  assert.equal(toNumber({ low: -5, high: -1 }), -5)
  assert.equal(toNumber({ low: 0, high: 1 }), 2 ** 32)
  assert.equal(toNumber({ low: 9 }), 9)
  assert.equal(toNumber(10n), 10)
  assert.equal(toNumber(3.5), 3.5)
  assert.equal(toNumber('12'), 12)
  assert.equal(toNumber(0), 0)
})

test('toNumber gives the fallback (null unless asked) for missing and non-numeric values', () => {
  assert.equal(toNumber(null), null)
  assert.equal(toNumber(undefined), null)
  assert.equal(toNumber('abc'), null)
  assert.equal(toNumber(null, 0), 0)
  assert.equal(toNumber(undefined, 0), 0)
  assert.equal(toNumber('abc', 0), 0)
  assert.equal(toNumber(4, 0), 4)
})

test('graph export turns driver integers into numbers through the shared toNumber', () => {
  assert.deepEqual(normalizeProperties({ n: { low: 3, high: 0 }, big: 5n, nested: { c: { low: 9, high: 0 } } }), { n: 3, big: 5, nested: { c: 9 } })
})
