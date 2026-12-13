// The review loop as a job, with fake media (renders, analysis) and a fake coder: review, revise,
// re-render, bounded rounds, versions with verdicts, the flash gate, failures, cancelling, and that
// nothing is ever approved by the loop.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const lib = require('./support/core-lib')
const { parseJsonFromModel } = require('../../../server/lib/fenced-json')
const { createCreationStore, newCreationId } = require('../server/creations')
const { createReviewer } = require('../server/reviewer')

const NOW = '2026-02-02T00:00:00.000Z'
const SAFE = { flash: { passed: true }, score: { score: 90, issues: [] }, sequence: { passed: true, issues: [] } }
const SKILL = { id: 'demo', name: 'Demo', description: 'Soft blue washes.', doc: '# Demo\n\nPaint washes.', checklist: ['Washes are blue', 'Edges bleed'] }

const verdict = (pass, extra = {}) => `\`\`\`json\n${JSON.stringify({ pass, summary: pass ? 'Matches the brief.' : 'Too red.', issues: pass ? [] : ['Washes are red'], fixes: pass ? [] : ['Use hue 210'], ...extra })}\n\`\`\``

const fakeMedia = ({ answers = [], flashSafe = [] } = {}) => {
  const renders = new Map()
  let n = 0
  const media = {
    renders,
    analyzed: [],
    removed: [],
    hold: false,
    renderError: null,
    visionList: [{ id: 'eyes', name: 'Eyes', chat: false }],
    render: async (input) => {
      if (media.renderError) {
        const err = media.renderError
        media.renderError = null
        throw err
      }
      const id = `rv${++n}`
      const safe = flashSafe.length ? flashSafe.shift() : true
      renders.set(id, { id, status: 'rendering', progress: 0, input, safe })
      return { id, status: 'queued' }
    },
    get: async (id) => {
      const render = renders.get(id)
      if (!render) return null
      if (render.status === 'rendering' && !media.hold) {
        Object.assign(render, { status: 'done', progress: 1, flashSafe: render.safe, quality: render.safe ? SAFE : { ...SAFE, flash: { passed: false, maxFlashesPerSecond: 6 } } })
      }
      return render
    },
    analyze: async (request) => {
      media.analyzed.push(request)
      const next = answers.shift()
      if (next instanceof Error) throw next
      return { frames: [{ t: 0.1 }], audio: { present: false, summary: '' }, answer: next ?? verdict(true), preset: 'eyes' }
    },
    visionPresets: () => media.visionList,
    remove: async (id) => {
      media.removed.push(id)
      return renders.delete(id)
    }
  }
  return media
}

const fakeAi = (replies = []) => {
  const ai = {
    calls: [],
    presets: () => [{ id: 'coder', name: 'Coder', vision: false, chat: true }, { id: 'eyes', name: 'Eyes', vision: true, chat: false }],
    generate: async (prompt, options) => {
      ai.calls.push({ prompt, options })
      const next = replies.shift()
      if (next instanceof Error) throw next
      return next ?? `\`\`\`js\nfunction render (ctx) { /* revision ${ai.calls.length} */ }\n\`\`\``
    }
  }
  return ai
}

const setup = async (t, { media = fakeMedia(), ai = fakeAi(), creation = {}, code = 'function render (ctx) { /* v1 */ }', onEvent = () => {} } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animation-reviewer-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = createCreationStore({ dir, lib })
  const events = []
  const reviewer = createReviewer({
    store,
    media,
    ai,
    skills: new Map([[SKILL.id, SKILL]]),
    parseJson: parseJsonFromModel,
    withLock: lib.withLock,
    broadcast: (event, payload) => {
      events.push({ event, ...payload })
      onEvent({ event, ...payload })
    },
    now: () => NOW,
    pollMs: 1,
    log: { info: () => {}, warn: () => {}, error: () => {} }
  })
  const id = newCreationId()
  const saved = await store.save({
    id,
    title: 'Demo #1',
    source: 'skill',
    skillId: 'demo',
    kind: 'canvas',
    seed: 4,
    settings: { width: 320, height: 180, fps: 30, durationSec: 2, format: 'mp4' },
    codeSha256: 'v1sha',
    renderId: 'r-orig',
    status: 'rendered',
    progress: 1,
    quality: { score: 88, flashSafe: true, issues: [] },
    history: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...creation
  })
  if (code !== null) await store.saveCode(id, 1, code)
  media.renders.set('r-orig', { id: 'r-orig', status: 'done', flashSafe: true, quality: SAFE })
  return { store, reviewer, events, id, creation: saved, media, ai }
}

