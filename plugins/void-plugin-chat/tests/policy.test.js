// Peer chat policy: settings, who may take part, text cleaning and the per-peer rate limit (pure functions)
const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeSettings, applySettingsPatch, decide, cleanText, createRateLimiter, isMessageId, LIMITS } = require('../server/policy')

const peer = (overrides = {}) => ({ serverId: 'void-peer0001', verified: false, publicKey: 'key-1', ...overrides })

test('settings start off, for verified peers, and a hand-edited file falls back field by field', () => {
  assert.deepEqual(normalizeSettings(null), { version: 1, enabled: false, inbound: 'verified', maxChars: 2000, perHour: 30, peers: {} })
  const odd = normalizeSettings({ enabled: 'yes', inbound: 'everyone', maxChars: 99999, perHour: 0, peers: { '../x': { block: {} }, 'void-a': { allow: { publicKey: 'k' } }, 'void-b': {} } })
  assert.deepEqual(odd, { version: 1, enabled: false, inbound: 'verified', maxChars: 2000, perHour: 30, peers: { 'void-a': { allow: { publicKey: 'k', at: '' } } } })
})

test('a settings change is checked and reports what changed', () => {
  const current = normalizeSettings(null)
  assert.deepEqual(applySettingsPatch(current, { enabled: true, perHour: 30 }).changed, ['enabled'])
  assert.match(applySettingsPatch(current, { inbound: 'everyone' }).error, /inbound must be one of verified, allowlist/)
  assert.match(applySettingsPatch(current, { maxChars: 50 }).error, /maxChars must be a whole number from 100 to 8000/)
  assert.match(applySettingsPatch(current, { enabled: 1 }).error, /true or false/)
  assert.match(applySettingsPatch(current, { peers: {} }).error, /Unknown settings: peers/)
  assert.match(applySettingsPatch(current, null).error, /object/)
})

test('only verified or explicitly allowed peers take part, a block wins, and an allow is bound to the key', () => {
  const off = normalizeSettings(null)
  assert.equal(decide(off, peer({ verified: true })).reason, 'off')

  const on = { ...off, enabled: true }
  assert.deepEqual(decide(on, peer({ verified: true })), { allowed: true, reason: 'verified', explicit: false })
  assert.deepEqual(decide(on, peer()), { allowed: false, reason: 'not-verified', explicit: false })

  const allowed = { ...on, peers: { 'void-peer0001': { allow: { publicKey: 'key-1' } } } }
  assert.deepEqual(decide(allowed, peer()), { allowed: true, reason: 'allowed', explicit: true })
  assert.equal(decide(allowed, peer({ publicKey: 'key-2' })).reason, 'key-changed')
  // A verified peer whose key changed is verified again by the federation (its trust was reset with the key)
  assert.equal(decide(allowed, peer({ publicKey: 'key-2', verified: true })).allowed, true)

  const allowlist = { ...on, inbound: 'allowlist' }
  assert.equal(decide(allowlist, peer({ verified: true })).reason, 'not-allowed')
  assert.equal(decide({ ...allowlist, peers: allowed.peers }, peer()).allowed, true)

  const blocked = { ...on, peers: { 'void-peer0001': { allow: { publicKey: 'key-1' }, block: { at: 'now' } } } }
  assert.equal(decide(blocked, peer({ verified: true })).reason, 'blocked')
})

test('text is kept as plain text without control, bidi or invisible characters', () => {
  assert.equal(cleanText('  hello\r\nworld\u0007  '), 'hello\nworld')
  assert.equal(cleanText('pay \u202Eevil\u202C now'), 'pay evil now')
  assert.equal(cleanText('in\u200Bvis\u2060ible\uFEFF'), 'invisible')
  assert.equal(cleanText('a\n\n\n\n\n\nb'), 'a\n\n\nb')
  assert.equal(cleanText('tag\u{E0041}s'), 'tags')
  // An emoji sequence keeps its zero-width joiner; tabs stay
  assert.equal(cleanText('\u{1F469}\u200D\u{1F4BB}\tok'), '\u{1F469}\u200D\u{1F4BB}\tok')
  assert.equal(cleanText('é'), 'é')
  assert.equal(cleanText(42), '')
  assert.equal(cleanText('<b>bold</b> {{x}}'), '<b>bold</b> {{x}}')
})

test('the rate limit holds per peer, per minute and per hour', () => {
  let now = 0
  const limiter = createRateLimiter({ now: () => now })
  for (let i = 0; i < LIMITS.perMinute; i++) assert.equal(limiter.take('a', 30), true)
  assert.equal(limiter.take('a', 30), false)
  assert.equal(limiter.take('b', 30), true)
  now += 61_000
  assert.equal(limiter.take('a', 30), true)
  // An hour's allowance is spent across minutes
  const hourly = createRateLimiter({ now: () => now })
  for (let i = 0; i < 3; i++) { assert.equal(hourly.take('c', 3), true); now += 61_000 }
  assert.equal(hourly.take('c', 3), false)
  now += 3_600_000
  assert.equal(hourly.take('c', 3), true)
})

test('message ids are the shape senders make', () => {
  assert.equal(isMessageId('m-lzx1k2a3-0123456789ab'), true)
  for (const id of ['m-x-0123456789ab', '../m-lzx1k2a3-0123456789ab', 'm-LZX1K2A3-0123456789ab', null]) assert.equal(isMessageId(id), false, String(id))
})
