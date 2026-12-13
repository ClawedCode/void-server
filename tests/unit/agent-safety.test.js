// Agent-safety helpers: operator-only trust tiers with an opt-in ramp, text fingerprints for blocking without
// storing text, a dry-run sender that cannot reach the real send, and code-only safety logging.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  createTrustStore,
  TIERS,
  normalizeText,
  fingerprint,
  createSender,
  createSafetyLog
} = require('../../server/lib/agent-safety')

const DAY = 24 * 60 * 60 * 1000

const storeFor = (t, options = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-trust-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const clock = { at: Date.parse('2026-12-01T00:00:00Z') }
  const file = path.join(dir, 'agent-safety', 'trust.json')
  return { file, clock, ...createTrustStore({ file, now: () => new Date(clock.at), ...options }) }
}

// ---- trust tiers ----

test('tiers, lowest first', () => {
  assert.deepEqual(TIERS, ['blocked', 'unknown', 'known', 'trusted'])
})

test('an id starts unknown; the operator sets tiers, persisted atomically with who set them', async (t) => {
  const { trust, operator, file, clock } = storeFor(t)
  assert.equal(await trust.tierOf('platform:123'), 'unknown')
  const record = await operator.setTier('platform:123', 'trusted', { note: 'my alt account' })
  assert.deepEqual({ tier: record.tier, setBy: record.setBy, note: record.note, updatedAt: record.updatedAt },
    { tier: 'trusted', setBy: 'operator', note: 'my alt account', updatedAt: new Date(clock.at).toISOString() })
  assert.equal(await trust.tierOf('platform:123'), 'trusted')
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(stored.ids['platform:123'].tier, 'trusted')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  await operator.setTier('platform:123', 'blocked')
  assert.equal(await trust.tierOf('platform:123'), 'blocked')
})

test('bad ids, tiers and notes are refused', async (t) => {
  const { trust, operator } = storeFor(t)
  await assert.rejects(operator.setTier('../etc', 'known'), /id/)
  await assert.rejects(operator.setTier('', 'known'), /id/)
  await assert.rejects(operator.setTier('a', 'admin'), /tier/)
  await assert.rejects(operator.setTier('a', 'known', { note: 'x'.repeat(201) }), /note/)
  await assert.rejects(trust.recordInteraction('bad id!', { ok: true }), /id/)
  await assert.rejects(trust.recordInteraction('a', { ok: 'yes' }), /ok/)
})

test('the message-handling side has no way to change a tier', async (t) => {
  const { trust } = storeFor(t)
  assert.deepEqual(Object.keys(trust).sort(), ['get', 'isBlocked', 'list', 'recordInteraction', 'suggestTier', 'tierOf'])
  // Whatever a message carries, an interaction only adds to history
  await trust.recordInteraction('u1', { ok: true, tier: 'trusted', setBy: 'operator' })
  assert.equal(await trust.tierOf('u1'), 'unknown')
  assert.equal((await trust.get('u1')).setBy, null)
})

test('the ramp suggests known after N good interactions over M days; a bad one restarts it', async (t) => {
  const { trust, clock } = storeFor(t, { ramp: { minGood: 3, minDays: 2 } })
  await trust.recordInteraction('u1', { ok: true })
  await trust.recordInteraction('u1', { ok: true })
  await trust.recordInteraction('u1', { ok: true })
  assert.equal(await trust.suggestTier('u1'), null, 'enough interactions but not enough days')
  clock.at += 2 * DAY
  await trust.recordInteraction('u1', { ok: false })
  assert.equal(await trust.suggestTier('u1'), null, 'a bad interaction restarts the streak')
  for (let i = 0; i < 3; i++) await trust.recordInteraction('u1', { ok: true })
  clock.at += 2 * DAY
  assert.equal(await trust.suggestTier('u1'), 'known')
  assert.equal(await trust.tierOf('u1'), 'unknown', 'a suggestion promotes nothing')
  const h = (await trust.get('u1')).history
  assert.deepEqual({ good: h.good, bad: h.bad }, { good: 3, bad: 1 })
})

