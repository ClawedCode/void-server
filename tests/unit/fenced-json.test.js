const test = require('node:test')
const assert = require('node:assert/strict')
const { parseJsonFromModel } = require('../../server/lib/fenced-json')

test('parseJsonFromModel parses bare and fenced JSON', () => {
  assert.deepEqual(parseJsonFromModel('{"a":1}'), { ok: true, value: { a: 1 } })
  assert.deepEqual(parseJsonFromModel('```json\n{"a":1}\n```'), { ok: true, value: { a: 1 } })
  assert.deepEqual(parseJsonFromModel(' [1,2] '), { ok: true, value: [1, 2] })
  assert.deepEqual(parseJsonFromModel('  ```\n[1, 2]\n```  '), { ok: true, value: [1, 2] })
  assert.deepEqual(parseJsonFromModel('"text"'), { ok: true, value: 'text' })
})

test('parseJsonFromModel finds a fenced block after leading prose', () => {
  const reply = 'Sure! Here is the result:\n\n```json\n{"name": "x", "tags": ["a"]}\n```\n\nLet me know if you need more.'
  assert.deepEqual(parseJsonFromModel(reply), { ok: true, value: { name: 'x', tags: ['a'] } })
})

test('parseJsonFromModel finds an unfenced object or array inside prose', () => {
  assert.deepEqual(parseJsonFromModel('The answer is {"a": {"b": "}"}} - hope that helps {x}'), { ok: true, value: { a: { b: '}' } } })
  assert.deepEqual(parseJsonFromModel('Items: [1, [2, 3]] done.'), { ok: true, value: [1, [2, 3]] })
  assert.deepEqual(parseJsonFromModel('Escaped: {"q": "say \\"hi\\" }"} end'), { ok: true, value: { q: 'say "hi" }' } })
})

test('parseJsonFromModel reports failure without throwing', () => {
  for (const bad of ['', 'not json', '{oops}', '```json\n{bad\n```', undefined, null, 7, '{"open": true']) {
    assert.deepEqual(parseJsonFromModel(bad), { ok: false }, String(bad))
  }
})
