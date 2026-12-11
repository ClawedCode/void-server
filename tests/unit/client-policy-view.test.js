// Settings › Policy: the Test box splits the sample text into plain and highlighted segments.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/policy/policyView.js')

test('highlightSegments marks matches, excepted matches and disabled-rule matches', async () => {
  const { highlightSegments } = await load()
  const text = 'my password and a password manager'
  assert.deepEqual(highlightSegments(text, [
    { ruleId: 'pw', start: 3, end: 11, excepted: false, enabled: true },
    { ruleId: 'pw', start: 18, end: 26, excepted: true, enabled: true }
  ]), [
    { text: 'my ', kind: 'plain', ruleIds: [] },
    { text: 'password', kind: 'match', ruleIds: ['pw'] },
    { text: ' and a ', kind: 'plain', ruleIds: [] },
    { text: 'password', kind: 'excepted', ruleIds: ['pw'] },
    { text: ' manager', kind: 'plain', ruleIds: [] }
  ])
  assert.deepEqual(highlightSegments('abc', [{ ruleId: 'x', start: 0, end: 3, excepted: false, enabled: false }]), [
    { text: 'abc', kind: 'disabled', ruleIds: ['x'] }
  ])
})

test('overlapping matches split at every boundary; an active match wins over excepted or disabled', async () => {
  const { highlightSegments } = await load()
  assert.deepEqual(highlightSegments('abcdef', [
    { ruleId: 'a', start: 0, end: 4, excepted: true, enabled: true },
    { ruleId: 'b', start: 2, end: 6, excepted: false, enabled: true }
  ]), [
    { text: 'ab', kind: 'excepted', ruleIds: ['a'] },
    { text: 'cd', kind: 'match', ruleIds: ['a', 'b'] },
    { text: 'ef', kind: 'match', ruleIds: ['b'] }
  ])
  assert.deepEqual(highlightSegments('', []), [])
  assert.deepEqual(highlightSegments('plain', []), [{ text: 'plain', kind: 'plain', ruleIds: [] }])
})

test('ruleFromForm and formFromRule round-trip, exceptions one per line', async () => {
  const { ruleFromForm, formFromRule, emptyForm } = await load()
  const form = { ...emptyForm(), name: ' Phones ', pattern: '\\d{3}-\\d{4}', flags: ['i'], exceptionsText: 'office 555-0000\n\n  front desk  \n', appliesTo: ['chat'], action: 'revise' }
  const rule = ruleFromForm(form, 'phones')
  assert.deepEqual(rule, { id: 'phones', name: 'Phones', pattern: '\\d{3}-\\d{4}', flags: 'i', exceptions: ['office 555-0000', 'front desk'], appliesTo: ['chat'], action: 'revise', enabled: true })
  assert.deepEqual(ruleFromForm(formFromRule(rule), rule.id), rule)
  assert.equal(ruleFromForm(emptyForm()).id, undefined)
})
