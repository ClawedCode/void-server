// The visual review loop, run as a background job per creation:
//   review the current render (media.analyze: sampled frames to a vision preset, a JSON verdict)
//   -> on a fail, ask the coder preset (ai.generate) for revised code with the verdict as untrusted notes
//   -> render it with the same settings, wait, review again; at most `rounds` revisions.
// Every round is a version on the creation with its verdict (creations.js). A revision becomes the one
// offered for approval only once it renders flash safe; the loop never approves, rejects or exports.
// Progress goes out as review:progress over the owner socket. Cancel stops the job, cancels a render in
// progress and records the review as cancelled; a deleted creation ends the job quietly. The job leaves
// the running list under the same lock as its final write, and cancel checks the stored status under that
// lock, so a review that has finished can never be cancelled (or have its result overwritten).
const crypto = require('crypto')
const { checkReviewOptions, reviewQuestion, parseVerdict, gateVerdict, revisionPrompt, extractCode } = require('./review')
const { versionsOf, addVersion, settleVersion, qualityOf, interruptReview, ACTIVE_REVIEW } = require('./creations')
const { conflict, notFound, unprocessable } = require('./errors')

const REVIEW_FRAMES = 6
const REVIEWABLE = ['rendered', 'rejected']
const NOT_RUNNING = 'No AI review is running for this creation'
const NO_VISION = 'No AI preset can see images, so renders cannot be reviewed. In Settings › AI, enable a preset with the vision badge.'
// Thrown inside a job to stop it without writing anything more
const ABORTED = Object.freeze({ stop: 'aborted' })
const GONE = Object.freeze({ stop: 'gone' })

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex')

const notReviewable = (status) => conflict(status === 'rendering'
  ? 'This creation is still rendering; review it once it has rendered'
  : `A creation that is ${status} cannot be reviewed`)

