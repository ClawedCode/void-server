const test = require('node:test')
const assert = require('node:assert/strict')
const { HttpError, asyncRoute } = require('../../server/lib/http-error')

test('HttpError carries status and message', () => {
  const e = new HttpError(404, 'nope')
  assert.ok(e instanceof Error)
  assert.equal(e.status, 404)
  assert.equal(e.message, 'nope')
})

test('asyncRoute forwards rejection to next', async () => {
  const err = new HttpError(418, 'teapot'); let got
  await asyncRoute(async () => { throw err })({}, {}, e => { got = e })
  assert.equal(got, err)
})

test('asyncRoute forwards synchronous throws to next', async () => {
  const err = new Error('sync'); let got
  await asyncRoute(() => { throw err })({}, {}, e => { got = e })
  assert.equal(got, err)
})
