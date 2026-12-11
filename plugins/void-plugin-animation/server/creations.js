// Creations: one JSON file per creation under <dataDir>/creations/, pointing at its render in the
// shared renderer (the video itself stays in data/media/renders/, never copied).
//
// Status machine:
//   rendering -> rendered | failed            (applyRender, following the render job)
//   rendered | rejected -> approved           (approve; only when the flash check passed)
//   rendered | approved -> rejected           (reject)
//   approved -> exported                      (export: pinned to IPFS, cid recorded)
// Deleting is allowed in every status. Each change is appended to `history`.
const crypto = require('crypto')
const fsp = require('fs').promises
const { bad, conflict } = require('./errors')

const RULES = {
  approve: { from: ['rendered', 'rejected'], to: 'approved' },
  reject: { from: ['rendered', 'approved'], to: 'rejected' },
  export: { from: ['approved'], to: 'exported' }
}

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

const createCreationStore = ({ dir, lib }) => {
  const root = lib.resolveInside(dir, 'creations')
  const fileOf = (id) => lib.resolveInside(root, `${lib.assertSafeId(id)}.json`)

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
  const remove = async (id) => fsp.rm(fileOf(id)).then(() => true, (err) => {
    if (err.code === 'ENOENT') return false
    throw err
  })
  return { get, save, list, remove }
}

module.exports = { applyRender, assertTransition, transition, createCreationStore, newCreationId }
