// Creations: one JSON file per creation under <dataDir>/creations/, pointing at its render in the
// shared renderer (the video itself stays in data/media/renders/, never copied).
//
// Status machine:
//   rendering -> rendered | failed            (applyRender, following the render job)
//   rendered | rejected -> approved           (approve; only when the flash check passed)
//   rendered | approved -> rejected           (reject)
//   approved -> exported                      (export: pinned to IPFS, cid recorded)
// Deleting is allowed in every status. Each change is appended to `history`.
//
// An AI review (reviewer.js) keeps every round as an entry of `versions` ({ n, renderId, codeSha256,
// status: rendering | rendered | failed | cancelled, quality, verdict, error, at }), with each version's
// code in creations/<id>.v<n>.code. A revision that renders flash safe becomes the version offered for
// approval: renderId, quality, codeSha256 and `version` follow it (history action "revise"). Approve,
// reject and export wait while a review runs.
const crypto = require('crypto')
const fsp = require('fs').promises
const { bad, conflict } = require('./errors')

const RULES = {
  approve: { from: ['rendered', 'rejected'], to: 'approved' },
  reject: { from: ['rendered', 'approved'], to: 'rejected' },
  export: { from: ['approved'], to: 'exported' }
}

const ACTIVE_REVIEW = 'running'

const newCreationId = () => `c-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`

const withHistory = (creation, action, to, now, extra = {}) => ({
  ...creation,
  ...extra,
  status: to,
  updatedAt: now,
  history: [...(creation.history || []), { action, from: creation.status, to, at: now }]
})

// A finished render's quality as { score, flashSafe, issues: [text] }
const qualityOf = (render) => {
  if (!render.quality) {
    return { score: null, flashSafe: null, issues: render.qualityError ? [`Quality checks could not run: ${render.qualityError}`] : [] }
  }
  const { flash, sequence, score } = render.quality
  const issues = []
  if (flash && !flash.passed) issues.push(`Flashes up to ${flash.maxFlashesPerSecond} times a second: unsafe for photosensitive viewers`)
  for (const issue of sequence?.issues || []) issues.push(issue.message)
  for (const issue of score?.issues || []) issues.push(issue)
  return { score: score?.score ?? null, flashSafe: render.flashSafe ?? null, issues }
}

// Updates a rendering creation from its render job (null when the render no longer exists)
const applyRender = (creation, render, now) => {
  if (creation.status !== 'rendering') return creation
  if (!render) return withHistory(creation, 'render', 'failed', now, { error: 'The render no longer exists (deleted, or lost in a server restart)' })
  if (render.status === 'done') return withHistory(creation, 'render', 'rendered', now, { progress: 1, quality: qualityOf(render) })
  if (render.status === 'failed') return withHistory(creation, 'render', 'failed', now, { error: render.error || 'The render failed' })
  return { ...creation, progress: render.progress ?? creation.progress ?? 0 }
}

// Throws (400 unknown action, 409 with the reason) unless `action` is allowed now. -> the rule
const assertTransition = (creation, action) => {
  const rule = Object.hasOwn(RULES, action) ? RULES[action] : null
  if (!rule) throw bad(`Unknown action ${action}`)
  const { status } = creation
  if (status === 'rendering') throw conflict('This creation is still rendering')
  if (creation.review?.status === ACTIVE_REVIEW) throw conflict('An AI review is running for this creation; wait for it or cancel it first')
  if (action === 'export' && status === 'exported') throw conflict(`This creation is already exported (${creation.cid})`)
  if (!rule.from.includes(status)) {
    const hint = action === 'export' ? ': Approve it first' : ''
    throw conflict(`A creation that is ${status} cannot be ${rule.to}${hint}`)
  }
  if (action === 'approve') {
    if (creation.quality?.flashSafe === false) throw conflict('This creation fails the flash check (unsafe for photosensitive viewers), so it cannot be approved')
    if (creation.quality?.flashSafe !== true) throw conflict('The quality checks did not run for this creation, so it cannot be approved; render it again')
  }
  return rule
}