const createReviewer = ({
  store, media, ai, skills, parseJson, withLock, broadcast = () => {}, now = () => new Date().toISOString(),
  find = null, pollMs = 1000, log
}) => {
  const jobs = new Map()
  const load = find || (async (id) => {
    const creation = await store.get(id)
    if (!creation) throw notFound('Creation not found')
    return creation
  })

  const emit = (c) => broadcast('review:progress', { creationId: c.id, status: c.review.status, stage: c.review.stage, round: c.review.round })

  // Read-modify-write of one creation (fn may be async), serialised with cancel; skipped once the job is
  // cancelled. onSaved runs under the lock once the write is stored.
  const write = (id, fn, signal = null, onSaved = null) => withLock(`animation-review:${id}`, async () => {
    if (signal?.aborted) throw ABORTED
    const current = await store.get(id)
    if (!current) throw GONE
    const next = await store.save({ ...(await fn(current)), updatedAt: now() })
    onSaved?.()
    emit(next)
    return next
  })

  const delay = (ms, signal) => new Promise((resolve, reject) => {
    if (signal.aborted) return reject(ABORTED)
    const onAbort = () => {
      clearTimeout(timer)
      reject(ABORTED)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })

  const waitForRender = async (renderId, signal) => {
    for (;;) {
      const render = await media.get(renderId)
      if (!render || render.status === 'done' || render.status === 'failed') return render
      await delay(pollMs, signal)
    }
  }

  const loop = async (id, options, code, signal) => {
    const update = (fn) => write(id, fn, signal)
    const stage = (name, extra = {}) => (c) => ({ ...c, review: { ...c.review, stage: name, ...extra } })
    let creation = await store.get(id)
    const skill = (creation.skillId && skills.get(creation.skillId)) || null

    const review = async (n) => {
      creation = await update(stage('reviewing'))
      const version = versionsOf(creation).find(v => v.n === n)
      const question = reviewQuestion({ brief: options.brief, skill, quality: version.quality })
      const { answer } = await media.analyze({ renderId: version.renderId, question, frames: REVIEW_FRAMES, preset: options.reviewPreset })
      const parsed = parseVerdict(answer, parseJson)
      if (!parsed.ok) throw unprocessable(parsed.error)
      const verdict = gateVerdict(parsed.verdict, version.quality)
      creation = await update(c => ({ ...c, versions: versionsOf(c).map(v => (v.n === n ? { ...v, verdict } : v)) }))
      return verdict
    }

    const recordFailed = async (n, error, codeSha256 = null) => {
      creation = await update(c => addVersion(c, { n, renderId: null, codeSha256, status: 'failed', quality: null, verdict: null, error, at: now() }))
      return versionsOf(creation).find(v => v.n === n)
    }

    const renderVersion = async (n, revised) => {
      const codeSha256 = sha256(revised)
      const { width, height, fps, durationSec, format } = creation.settings
      const started = await media.render({ kind: creation.kind, code: revised, width, height, fps, durationSec, format, seed: creation.seed })
        .catch((err) => {
          if (err.status === 400 || err.status === 422) return { error: err.message }
          throw err
        })
      if (started.error) return recordFailed(n, started.error, codeSha256)
      const renderId = started.id
      // The code is written inside the update, so a delete (which cancels first) also removes it
      creation = await update(async (c) => {
        await store.saveCode(id, n, revised)
        return stage('rendering')(addVersion(c, { n, renderId, codeSha256, status: 'rendering', quality: null, verdict: null, error: null, at: now() }))
      })
        .catch(async (err) => {
          await media.remove(renderId)
          throw err
        })
      const render = await waitForRender(renderId, signal)
      const patch = render?.status === 'done'
        ? { status: 'rendered', quality: qualityOf(render) }
        : { status: 'failed', error: render ? render.error || 'The render failed' : 'The render no longer exists' }
      creation = await update(c => settleVersion(c, n, patch, now()))
      return versionsOf(creation).find(v => v.n === n)
    }

    let base = { n: creation.version ?? 1, code }
    let verdict = await review(base.n)
    let round = 0
    let renderError = null
    while (!verdict.pass && round < options.rounds) {
      round++
      creation = await update(stage('revising', { round }))
      const { prompt, system, untrusted } = revisionPrompt({ kind: creation.kind, code: base.code, brief: options.brief, skill, verdict, renderError })
      const reply = await ai.generate(prompt, { system, untrusted, tier: 'deep', ...(options.coderPreset ? { preset: options.coderPreset } : {}) })
      if (signal.aborted) throw ABORTED
      const n = Math.max(...versionsOf(creation).map(v => v.n)) + 1
      const revised = extractCode(reply)
      const version = revised ? await renderVersion(n, revised) : await recordFailed(n, 'The coder reply had no usable code')
      if (version.status !== 'rendered') {
        renderError = version.error
        continue
      }
      base = { n, code: revised }
      renderError = null
      verdict = await review(n)
    }
    return verdict.pass ? 'passed' : 'exhausted'
  }

  // Removes the job from the running list, unless a newer review has taken its place
  const release = (id, job) => {
    if (jobs.get(id) === job) jobs.delete(id)
  }

  // The final status and leaving the running list happen under one lock, so no cancel can slip in between
  const finish = (id, job, patch) => write(id, c => ({ ...c, review: { ...c.review, ...patch, stage: null, finishedAt: now() } }), job.controller.signal, () => release(id, job))

  const run = (id, options, code, job) => loop(id, options, code, job.controller.signal)
    .then(status => finish(id, job, { status }), (err) => {
      if (err === ABORTED || err === GONE) return null
      if (!err?.status) log.error(`❌ Review of ${id} failed: ${err?.message || err}`)
      return finish(id, job, { status: 'failed', error: err?.status ? err.message : 'The review failed unexpectedly' })
    })
    .catch((err) => {
      if (err !== ABORTED && err !== GONE) log.error(`❌ Review of ${id} could not be saved: ${err?.message || err}`)
    })

  // -> the creation with its review running; the job continues in the background
  const start = async (id, body) => {
    const options = checkReviewOptions(body)
    const creation = await load(id)
    if (jobs.has(id)) throw conflict('An AI review is already running for this creation')
    if (!REVIEWABLE.includes(creation.status)) throw notReviewable(creation.status)
    const vision = media.visionPresets()
    if (!vision.length) throw conflict(NO_VISION)
    if (options.reviewPreset && !vision.some(p => p.id === options.reviewPreset)) {
      throw unprocessable(`AI preset ${options.reviewPreset} can't see images or is not enabled; pick one with the vision badge`)
    }
    if (options.coderPreset && !ai.presets().some(p => p.id === options.coderPreset)) {
      throw unprocessable(`AI preset ${options.coderPreset} does not exist or is not enabled`)
    }
    const current = creation.version ?? 1
    const code = (await store.readCode(id, current)) ?? (current === 1 && creation.source === 'import' ? creation.code : null)
    if (!code) throw conflict('This creation was made before reviews kept its code; render it again to review it')

    const review = { status: ACTIVE_REVIEW, stage: 'reviewing', round: 0, ...options, error: null, startedAt: now(), finishedAt: null }
    // The job is registered before 'running' is written, so endStale never sees one without the other
    const job = { controller: new AbortController(), promise: null }
    jobs.set(id, job)
    const saved = await write(id, c => ({ ...c, versions: versionsOf(c), review })).catch((err) => {
      jobs.delete(id)
      throw err
    })
    job.promise = run(id, options, code, job).finally(() => release(id, job))
    log.info(`🔎 Review of ${id} started: up to ${options.rounds} revision(s)`)
    return saved
  }

  // -> the creation with its review cancelled (null if it was deleted meanwhile); 409 when no review is
  // running, including one that finished while this request waited for the lock
  const cancel = async (id) => {
    const job = jobs.get(id)
    if (!job) throw conflict(NOT_RUNNING)
    job.controller.abort()
    const rendering = versionsOf((await store.get(id)) || { versions: [] }).filter(v => v.status === 'rendering')
    await Promise.all(rendering.map(v => media.remove(v.renderId)))
    return write(id, (c) => {
      if (c.review?.status !== ACTIVE_REVIEW) throw conflict(NOT_RUNNING)
      return {
        ...c,
        versions: versionsOf(c).map(v => (v.status === 'rendering' ? { ...v, status: 'cancelled' } : v)),
        review: { ...c.review, status: 'cancelled', stage: null, finishedAt: now() }
      }
    }).catch((err) => {
      if (err === GONE) return null
      throw err
    })
  }

  // A review recorded as running with no job behind it (the server restarted) ends as interrupted.
  // Checked under the job's lock from a fresh read, so a caller holding an older copy never overwrites
  // a review that has just finished. -> the creation as stored now (null if it does not exist)
  const endStale = (id) => withLock(`animation-review:${id}`, async () => {
    const creation = await store.get(id)
    if (creation?.review?.status !== ACTIVE_REVIEW || jobs.has(id)) return creation
    return store.save(interruptReview(creation, now()))
  })

  return {
    start,
    cancel,
    endStale,
    isRunning: (id) => jobs.has(id),
    // Resolves when the job for id (if any) has ended
    done: async (id) => jobs.get(id)?.promise
  }
}

module.exports = { createReviewer }
