const test = require('node:test')
const assert = require('node:assert/strict')
const { HttpError } = require('../../server/lib/http-error')

test('HttpError carries status and message', () => {
  const e = new HttpError(404, 'nope')
  assert.ok(e instanceof Error)
  assert.equal(e.status, 404)
  assert.equal(e.message, 'nope')
})
