const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../client/lib/view.js')

test('connectionView says clearly why the bot is not connected', async () => {
  const { connectionView } = await load()
  assert.equal(connectionView({ state: 'disconnected', code: 'no_token' }).label, 'Disconnected: no bot token')
  assert.equal(connectionView({ state: 'disconnected', code: 'no_token' }).tone, 'warning')
  assert.equal(connectionView({ state: 'disconnected', code: 'disabled' }).label, 'Disconnected: bot is off')
  assert.equal(connectionView({ state: 'stopped', code: 'worker_not_running' }).tone, 'error')
  assert.equal(connectionView({ state: 'connected', user: { id: '1', name: 'Helper' } }).label, 'Connected as Helper')
  assert.equal(connectionView({ state: 'connected', user: { id: '1', name: 'Helper' } }).tone, 'success')
  assert.match(connectionView({ state: 'failed', code: 'auth_failed' }).hint, /token/)
  assert.match(connectionView({ state: 'failed', code: 'disallowed_intents' }).hint, /Message Content/)
  assert.equal(connectionView({ state: 'reconnecting' }).tone, 'info')
  assert.equal(connectionView(null).label, 'Loading')
})

test('parseIdList keeps unique Discord ids, one per line or comma separated, and reports the rest', async () => {
  const { parseIdList } = await load()
  assert.deepEqual(parseIdList('200000000000000002\n 200000000000000003 ,200000000000000002\n\n'), { ids: ['200000000000000002', '200000000000000003'], invalid: [] })
  assert.deepEqual(parseIdList('general\n123'), { ids: [], invalid: ['general', '123'] })
})

test('describeCode explains archive codes and falls back to the code', async () => {
  const { describeCode, codeTone } = await load()
  assert.equal(describeCode('reply.dry-run'), 'Reply (dry run)')
  assert.equal(describeCode('guard.in.deny'), 'Guardian blocked the message')
  assert.equal(describeCode('something.new'), 'something.new')
  assert.equal(codeTone('guard.out.deny'), 'badge-danger')
  assert.equal(codeTone('reply.sent'), 'badge-success')
  assert.equal(codeTone('seen'), 'badge-secondary')
})

test('workerView summarises the supervisor status', async () => {
  const { workerView } = await load()
  assert.equal(workerView({ state: 'running', restarts: 0 }).label, 'Worker running')
  assert.equal(workerView({ state: 'crashed', lastErrorCode: 'AUTH', gaveUp: true, restarts: 5 }).label, 'Worker crashed (AUTH), gave up after 5 restarts')
  assert.equal(workerView({ state: 'crashed', lastErrorCode: 'x', gaveUp: false, restarts: 1 }).label, 'Worker crashed (x), restarting')
  assert.equal(workerView(undefined).label, 'Worker stopped')
})
