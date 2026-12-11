// Creations: the status machine (rendering -> rendered | failed; approve, reject, export) and the
// JSON store under the plugin's data directory.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { applyRender, transition, createCreationStore, newCreationId } = require('../server/creations')
const { readJson, writeJsonAtomic } = require('../../../server/lib/atomic-json')
const { resolveInside, assertSafeId } = require('../../../server/lib/safe-path')

const lib = { readJson, writeJsonAtomic, resolveInside, assertSafeId }
const NOW = '2026-01-01T00:00:00.000Z'
const base = (extra = {}) => ({ id: 'c-1', status: 'rendering', renderId: 'r-1', quality: null, history: [], ...extra })
const done = (extra = {}) => ({ id: 'r-1', status: 'done', progress: 1, flashSafe: true, quality: { score: { score: 92, issues: ['Limited colour variety'] }, sequence: { issues: [{ code: 'x', message: 'Seq issue' }] }, flash: { passed: true } }, ...extra })

test('applyRender follows the render: progress, done with quality, failed, or gone', () => {
  assert.deepEqual(applyRender(base(), { id: 'r-1', status: 'rendering', progress: 0.4 }, NOW), { ...base(), progress: 0.4 })
  const rendered = applyRender(base(), done(), NOW)
  assert.equal(rendered.status, 'rendered')
  assert.deepEqual(rendered.quality, { score: 92, flashSafe: true, issues: ['Seq issue', 'Limited colour variety'] })
  assert.deepEqual(rendered.history.at(-1), { action: 'render', from: 'rendering', to: 'rendered', at: NOW })
  const failed = applyRender(base(), { id: 'r-1', status: 'failed', error: 'Frame 3: boom', line: 4 }, NOW)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error, 'Frame 3: boom')
  assert.equal(applyRender(base(), null, NOW).status, 'failed')
  assert.match(applyRender(base(), null, NOW).error, /no longer exists/)
  // Settled creations are not touched
  const approved = base({ status: 'approved' })
  assert.equal(applyRender(approved, null, NOW), approved)
})

test('a render whose flash check fails is rendered but flagged', () => {
  const rendered = applyRender(base(), done({ flashSafe: false, quality: { score: { score: 40, issues: [] }, flash: { passed: false, maxFlashesPerSecond: 6 } } }), NOW)
  assert.equal(rendered.quality.flashSafe, false)
  assert.ok(rendered.quality.issues.some(i => /flash/i.test(i)))
})

test('approve, reject and export follow the allowed transitions and record history', () => {
  const rendered = applyRender(base(), done(), NOW)
  const approved = transition(rendered, 'approve', { now: NOW })
  assert.equal(approved.status, 'approved')
  const rejected = transition(approved, 'reject', { now: NOW })
  assert.equal(rejected.status, 'rejected')
  const again = transition(rejected, 'approve', { now: NOW })
  assert.equal(again.status, 'approved')
  const exported = transition(again, 'export', { now: NOW, cid: 'bafyx', gatewayUrl: 'http://gw/ipfs/bafyx' })
  assert.equal(exported.status, 'exported')
  assert.equal(exported.cid, 'bafyx')
  assert.deepEqual(exported.history.map(h => h.action), ['render', 'approve', 'reject', 'approve', 'export'])
})

test('transitions that are not allowed are 409s that say why', () => {
  const rendering = base()
  const rendered = applyRender(base(), done(), NOW)
  const conflict = (fn, pattern) => assert.throws(fn, (err) => err.status === 409 && pattern.test(err.message))
  conflict(() => transition(rendering, 'approve', { now: NOW }), /still rendering/)
  conflict(() => transition(rendered, 'export', { now: NOW, cid: 'x' }), /Approve/)
  conflict(() => transition(base({ status: 'failed' }), 'reject', { now: NOW }), /failed/)
  const exported = { ...rendered, status: 'exported', cid: 'x' }
  conflict(() => transition(exported, 'reject', { now: NOW }), /exported/)
  conflict(() => transition(exported, 'export', { now: NOW, cid: 'y' }), /already exported/)
  const unsafe = applyRender(base(), done({ flashSafe: false }), NOW)
  conflict(() => transition(unsafe, 'approve', { now: NOW }), /flash/)
  const unknown = applyRender(base(), done({ flashSafe: null, quality: null, qualityError: 'ffprobe failed' }), NOW)
  conflict(() => transition(unknown, 'approve', { now: NOW }), /quality checks/)
  assert.throws(() => transition(rendered, 'publish', { now: NOW }), (err) => err.status === 400)
})

test('the store saves, lists newest first, gets and removes creations as JSON files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animation-creations-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = createCreationStore({ dir, lib })
  const a = { ...base({ id: newCreationId() }), createdAt: '2026-01-01T00:00:00.000Z' }
  const b = { ...base({ id: newCreationId() }), createdAt: '2026-01-02T00:00:00.000Z' }
  await store.save(a)
  await store.save(b)
  fs.writeFileSync(path.join(dir, 'creations', 'notes.txt'), 'ignored')
  assert.deepEqual((await store.list()).map(c => c.id), [b.id, a.id])
  assert.deepEqual(await store.get(a.id), a)
  assert.equal(await store.get('missing'), null)
  assert.equal(await store.remove(a.id), true)
  assert.equal(await store.remove(a.id), false)
  assert.equal(await store.get(a.id), null)
  await assert.rejects(store.get('../escape'), (err) => err.status === 400)
  assert.match(newCreationId(), /^c-[a-z0-9]+-[0-9a-f]{8}$/)
})
