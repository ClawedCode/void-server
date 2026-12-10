const { test } = require('node:test')
const assert = require('node:assert/strict')
const { progressEffect, runOverAfterFetch, runFailure } = require('../client/lib/backgroundRun.js')

test('progressEffect: the run ends on its own game even while another game is viewed', () => {
  for (const stage of ['stopped', 'complete', 'failed']) {
    assert.deepEqual(progressEffect('A', 'B', { gameId: 'A', stage }), { endsRun: true, viewed: false, reload: false })
    assert.deepEqual(progressEffect('A', 'A', { gameId: 'A', stage }), { endsRun: true, viewed: true, reload: false })
    assert.deepEqual(progressEffect('A', undefined, { gameId: 'A', stage }), { endsRun: true, viewed: false, reload: false })
  }
})

test('progressEffect: other games, other stages and no run never end a run', () => {
  assert.equal(progressEffect('A', 'B', { gameId: 'B', stage: 'stopped' }).endsRun, false)
  assert.equal(progressEffect('A', 'A', { gameId: 'A', stage: 'turn-saved' }).endsRun, false)
  assert.equal(progressEffect(null, 'A', { gameId: 'A', stage: 'stopped' }).endsRun, false)
})

test('progressEffect: changes to the viewed game reload it; other games are ignored', () => {
  assert.deepEqual(progressEffect(null, 'A', { gameId: 'A', stage: 'turn-saved' }), { endsRun: false, viewed: true, reload: true })
  assert.deepEqual(progressEffect(null, 'A', { gameId: 'A', stage: 'stopped' }), { endsRun: false, viewed: true, reload: true })
  assert.deepEqual(progressEffect(null, 'A', { gameId: 'A', stage: 'narration' }), { endsRun: false, viewed: true, reload: false })
  assert.deepEqual(progressEffect('B', 'A', { gameId: 'B', stage: 'turn-saved' }), { endsRun: false, viewed: false, reload: false })
})

test('runOverAfterFetch: over when the run game is idle or gone; not while busy, unknown or no run', () => {
  const game = busy => ({ metadata: { gameId: 'A' }, busy })
  assert.equal(runOverAfterFetch('A', game(false)), true)
  assert.equal(runOverAfterFetch('A', null), true)
  assert.equal(runOverAfterFetch('A', game(true)), false)
  assert.equal(runOverAfterFetch('A', undefined), false)
  assert.equal(runOverAfterFetch('A', { metadata: { gameId: 'B' }, busy: false }), false)
  assert.equal(runOverAfterFetch(null, game(false)), false)
})

test('runFailure: lastError (or a default) only for failed runs', () => {
  assert.equal(runFailure('failed', { metadata: { lastError: 'AI down' } }), 'AI down')
  assert.equal(runFailure('failed', null), 'Generation failed')
  assert.equal(runFailure('stopped', { metadata: { lastError: 'x' } }), null)
})
