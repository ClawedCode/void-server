// Pure helpers of the fine-tune page (client/lib/view.js).
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../client/lib/view.js')

test('jobBadge gives every state a label and a badge class', async () => {
  const { jobBadge } = await load()
  for (const state of ['queued', 'preparing', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted']) {
    const badge = jobBadge(state)
    assert.match(badge.className, /^badge badge-(info|success|danger|warning|secondary)$/, state)
    assert.ok(badge.label)
  }
  assert.equal(jobBadge('succeeded').className, 'badge badge-success')
  assert.equal(jobBadge('failed').className, 'badge badge-danger')
  assert.equal(jobBadge('weird').label, 'weird')
})

test('progressView turns step/total and loss into a percentage and a label', async () => {
  const { progressView } = await load()
  assert.deepEqual(progressView({ step: 25, total: 100, loss: 1.23456, epoch: 0.5 }), { percent: 25, label: 'Step 25 / 100 · loss 1.2346 · epoch 0.50' })
  assert.deepEqual(progressView({ step: 3 }), { percent: null, label: 'Step 3' })
  assert.deepEqual(progressView({}), { percent: null, label: '' })
  assert.deepEqual(progressView(null), { percent: null, label: '' })
  assert.equal(progressView({ step: 200, total: 100 }).percent, 100)
  assert.match(progressView({ step: 1, total: 2, evalLoss: 0.5 }).label, /eval loss 0\.5000/)
})

test('droppedSummary lists non-zero drop reasons with labels', async () => {
  const { droppedSummary } = await load()
  assert.deepEqual(droppedSummary({ dropped: { secret: 2, duplicate: 1, too_long: 0 }, untrustedSkipped: 3 }), [
    { key: 'secret', label: 'Secrets (dropped)', count: 2 },
    { key: 'duplicate', label: 'Duplicates', count: 1 },
    { key: 'untrusted', label: 'Untrusted memories skipped', count: 3 }
  ])
  assert.deepEqual(droppedSummary(null), [])
})

test('formatBytes and displayCommand', async () => {
  const { formatBytes, displayCommand } = await load()
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB')
  assert.equal(displayCommand(['ollama', 'create', 'fern:v1', '-f', '/data/jobs/j 1/Modelfile']), "ollama create fern:v1 -f '/data/jobs/j 1/Modelfile'")
  assert.equal(displayCommand(['echo', "it's"]), "echo 'it'\\''s'")
})