const statusOf = async (promise) => promise.then(() => null, err => err.status)

test('a render that passes the first review needs no revision and is left for the owner', async (t) => {
  const { reviewer, store, id, media, ai, events } = await setup(t)
  const started = await reviewer.start(id, { brief: 'Soft blue washes', reviewPreset: 'eyes' })
  assert.equal(started.review.status, 'running')
  assert.equal(started.review.rounds, 2)
  await reviewer.done(id)
  const c = await store.get(id)
  assert.equal(c.review.status, 'passed')
  assert.equal(c.status, 'rendered')
  assert.equal(c.versions.length, 1)
  assert.equal(c.versions[0].verdict.pass, true)
  assert.equal(ai.calls.length, 0)
  const [asked] = media.analyzed
  assert.equal(asked.renderId, 'r-orig')
  assert.equal(asked.preset, 'eyes')
  assert.equal(asked.frames, 6)
  assert.match(asked.question, /Soft blue washes/)
  assert.match(asked.question, /- Washes are blue/)
  assert.ok(events.every(e => e.event === 'review:progress' && e.creationId === id))
  assert.deepEqual(events.at(-1), { event: 'review:progress', creationId: id, status: 'passed', stage: null, round: 0 })
})

test('fail, revise with the coder, re-render, pass: two versions, the revision offered, nothing approved', async (t) => {
  const media = fakeMedia({ answers: [verdict(false), verdict(true)] })
  const { reviewer, store, id, ai } = await setup(t, { media })
  await reviewer.start(id, { coderPreset: 'coder' })
  await reviewer.done(id)
  const c = await store.get(id)
  assert.equal(c.review.status, 'passed')
  assert.equal(c.review.round, 1)
  assert.deepEqual(c.versions.map(v => [v.n, v.status, v.verdict.pass]), [[1, 'rendered', false], [2, 'rendered', true]])
  assert.equal(c.version, 2)
  assert.equal(c.renderId, c.versions[1].renderId)
  assert.equal(c.status, 'rendered')
  assert.ok(!c.history.some(h => h.action === 'approve'))

  const [call] = ai.calls
  assert.equal(call.options.preset, 'coder')
  assert.match(call.prompt, /\/\* v1 \*\//)
  assert.match(call.prompt, /Paint washes/)
  assert.deepEqual(call.options.untrusted.map(u => u.label), ['review'])
  assert.match(call.options.untrusted[0].text, /Use hue 210/)

  const render = media.renders.get(c.versions[1].renderId)
  assert.deepEqual(render.input, { kind: 'canvas', code: 'function render (ctx) { /* revision 1 */ }', width: 320, height: 180, fps: 30, durationSec: 2, format: 'mp4', seed: 4 })
  assert.equal(await store.readCode(id, 2), 'function render (ctx) { /* revision 1 */ }')
  assert.equal(media.analyzed[1].renderId, c.versions[1].renderId)
})

test('rounds bound the revisions: still failing after them is "exhausted"', async (t) => {
  const media = fakeMedia({ answers: [verdict(false), verdict(false), verdict(false)] })
  const { reviewer, store, id, ai } = await setup(t, { media })
  await reviewer.start(id, { rounds: 2 })
  await reviewer.done(id)
  const c = await store.get(id)
  assert.equal(c.review.status, 'exhausted')
  assert.equal(c.versions.length, 3)
  assert.equal(ai.calls.length, 2)
  assert.equal(media.analyzed.length, 3)
  // The second revision starts from the first revision's code
  assert.match(ai.calls[1].prompt, /revision 1/)
})

test('a revision that does not render is kept as a failed version, and the next one sees its error', async (t) => {
  const media = fakeMedia({ answers: [verdict(false), verdict(true)] })
  media.renderError = Object.assign(new Error('SyntaxError: Unexpected token (line 2)'), { status: 422 })
  const ai = fakeAi(['I could not fix it.\n```js\n\n```'])
  const { reviewer, store, id } = await setup(t, { media, ai })
  await reviewer.start(id, { rounds: 3 })
  await reviewer.done(id)
  const c = await store.get(id)
  // Revision 1: no code in the reply. Revision 2: does not render. Revision 3: renders and passes.
  assert.deepEqual(c.versions.map(v => v.status), ['rendered', 'failed', 'failed', 'rendered'])
  assert.match(c.versions[1].error, /no usable code/)
  assert.match(c.versions[2].error, /SyntaxError/)
  assert.equal(c.review.status, 'passed')
  assert.deepEqual(ai.calls[1].options.untrusted.map(u => u.label), ['review', 'render-error'])
  assert.match(ai.calls[2].options.untrusted[1].text, /SyntaxError/)
  assert.match(ai.calls[2].prompt, /\/\* v1 \*\//)
})

test('a revision that fails the flash check is never offered, even when the model says pass', async (t) => {
  const media = fakeMedia({ answers: [verdict(false), verdict(true)], flashSafe: [false] })
  const { reviewer, store, id } = await setup(t, { media })
  await reviewer.start(id, { rounds: 1 })
  await reviewer.done(id)
  const c = await store.get(id)
  assert.equal(c.review.status, 'exhausted')
  assert.equal(c.renderId, 'r-orig')
  assert.equal(c.versions[1].verdict.pass, false)
  assert.match(c.versions[1].verdict.issues[0], /flash/)
})

test('an answer that is not a verdict fails the review with a clear error', async (t) => {
  const media = fakeMedia({ answers: ['Looks great to me!'] })
  const { reviewer, store, id } = await setup(t, { media })
  await reviewer.start(id, {})
  await reviewer.done(id)
  const c = await store.get(id)
  assert.equal(c.review.status, 'failed')
  assert.match(c.review.error, /valid verdict/)
})

test('an analysis or coder error fails the review with its message', async (t) => {
  const media = fakeMedia({ answers: [verdict(false)] })
  const ai = fakeAi([Object.assign(new Error('AI provider unavailable: rate limited'), { status: 503 })])
  const { reviewer, store, id } = await setup(t, { media, ai })
  await reviewer.start(id, {})
  await reviewer.done(id)
  assert.match((await store.get(id)).review.error, /rate limited/)
})

test('cancel stops the job, cancels a render in progress and frees the creation', async (t) => {
  const media = fakeMedia({ answers: [verdict(false)] })
  media.hold = true
  const { reviewer, store, id, events } = await setup(t, { media })
  await reviewer.start(id, {})
  while (!events.some(e => e.stage === 'rendering')) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(reviewer.isRunning(id), true)
  const cancelled = await reviewer.cancel(id)
  assert.equal(cancelled.review.status, 'cancelled')
  await reviewer.done(id)
  const c = await store.get(id)
  assert.equal(c.review.status, 'cancelled')
  assert.equal(c.versions[1].status, 'cancelled')
  assert.deepEqual(media.removed, [c.versions[1].renderId])
  assert.equal(reviewer.isRunning(id), false)
  assert.equal(await statusOf(reviewer.cancel(id)), 409)
})

test('a cancel that arrives as the review finishes answers 409 and leaves the result alone', async (t) => {
  // The final status has been written and broadcast: the job must already be off the running list
  let lateCancel = null
  const onEvent = (e) => {
    if (e.status === 'passed' && !lateCancel) lateCancel = statusOf(reviewer.cancel(id))
  }
  const { reviewer, store, id } = await setup(t, { onEvent })
  await reviewer.start(id, {})
  await reviewer.done(id)
  assert.equal(await lateCancel, 409)
  assert.equal(reviewer.isRunning(id), false)
  assert.equal((await store.get(id)).review.status, 'passed')
})

test('a cancel waiting on the lock while the final status is written answers 409, never overwriting it', async (t) => {
  const { reviewer, store, id } = await setup(t)
  // Hold the final write mid-save, start a cancel (it finds the job and queues on the lock), then let it go
  const save = store.save
  let release
  const held = new Promise(resolve => { release = resolve })
  let saving
  const reached = new Promise(resolve => { saving = resolve })
  store.save = async (creation) => {
    if (creation.review?.status === 'passed') {
      saving()
      await held
    }
    return save(creation)
  }
  await reviewer.start(id, {})
  await reached
  assert.equal(reviewer.isRunning(id), true)
  const cancel = statusOf(reviewer.cancel(id))
  release()
  assert.equal(await cancel, 409)
  await reviewer.done(id)
  assert.equal(reviewer.isRunning(id), false)
  assert.equal((await store.get(id)).review.status, 'passed')
})

test('start refuses what it cannot review, with the reason', async (t) => {
  const { reviewer, id, media } = await setup(t, { media: fakeMedia({ answers: [verdict(false)] }) })
  assert.equal(await statusOf(reviewer.start(id, { rounds: 9 })), 400)
  assert.equal(await statusOf(reviewer.start('c-missing', {})), 404)
  assert.equal(await statusOf(reviewer.start(id, { reviewPreset: 'blind' })), 422)
  assert.equal(await statusOf(reviewer.start(id, { coderPreset: 'nope' })), 422)
  media.visionList = []
  const none = await reviewer.start(id, {}).catch(err => err)
  assert.equal(none.status, 409)
  assert.match(none.message, /can see images/)
  media.visionList = [{ id: 'eyes', name: 'Eyes', chat: false }]

  media.hold = true
  await reviewer.start(id, {})
  assert.equal(await statusOf(reviewer.start(id, {})), 409)
  await reviewer.cancel(id)
  await reviewer.done(id)

  for (const status of ['rendering', 'approved', 'exported', 'failed']) {
    const other = await setup(t, { creation: { status } })
    assert.equal(await statusOf(other.reviewer.start(other.id, {})), 409, status)
  }
  const noCode = await setup(t, { code: null })
  const err = await noCode.reviewer.start(noCode.id, {}).catch(e => e)
  assert.equal(err.status, 409)
  assert.match(err.message, /render it again/i)
})

test('a creation deleted mid-review ends the job quietly', async (t) => {
  const media = fakeMedia({ answers: [verdict(false)] })
  media.hold = true
  const { reviewer, store, id, events } = await setup(t, { media })
  await reviewer.start(id, {})
  while (!events.some(e => e.stage === 'rendering')) await new Promise(resolve => setTimeout(resolve, 2))
  await store.remove(id)
  media.hold = false
  await reviewer.done(id)
  assert.equal(await store.get(id), null)
  assert.equal(reviewer.isRunning(id), false)
})

test('a stale review is ended under the lock from a fresh read, never over a finished one', async (t) => {
  const { reviewer, store, id } = await setup(t)
  const before = await store.get(id)
  // A review left running by a restart reads as interrupted
  await store.save({ ...before, review: { status: 'running', stage: 'reviewing', round: 0 } })
  assert.equal((await reviewer.endStale(id)).review.status, 'interrupted')

  // A caller that read the creation while its job was still running must not overwrite the finished review
  await store.save(before)
  await reviewer.start(id, {})
  const stale = await store.get(id)
  assert.equal(stale.review.status, 'running')
  await reviewer.done(id)
  assert.equal(reviewer.isRunning(id), false)
  assert.equal((await reviewer.endStale(stale.id)).review.status, 'passed')
  assert.equal((await store.get(id)).review.status, 'passed')

  // While the job runs, endStale leaves it alone
  await reviewer.start(id, {})
  assert.equal((await reviewer.endStale(id)).review.status, 'running')
  await reviewer.done(id)
  assert.equal(await reviewer.endStale('c-missing'), null)
})