// action: approve | reject | export. extra: { now, cid, gatewayUrl }
const transition = (creation, action, { now, cid = null, gatewayUrl = null } = {}) => {
  const rule = assertTransition(creation, action)
  return withHistory(creation, action, rule.to, now, action === 'export' ? { cid, gatewayUrl } : {})
}

// The recorded versions, or version 1 described by the creation itself
const versionsOf = (creation) => creation.versions || [{
  n: 1,
  renderId: creation.renderId,
  codeSha256: creation.codeSha256 ?? null,
  status: 'rendered',
  quality: creation.quality ?? null,
  verdict: null,
  error: null,
  at: creation.updatedAt ?? null
}]

const addVersion = (creation, version) => ({ ...creation, versions: [...versionsOf(creation), version] })

// Updates version n; a version that has rendered flash safe becomes the one offered for approval
const settleVersion = (creation, n, patch, now) => {
  const versions = versionsOf(creation).map(v => (v.n === n ? { ...v, ...patch } : v))
  const version = versions.find(v => v.n === n)
  const next = { ...creation, versions, updatedAt: now }
  if (version.status !== 'rendered' || version.quality?.flashSafe !== true) return next
  return withHistory(next, 'revise', 'rendered', now, { renderId: version.renderId, codeSha256: version.codeSha256, quality: version.quality, version: n })
}

// A review left "running" by a job that no longer exists (a server restart)
const interruptReview = (creation, now) => ({
  ...creation,
  updatedAt: now,
  review: { ...creation.review, status: 'interrupted', stage: null, error: 'Interrupted by a server restart', finishedAt: now },
  versions: versionsOf(creation).map(v => (v.status === 'rendering' ? { ...v, status: 'failed', error: 'Interrupted by a server restart' } : v))
})

const createCreationStore = ({ dir, lib }) => {
  const root = lib.resolveInside(dir, 'creations')
  const fileOf = (id) => lib.resolveInside(root, `${lib.assertSafeId(id)}.json`)
  const codeFileOf = (id, n) => {
    if (!Number.isInteger(n) || n < 1) throw new TypeError('version must be a positive integer')
    return lib.resolveInside(root, `${lib.assertSafeId(id)}.v${n}.code`)
  }

  const get = async (id) => lib.readJson(fileOf(id), null)
  const save = async (creation) => {
    await fsp.mkdir(root, { recursive: true })
    await lib.writeJsonAtomic(fileOf(creation.id), creation)
    return creation
  }
  const list = async () => {
    const names = await fsp.readdir(root).catch((err) => {
      if (err.code === 'ENOENT') return []
      throw err
    })
    const ids = names.filter(n => /^[A-Za-z0-9_-]+\.json$/.test(n)).map(n => n.slice(0, -5))
    // One file at a time: the list can grow long, and each read is small
    const all = []
    for (const id of ids) all.push(await get(id))
    return all.filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  }
  const saveCode = async (id, n, code) => {
    await fsp.mkdir(root, { recursive: true })
    await lib.writeFileAtomic(codeFileOf(id, n), code)
  }
  const readCode = async (id, n) => fsp.readFile(codeFileOf(id, n), 'utf8').catch((err) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  const removeCode = async (id) => {
    const prefix = `${lib.assertSafeId(id)}.v`
    const names = await fsp.readdir(root).catch(() => [])
    await Promise.all(names.filter(n => n.startsWith(prefix) && n.endsWith('.code')).map(n => fsp.rm(lib.resolveInside(root, n), { force: true })))
  }
  const remove = async (id) => {
    await removeCode(id)
    return fsp.rm(fileOf(id)).then(() => true, (err) => {
      if (err.code === 'ENOENT') return false
      throw err
    })
  }
  return { get, save, list, remove, saveCode, readCode }
}

module.exports = { applyRender, assertTransition, transition, createCreationStore, newCreationId, qualityOf, versionsOf, addVersion, settleVersion, interruptReview, ACTIVE_REVIEW }
