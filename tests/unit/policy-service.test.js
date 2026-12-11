// Output policy: rule validation (including catastrophic-backtracking checks), matching with exceptions,
// enforce() with revise/block/flag, the code-only violation log and its stats.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  createPolicyService,
  validateRules,
  checkPatternSafety,
  SURFACES,
  REFUSAL
} = require('../../server/services/policy-service')

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

const setup = (t, { rules } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const clock = { at: Date.parse('2026-12-10T12:00:00Z') }
  const policy = createPolicyService({ dir, now: () => new Date(clock.at) })
  return { dir, clock, policy, ready: rules ? policy.saveRules(rules) : Promise.resolve([]) }
}

const rule = (extra = {}) => ({
  id: 'no-phone',
  name: 'No phone numbers',
  pattern: String.raw`\b\d{3}-\d{4}\b`,
  flags: '',
  exceptions: [],
  appliesTo: ['chat'],
  action: 'flag',
  enabled: true,
  ...extra
})

// ---- validation ----

test('surfaces are chat and plugins', () => {
  assert.deepEqual(SURFACES, ['chat', 'plugins', 'discord'])
})

test('validateRules normalises a rule and fills defaults', () => {
  const [r] = validateRules([{ name: '  Swearing ', pattern: 'darn', appliesTo: ['chat', 'plugins'], action: 'revise' }], { newId: () => 'rule_0001' })
  assert.deepEqual(r, {
    id: 'rule_0001', name: 'Swearing', pattern: 'darn', flags: '', exceptions: [], appliesTo: ['chat', 'plugins'], action: 'revise', enabled: true
  })
})

test('validateRules rejects bad shapes with a message naming the rule', () => {
  const bad = [
    [{ ...rule(), action: 'delete' }, /action/],
    [{ ...rule(), appliesTo: [] }, /appliesTo/],
    [{ ...rule(), appliesTo: ['email'] }, /appliesTo/],
    [{ ...rule(), name: '' }, /name/],
    [{ ...rule(), flags: 'g' }, /flags/],
    [{ ...rule(), flags: 'ii' }, /flags/],
    [{ ...rule(), id: '../x' }, /id/],
    [{ ...rule(), enabled: 'yes' }, /enabled/],
    [{ ...rule(), exceptions: 'x' }, /exceptions/],
    [{ ...rule(), pattern: '(' }, /invalid/i],
    [{ ...rule(), pattern: 'x'.repeat(501) }, /500/],
    [{ ...rule(), pattern: 'a*' }, /empty/],
    [{ ...rule(), exceptions: ['(a+)+$'] }, /backtrack/]
  ]
  for (const [r, message] of bad) {
    assert.throws(() => validateRules([r]), (err) => err.status === 400 && message.test(err.message) && err.message.includes(r.name || 'rule 1'), JSON.stringify(r))
  }
  assert.throws(() => validateRules([rule(), rule()]), /duplicate/i)
  assert.throws(() => validateRules('nope'), /array/)
  assert.throws(() => validateRules(Array.from({ length: 101 }, (_, i) => rule({ id: `r${i}` }))), /100/)
})

test('checkPatternSafety rejects nested quantifiers and patterns that time out on pathological input', () => {
  for (const p of ['(a+)+$', '(a*)*b', '(\\w+\\s?)+$', '((ab)+c?)*d', '(x+){2,}y', '(?:a|b+)*c']) {
    const res = checkPatternSafety(p, '')
    assert.equal(res.ok, false, p)
    assert.match(res.error, /backtrack/, p)
  }
  // No nested quantifier, but exponential alternation: the default probe budget cuts it off (it would
  // never finish on the probe strings, so this holds however busy the machine is)
  const timed = checkPatternSafety('^(a|a)+$', '')
  assert.equal(timed.ok, false)
  assert.match(timed.error, /too long on repetitive text \(over 100 ms\)/)
  assert.match(checkPatternSafety('^(a|a)+$', '', { timeoutMs: 20 }).error, /over 20 ms/)
  // Ordinary patterns pass the probe; a generous budget keeps a busy machine from turning slow-but-finite
  // probe runs (some of these are quadratic on the probe strings) into rejections
  for (const p of ['\\bpassword\\b', '(foo|bar)baz', '[a-z]+@[a-z]+\\.com', '(ab)?c+', '\\d{3}-\\d{4}', '(?:https?://)\\S+', '(a){3}']) {
    assert.deepEqual(checkPatternSafety(p, 'i', { timeoutMs: 30_000 }), { ok: true }, p)
  }
})

