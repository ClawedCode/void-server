// Pure helpers of the Peer Chat page (client/lib/peerChat.js).
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../client/lib/peerChat.js')

test('delivered only when sent; unconfirmed is a warning to send again, a refusal an error', async () => {
  const { deliveryOf } = await load()
  const out = (fields) => ({ dir: 'out', at: new Date().toISOString(), ...fields })
  assert.equal(deliveryOf({ dir: 'in' }), null)
  assert.deepEqual(deliveryOf(out({ status: 'sent', transport: 'direct' })), { text: 'Delivered to their server', tone: 'muted', canRetry: false })
  assert.match(deliveryOf(out({ status: 'sent', transport: 'relay' })).text, /through the relay/)
  const unconfirmed = deliveryOf(out({ status: 'failed', code: 'unconfirmed' }))
  assert.deepEqual([unconfirmed.tone, unconfirmed.canRetry], ['warning', true])
  assert.match(unconfirmed.text, /^Not confirmed/)
  const refused = deliveryOf(out({ status: 'failed', code: 'not-accepted' }))
  assert.deepEqual([refused.tone, refused.canRetry], ['error', true])
  assert.equal(deliveryOf(out({ status: 'failed', code: 'something-new', error: 'Their words' })).text, 'Their words')
  // Left "sending" past the send timeout: offered again
  assert.equal(deliveryOf(out({ status: 'sending', at: new Date(Date.now() - 3 * 60 * 1000).toISOString() })).canRetry, true)
})

test('characters are counted as the server counts them: an emoji is one', async () => {
  const { charCount } = await load()
  assert.equal(charCount('a\u{1F30A}字', 2000), '3 / 2000')
})
