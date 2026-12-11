// client/src/components/health/healthView.js: the pure helpers behind the Dashboard health card.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/health/healthView.js')

test('statusView maps each status to theme classes, unknown statuses to fail', async () => {
  const { statusView } = await load()
  assert.equal(statusView('ok').text, 'text-success')
  assert.equal(statusView('warn').text, 'text-warning')
  assert.equal(statusView('fail').text, 'text-error')
  assert.equal(statusView('disabled').label, 'Disabled')
  assert.equal(statusView('disabled').text, 'text-text-tertiary')
  assert.equal(statusView('bogus'), statusView('fail'))
  for (const s of ['ok', 'warn', 'fail', 'disabled']) {
    const view = statusView(s)
    for (const cls of [view.text, view.bg]) assert.doesNotMatch(cls, /#|rgb|-(red|green|yellow|amber)-\d/, 'theme classes only')
  }
})

test('countByStatus counts dismissed warnings separately', async () => {
  const { countByStatus } = await load()
  assert.deepEqual(countByStatus([
    { status: 'ok' }, { status: 'warn' }, { status: 'warn', dismissed: true }, { status: 'fail' }
  ]), { ok: 1, warn: 1, fail: 1, dismissed: 1, disabled: 0 })
  assert.deepEqual(countByStatus([{ status: 'disabled' }, { status: 'ok' }]), { ok: 1, warn: 0, fail: 0, dismissed: 0, disabled: 1 })
  assert.deepEqual(countByStatus(undefined), { ok: 0, warn: 0, fail: 0, dismissed: 0, disabled: 0 })
})

test('summaryText describes the overall state', async () => {
  const { summaryText } = await load()
  assert.equal(summaryText({ status: 'ok', subsystems: [{ status: 'ok' }, { status: 'ok' }] }), 'All 2 subsystems OK')
  assert.equal(summaryText({ status: 'warn', subsystems: [{ status: 'ok' }, { status: 'warn' }] }), '1 warning')
  assert.equal(summaryText({ status: 'fail', subsystems: [{ status: 'fail' }, { status: 'fail' }, { status: 'warn' }, { status: 'warn', dismissed: true }] }), '2 failing, 1 warning, 1 dismissed')
  assert.equal(summaryText({ status: 'ok', subsystems: [] }), 'No subsystems reported')
  assert.equal(summaryText({ status: 'ok', subsystems: [{ status: 'ok' }, { status: 'ok' }, { status: 'disabled' }] }), 'All 2 subsystems OK, 1 disabled')
  assert.equal(summaryText({ status: 'warn', subsystems: [{ status: 'warn' }, { status: 'disabled' }] }), '1 warning, 1 disabled')
})

test('versionLabel shows version, short commit and branch when known', async () => {
  const { versionLabel } = await load()
  assert.equal(versionLabel({ version: '0.18.0', shortCommit: 'abc1234', branch: 'main' }), 'v0.18.0 · abc1234 (main)')
  assert.equal(versionLabel({ version: '0.18.0', shortCommit: null, branch: null }), 'v0.18.0')
  assert.equal(versionLabel(null), '')
})

test('dismissPath encodes the id; methodsLabel renders any-method routes', async () => {
  const { dismissPath, methodsLabel } = await load()
  assert.equal(dismissPath('embedding-model'), '/api/system/health/dismiss/embedding-model')
  assert.equal(dismissPath('a/b'), '/api/system/health/dismiss/a%2Fb')
  assert.equal(methodsLabel(['*']), 'ANY')
  assert.equal(methodsLabel(['GET', 'HEAD']), 'GET, HEAD')
})
