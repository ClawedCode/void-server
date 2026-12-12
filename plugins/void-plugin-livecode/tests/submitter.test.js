// Submitter ids: random, issued and signed by the server, with the time they were issued.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createSubmitterIds, readCookie } = require('../server/submitter')

const ids = createSubmitterIds({ secret: 'a'.repeat(64), now: () => 1_700_000_000_000 })

test('an issued id reads back with its issue time', () => {
  const issued = ids.issue()
  assert.match(issued.id, /^[0-9a-f]{24}$/)
  assert.equal(issued.issuedAt, 1_700_000_000_000)
  assert.deepEqual(ids.read(issued.value), { id: issued.id, issuedAt: issued.issuedAt })
  assert.notEqual(ids.issue().id, issued.id)
})

test('a forged, altered or foreign value reads as null', () => {
  const { value } = ids.issue()
  const [id, at, sig] = value.split('.')
  assert.equal(ids.read(`${'0'.repeat(24)}.${at}.${sig}`), null, 'chosen id')
  assert.equal(ids.read(`${id}.${(Number.parseInt(at, 36) - 1000).toString(36)}.${sig}`), null, 'backdated')
  assert.equal(ids.read(`${id}.${at}.${sig.slice(0, -1)}x`), null)
  assert.equal(createSubmitterIds({ secret: 'b'.repeat(64) }).read(value), null, 'another install')
  for (const bad of [undefined, null, '', 'x', 'a.b', `${value}.extra`, '\u00E9'.repeat(80)]) assert.equal(ids.read(bad), null, String(bad))
})

test('address hashes are stable per install and never the address itself', () => {
  assert.equal(ids.ipHash('203.0.113.7'), ids.ipHash('203.0.113.7'))
  assert.notEqual(ids.ipHash('203.0.113.7'), ids.ipHash('203.0.113.8'))
  assert.match(ids.ipHash('203.0.113.7'), /^[0-9a-f]{16}$/)
  assert.notEqual(createSubmitterIds({ secret: 'b'.repeat(64) }).ipHash('203.0.113.7'), ids.ipHash('203.0.113.7'))
})

test('readCookie finds one cookie in a Cookie header', () => {
  assert.equal(readCookie('a=1; livecode_sid=abc.def; b=2', 'livecode_sid'), 'abc.def')
  assert.equal(readCookie('xlivecode_sid=1', 'livecode_sid'), null)
  assert.equal(readCookie(undefined, 'livecode_sid'), null)
})