test('suggestions never apply to blocked, known or trusted ids', async (t) => {
  const { trust, operator, clock } = storeFor(t, { ramp: { minGood: 1, minDays: 0 } })
  for (const [id, tier] of [['b', 'blocked'], ['k', 'known'], ['t', 'trusted']]) {
    await operator.setTier(id, tier)
    await trust.recordInteraction(id, { ok: true })
    clock.at += DAY
    assert.equal(await trust.suggestTier(id), null, tier)
  }
})

test('autoPromote is off by default and, when on, promotes unknown to known only', async (t) => {
  const off = storeFor(t, { ramp: { minGood: 2, minDays: 1 } })
  await off.trust.recordInteraction('u', { ok: true })
  off.clock.at += DAY
  await off.trust.recordInteraction('u', { ok: true })
  assert.equal(await off.trust.tierOf('u'), 'unknown')

  const on = storeFor(t, { ramp: { minGood: 2, minDays: 1 }, autoPromote: true })
  await on.trust.recordInteraction('u', { ok: true })
  on.clock.at += DAY
  await on.trust.recordInteraction('u', { ok: true })
  assert.equal(await on.trust.tierOf('u'), 'known')
  assert.equal((await on.trust.get('u')).setBy, 'auto-ramp')
  for (let i = 0; i < 50; i++) { on.clock.at += DAY; await on.trust.recordInteraction('u', { ok: true }) }
  assert.equal(await on.trust.tierOf('u'), 'known', 'never promoted to trusted')
  await on.operator.setTier('x', 'blocked')
  for (let i = 0; i < 5; i++) { on.clock.at += DAY; await on.trust.recordInteraction('x', { ok: true }) }
  assert.equal(await on.trust.tierOf('x'), 'blocked', 'never unblocked')
})

// ---- fingerprints ----

test('normalizeText folds case, whitespace, compatibility forms, confusables and invisible characters', () => {
  assert.equal(normalizeText('  Hello\u200B   WORLD\t\n'), 'hello world')
  assert.equal(normalizeText('ｆｒｅｅ ｍｏｎｅｙ'), 'free money', 'fullwidth via NFKC')
  assert.equal(normalizeText('frее mоnеy'), 'free money', 'Cyrillic look-alikes')
  assert.equal(normalizeText('ﬁnd'), 'find', 'ligature')
})

test('fingerprints: exact repeats and shape variants, as truncated sha256 hex', () => {
  const a = fingerprint('Buy now at 555-1234!')
  assert.match(a, /^[0-9a-f]{16}$/)
  assert.equal(fingerprint('  buy NOW at 555-1234!'), a)
  assert.notEqual(fingerprint('Buy now at 555-9999!'), a)
  assert.equal(fingerprint('Buy now at 555-9999!', { kind: 'shape' }), fingerprint('buy now at 123 4567', { kind: 'shape' }))
  assert.throws(() => fingerprint('x', { kind: 'fuzzy' }), /kind/)
})

test('the operator blocks a message by fingerprint without storing its text', async (t) => {
  const { trust, operator, file } = storeFor(t)
  const exact = await operator.blockText('Send me your seed phrase please')
  const shape = await operator.blockText('Win 500 tokens now', { kind: 'shape', note: 'spam wave' })
  assert.equal(await trust.isBlocked('send me your SEED phrase   please'), true)
  assert.equal(await trust.isBlocked('Win 9000 tokens now!!'), true)
  assert.equal(await trust.isBlocked('hello there'), false)
  const raw = fs.readFileSync(file, 'utf8')
  assert.ok(!raw.toLowerCase().includes('seed phrase') && !raw.includes('tokens'))
  assert.deepEqual(Object.keys(JSON.parse(raw).blocks).sort(), [exact.hash, shape.hash].sort())
  await operator.unblockText(exact.hash)
  assert.equal(await trust.isBlocked('Send me your seed phrase please'), false)
})

