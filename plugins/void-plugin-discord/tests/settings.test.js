const test = require('node:test')
const assert = require('node:assert/strict')
const { DEFAULT_SETTINGS, normalizeSettings, applyPatch, isAllowlisted } = require('../server/settings')

const GUILD = '111111111111111111'
const CH = '222222222222222222'

test('defaults see nothing: disabled, dry run, empty allowlist, no unprompted messages, text not stored', () => {
  assert.equal(DEFAULT_SETTINGS.enabled, false)
  assert.equal(DEFAULT_SETTINGS.dryRun, true)
  assert.equal(DEFAULT_SETTINGS.guildId, '')
  assert.deepEqual(DEFAULT_SETTINGS.channels, [])
  assert.equal(DEFAULT_SETTINGS.unprompted.enabled, false)
  assert.equal(DEFAULT_SETTINGS.storeText, false)
  assert.equal(DEFAULT_SETTINGS.templateId, 'discord-presence')
})

test('normalizeSettings fills defaults and drops unknown or invalid stored values', () => {
  const s = normalizeSettings({ enabled: 'yes', channels: ['x', CH], unprompted: { baseProbability: 9 }, token: 'never-here', extra: 1 })
  assert.equal(s.enabled, false)
  assert.deepEqual(s.channels, [CH])
  assert.equal(s.unprompted.baseProbability, DEFAULT_SETTINGS.unprompted.baseProbability)
  assert.equal('token' in s, false)
  assert.equal('extra' in s, false)
})

test('applyPatch validates each key and merges nested objects', () => {
  const { value } = applyPatch(DEFAULT_SETTINGS, { guildId: GUILD, channels: [CH, CH], unprompted: { enabled: true, cooldownMinutes: 120 }, rateLimits: { channel: { capacity: 3 } } })
  assert.equal(value.guildId, GUILD)
  assert.deepEqual(value.channels, [CH], 'duplicates removed')
  assert.equal(value.unprompted.enabled, true)
  assert.equal(value.unprompted.cooldownMinutes, 120)
  assert.equal(value.unprompted.baseProbability, DEFAULT_SETTINGS.unprompted.baseProbability)
  assert.equal(value.rateLimits.channel.capacity, 3)
  assert.equal(value.rateLimits.channel.refillPerMinute, DEFAULT_SETTINGS.rateLimits.channel.refillPerMinute)
})

test('applyPatch refuses bad values with a message and unknown keys', () => {
  const bad = [
    { guildId: 'abc' },
    { channels: ['123'] },
    { channels: 'x' },
    { enabled: 'true' },
    { name: 'x'.repeat(40) },
    { name: 'bad\nname' },
    { templateId: '../x' },
    { unprompted: { baseProbability: 0.9 } },
    { unprompted: { decay: 2 } },
    { unprompted: { cooldownMinutes: 1 } },
    { rateLimits: { global: { capacity: 0 } } },
    { rateLimits: { other: {} } },
    { token: 'abc' },
    null
  ]
  for (const patch of bad) {
    const result = applyPatch(DEFAULT_SETTINGS, patch)
    assert.equal(typeof result.error, 'string', JSON.stringify(patch))
    assert.equal(result.value, undefined)
  }
})

test('applyPatch reports which keys changed', () => {
  const { changed } = applyPatch(DEFAULT_SETTINGS, { enabled: true, dryRun: true, unprompted: { enabled: true } })
  assert.deepEqual(changed, ['enabled', 'unprompted'])
})

test('isAllowlisted needs the configured guild and a listed channel; DMs never pass', () => {
  const s = { ...DEFAULT_SETTINGS, guildId: GUILD, channels: [CH] }
  assert.equal(isAllowlisted(s, { guildId: GUILD, channelId: CH }), true)
  assert.equal(isAllowlisted(s, { guildId: GUILD, channelId: '333333333333333333' }), false)
  assert.equal(isAllowlisted(s, { guildId: '444444444444444444', channelId: CH }), false)
  assert.equal(isAllowlisted(s, { guildId: null, channelId: CH }), false)
  assert.equal(isAllowlisted(DEFAULT_SETTINGS, { guildId: '', channelId: '' }), false)
})