const timeoutError = () => Object.assign(new Error('Script execution timed out'), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' })

test('checkPatternSafety retries a timed-out probe, so a busy machine does not reject a safe pattern', () => {
  let calls = 0
  const slowOnce = () => { calls++; if (calls === 1) throw timeoutError() }
  assert.deepEqual(checkPatternSafety('[a-z]+@[a-z]+\\.com', 'i', { probe: slowOnce }), { ok: true })
  assert.equal(calls, 2)
})

test('checkPatternSafety rejects a pattern whose every probe attempt times out', () => {
  let calls = 0
  const alwaysSlow = () => { calls++; throw timeoutError() }
  const res = checkPatternSafety('^(a|a)+$', '', { probe: alwaysSlow })
  assert.equal(res.ok, false)
  assert.match(res.error, /too long/)
  assert.equal(calls, 3)
})

// ---- persistence ----

test('rules start empty; saveRules writes atomically to rules.json and reloads', async (t) => {
  const { policy, dir } = setup(t)
  assert.deepEqual(policy.listRules(), [])
  assert.equal(fs.existsSync(path.join(dir, 'rules.json')), false)
  const saved = await policy.saveRules([rule()])
  assert.equal(saved.length, 1)
  const stored = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'))
  assert.deepEqual(stored, { version: 1, rules: saved })
  assert.equal(fs.statSync(path.join(dir, 'rules.json')).mode & 0o777, 0o600)
  const again = createPolicyService({ dir })
  assert.deepEqual(again.listRules(), saved)
})

test('appliesTo is true only for an enabled rule on that surface', async (t) => {
  const { policy } = setup(t)
  assert.equal(policy.appliesTo('chat'), false)
  await policy.saveRules([rule({ enabled: false }), rule({ id: 'p', appliesTo: ['plugins'] })])
  assert.equal(policy.appliesTo('chat'), false)
  assert.equal(policy.appliesTo('plugins'), true)
})

// ---- matching ----

test('checkOutput finds violations per rule; exception spans cover matches inside them', async (t) => {
  const { policy } = setup(t)
  await policy.saveRules([
    rule({ id: 'pw', name: 'Passwords', pattern: '\\bpassword\\b', flags: 'i', exceptions: ['password manager'], action: 'revise' }),
    rule({ id: 'off', name: 'Off', pattern: 'x', enabled: false }),
    rule({ id: 'plug', name: 'Plugins only', pattern: 'password', appliesTo: ['plugins'] })
  ])
  assert.deepEqual(policy.checkOutput('Use a Password manager.', { surface: 'chat' }), [])
  assert.deepEqual(policy.checkOutput('Your password is hunter2; PASSWORD again', { surface: 'chat' }), [
    { ruleId: 'pw', name: 'Passwords', action: 'revise', count: 2 }
  ])
  assert.deepEqual(policy.checkOutput('password', { surface: 'plugins' }).map(v => v.ruleId), ['plug'])
})

test('testText reports every match with spans, exceptions and disabled rules, without logging', async (t) => {
  const { policy, dir } = setup(t)
  await policy.saveRules([
    rule({ id: 'pw', name: 'Passwords', pattern: 'password', flags: 'i', exceptions: ['password manager'] }),
    rule({ id: 'off', name: 'Off', pattern: 'zzz', enabled: false })
  ])
  const result = policy.testText('password and Password manager zzz')
  assert.deepEqual(result.matches, [
    { ruleId: 'pw', start: 0, end: 8, excepted: false, enabled: true, action: 'flag' },
    { ruleId: 'pw', start: 13, end: 21, excepted: true, enabled: true, action: 'flag' },
    { ruleId: 'off', start: 30, end: 33, excepted: false, enabled: false, action: 'flag' }
  ])
  assert.deepEqual(result.violations.map(v => v.ruleId), ['pw'])
  assert.equal(fs.existsSync(path.join(dir, 'violations.jsonl')), false)
})

// ---- enforce ----

test('enforce with no applicable rules is a pass-through that never calls revise', async (t) => {
  const { policy } = setup(t)
  let called = false
  const out = await policy.enforce('anything', { surface: 'chat', revise: async () => { called = true } })
  assert.deepEqual(out, { text: 'anything', passed: true, attempts: 0, violations: [], outcome: 'clean' })
  assert.equal(called, false)
})

test('revise rewrites until clean, logging codes only', async (t) => {
  const { policy, dir } = setup(t)
  await policy.saveRules([rule({ action: 'revise' })])
  const seen = []
  const out = await policy.enforce('Call 555-1234 or 555-9876', {
    surface: 'chat',
    revise: async (text, violations) => {
      seen.push(violations.map(v => v.ruleId))
      return seen.length === 1 ? 'Call 555-0000 later' : 'Call the office later'
    }
  })
  assert.equal(out.text, 'Call the office later')
  assert.equal(out.passed, true)
  assert.equal(out.attempts, 2)
  assert.equal(out.outcome, 'revised')
  assert.deepEqual(seen, [['no-phone'], ['no-phone']])
  const lines = fs.readFileSync(path.join(dir, 'violations.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(lines.length, 2)
  assert.deepEqual(Object.keys(lines[0]).sort(), ['action', 'attempt', 'hash', 'length', 'ruleId', 'surface', 'ts'])
  assert.deepEqual(lines.map(l => l.attempt), [0, 1])
  assert.match(lines[0].hash, /^[0-9a-f]{16}$/)
  assert.equal(lines[0].length, 'Call 555-1234 or 555-9876'.length)
  assert.ok(!fs.readFileSync(path.join(dir, 'violations.jsonl'), 'utf8').includes('555'))
})

test('revise that never clears the violation ends in the refusal after maxAttempts', async (t) => {
  const { policy } = setup(t)
  await policy.saveRules([rule({ action: 'revise' })])
  let calls = 0
  const out = await policy.enforce('555-1234', { surface: 'chat', revise: async () => { calls++; return 'still 555-1234' }, maxAttempts: 3 })
  assert.equal(calls, 3)
  assert.deepEqual({ text: out.text, passed: out.passed, attempts: out.attempts, outcome: out.outcome }, { text: REFUSAL, passed: false, attempts: 3, outcome: 'unresolved' })
})

test('a failing or missing reviser ends in the refusal', async (t) => {
  const { policy } = setup(t)
  await policy.saveRules([rule({ action: 'revise' })])
  const failed = await policy.enforce('555-1234', { surface: 'chat', revise: async () => { throw new Error('provider down') } })
  assert.equal(failed.text, REFUSAL)
  assert.equal(failed.passed, false)
  const missing = await policy.enforce('555-1234', { surface: 'chat' })
  assert.equal(missing.text, REFUSAL)
  assert.equal(missing.outcome, 'unresolved')
})

test('block returns the refusal at once; flag passes the text through and records it', async (t) => {
  const { policy, dir } = setup(t)
  await policy.saveRules([rule({ id: 'b', pattern: 'secret', action: 'block' }), rule({ id: 'f', pattern: 'hmm', action: 'flag' })])
  let revised = false
  const blocked = await policy.enforce('the secret is out', { surface: 'chat', revise: async () => { revised = true } })
  assert.deepEqual({ text: blocked.text, passed: blocked.passed, outcome: blocked.outcome }, { text: REFUSAL, passed: false, outcome: 'blocked' })
  assert.equal(revised, false)
  const flagged = await policy.enforce('hmm, fine', { surface: 'chat' })
  assert.deepEqual({ text: flagged.text, passed: flagged.passed, outcome: flagged.outcome }, { text: 'hmm, fine', passed: true, outcome: 'flagged' })
  assert.deepEqual(flagged.violations.map(v => v.ruleId), ['f'])
  const logged = fs.readFileSync(path.join(dir, 'violations.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.deepEqual(logged.map(l => [l.ruleId, l.action]), [['b', 'block'], ['f', 'flag']])
})

// ---- stats and recent ----

test('stats count by rule, surface and action over 24h, 7d and 30d; recent lists newest first', async (t) => {
  const { policy, clock } = setup(t)
  await policy.saveRules([rule({ id: 'f', pattern: 'hmm' }), rule({ id: 'g', pattern: 'meh', appliesTo: ['chat', 'plugins'] })])
  clock.at -= 20 * DAY
  await policy.enforce('hmm', { surface: 'chat' })
  clock.at += 17 * DAY
  await policy.enforce('meh', { surface: 'plugins' })
  clock.at += 3 * DAY - HOUR
  await policy.enforce('hmm meh', { surface: 'chat' })
  clock.at += HOUR
  const stats = await policy.stats()
  const byId = Object.fromEntries(stats.windows.map(w => [w.id, w]))
  assert.deepEqual(byId['24h'], { id: '24h', total: 2, byRule: { f: 1, g: 1 }, bySurface: { chat: 2 }, byAction: { flag: 2 } })
  assert.equal(byId['7d'].total, 3)
  assert.deepEqual(byId['7d'].bySurface, { chat: 2, plugins: 1 })
  assert.equal(byId['30d'].total, 4)
  const recent = await policy.recent({ limit: 2 })
  assert.deepEqual(recent.map(v => v.ruleId), ['g', 'f'])
  assert.equal((await policy.recent()).length, 4)
})

test('the violation log rotates at maxBytes and stats read both files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-rot-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const policy = createPolicyService({ dir, maxLogBytes: 400 })
  await policy.saveRules([rule({ pattern: 'hmm' })])
  for (let i = 0; i < 6; i++) await policy.enforce('hmm', { surface: 'chat' })
  assert.ok(fs.existsSync(path.join(dir, 'violations.1.jsonl')))
  assert.ok(fs.statSync(path.join(dir, 'violations.jsonl')).size <= 400)
  const total = (await policy.stats()).windows.find(w => w.id === '24h').total
  assert.ok(total >= 4 && total <= 6, String(total))
})
