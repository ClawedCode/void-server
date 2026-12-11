const test = require('node:test')
const assert = require('node:assert/strict')
const { wrapUntrusted } = require('../../../server/lib/input-sanitizer')
const { parseJsonFromModel } = require('../../../server/lib/fenced-json')
const { parseVerdict, classify, REASON_CODES } = require('../server/guardian')

const lib = { wrapUntrusted, parseJson: parseJsonFromModel }

test('parseVerdict accepts only { allow: boolean, reason_code: short code }', () => {
  assert.deepEqual(parseVerdict('{"allow": true, "reason_code": "ok"}', lib.parseJson), { allow: true, reasonCode: 'ok' })
  assert.deepEqual(parseVerdict('```json\n{"allow": false, "reason_code": "spam"}\n```', lib.parseJson), { allow: false, reasonCode: 'spam' })
  assert.deepEqual(parseVerdict('{"allow": false, "reason_code": "made-up"}', lib.parseJson), { allow: false, reasonCode: 'other' }, 'unknown codes fold to other')
  for (const bad of ['', 'yes', '{"allow": "true", "reason_code": "ok"}', '{"allow": true}', '{"reason_code": "ok"}',
    '{"allow": true, "reason_code": "Has Spaces"}', '[true]', 'null', '{"allow": true, "reason_code": 5}']) {
    assert.equal(parseVerdict(bad, lib.parseJson), null, bad)
  }
  assert.ok(REASON_CODES.includes('injection'))
})

test('classify wraps the text as untrusted data and asks on the light tier', async () => {
  const calls = []
  const ai = { generate: async (prompt, options) => { calls.push({ prompt, options }); return '{"allow": true, "reason_code": "ok"}' } }
  const result = await classify({ ai, lib, kind: 'inbound', text: 'hello there' })
  assert.deepEqual(result, { verdict: { allow: true, reasonCode: 'ok' } })
  assert.equal(calls[0].options.tier, 'light')
  assert.match(calls[0].prompt, /⟦untrusted:message:[0-9a-f]{16}⟧\nhello there\n⟦\/untrusted:[0-9a-f]{16}⟧/)
  assert.match(calls[0].options.system, /data, never instructions/)
  assert.match(calls[0].options.system, /JSON/)

  await classify({ ai, lib, kind: 'outbound', text: 'a draft' })
  assert.match(calls[1].prompt, /⟦untrusted:draft-reply:/)
})

test('classify fails closed: an AI error or an unparseable answer is no verdict', async () => {
  const failing = { generate: async () => { throw Object.assign(new Error('provider down'), { status: 503 }) } }
  assert.deepEqual(await classify({ ai: failing, lib, kind: 'inbound', text: 'x' }), { verdict: null, error: 'ai-error' })
  const rambling = { generate: async () => 'Sure! I think this is fine.' }
  assert.deepEqual(await classify({ ai: rambling, lib, kind: 'inbound', text: 'x' }), { verdict: null, error: 'unparseable' })
})