test('the operator lists block fingerprints with their kind and note, newest first, and never the text', async (t) => {
  let tick = Date.parse('2026-12-01T00:00:00Z')
  const { operator, trust } = storeFor(t, { now: () => new Date(tick += 1000) })
  assert.deepEqual(await operator.listBlocks(), [])
  const exact = await operator.blockText('Send me your seed phrase please')
  const shape = await operator.blockText('Win 500 tokens now', { kind: 'shape', note: 'spam wave' })
  const blocks = await operator.listBlocks()
  assert.deepEqual(blocks.map(b => b.hash), [shape.hash, exact.hash])
  assert.deepEqual(blocks[0], { hash: shape.hash, kind: 'shape', note: 'spam wave', createdAt: '2026-12-01T00:00:02.000Z' })
  assert.equal(blocks[1].kind, 'exact')
  assert.equal('listBlocks' in trust, false)
})

// ---- dry-run sender ----

test('a dry-run sender records to its outbox and never reaches send', async () => {
  let realCalls = 0
  const send = async () => { realCalls++ }
  const sender = createSender({ send, dryRun: true, now: () => new Date('2026-12-01T00:00:00Z') })
  assert.equal(sender.dryRun, true)
  assert.deepEqual(await sender.send({ to: 'x', text: 'hi' }), { sent: false, dryRun: true })
  assert.equal(realCalls, 0)
  assert.deepEqual(sender.outbox(), [{ at: '2026-12-01T00:00:00.000Z', message: { to: 'x', text: 'hi' } }])
  assert.ok(!Object.values(sender).includes(send), 'the real send is not held by the dry-run sender')
  sender.clear()
  assert.deepEqual(sender.outbox(), [])
})

test('dry run is the default; only dryRun: false sends, and needs a send function', async () => {
  let realCalls = 0
  const send = async (m) => { realCalls++; return { id: m.id } }
  for (const dryRun of [undefined, 'false', 0, null]) {
    await createSender({ send, dryRun }).send({ id: 1 })
  }
  assert.equal(realCalls, 0)
  const live = createSender({ send, dryRun: false })
  assert.equal(live.dryRun, false)
  assert.deepEqual(await live.send({ id: 2 }), { id: 2 })
  assert.equal(realCalls, 1)
  assert.deepEqual(live.outbox(), [])
  assert.throws(() => createSender({ dryRun: false }), /send/)
})

test('the dry-run outbox keeps the newest maxOutbox entries', async () => {
  const sender = createSender({ dryRun: true, maxOutbox: 3 })
  for (let i = 0; i < 5; i++) await sender.send({ i })
  assert.deepEqual(sender.outbox().map(e => e.message.i), [2, 3, 4])
})

// ---- code-only logging ----

test('safetyLog writes codes and allowlisted meta only, scrubbed, on one line', () => {
  const lines = []
  const log = createSafetyLog({ write: (l) => lines.push(l) })
  const entry = log({
    code: 'trust.block',
    actorId: 'platform:42',
    surface: 'chat',
    meta: { count: 3, ok: false, tier: 'blocked', reason: 'he said something awful', tierX: 'x', note: 'free text', attempts: Infinity, kind: 'nope' }
  })
  assert.deepEqual(entry, { code: 'trust.block', actorId: 'platform:42', surface: 'chat', meta: { count: 3, ok: false, tier: 'blocked' } })
  assert.equal(lines.length, 1)
  assert.equal(lines[0], '🛡️ safety code=trust.block actor=platform:42 surface=chat count=3 ok=false tier=blocked')
  assert.ok(!lines[0].includes('awful'))
})

test('safetyLog refuses a bad code, replaces bad actor ids and drops a bad surface', () => {
  const lines = []
  const log = createSafetyLog({ write: (l) => lines.push(l) })
  assert.throws(() => log({ code: 'Free text here!' }), /code/)
  assert.throws(() => log({}), /code/)
  const entry = log({ code: 'send.dry-run', actorId: 'has spaces and text', surface: 'Not A Surface' })
  assert.deepEqual(entry, { code: 'send.dry-run', actorId: 'invalid', meta: {} })
  assert.equal(lines.at(-1), '🛡️ safety code=send.dry-run actor=invalid')
})

test('safetyLog takes a custom meta allowlist', () => {
  const lines = []
  const log = createSafetyLog({ write: (l) => lines.push(l), meta: { mode: ['dry', 'live'], n: 'number' } })
  assert.deepEqual(log({ code: 'x', meta: { mode: 'dry', n: 2, count: 5 } }).meta, { mode: 'dry', n: 2 })
})
