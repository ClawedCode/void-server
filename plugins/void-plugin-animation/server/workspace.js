// The creations workspace: turns a skill (or imported HTML) plus params, seed and profile into
// renderer input, previews a single frame, starts video renders and keeps creations in step with
// them. Talks to void-server only through the media and ipfs services it is given. Each creation's
// rendered code is kept as version 1 for the AI review (reviewer.js); endStaleReview ends a review
// whose job is gone.
const crypto = require('crypto')
const { composeCode } = require('./compose')
const { importHtml, MAX_HTML_BYTES } = require('./html-import')
const { deriveParams, resolveParams, assertSeed, assertProfile, PROFILES, DEFAULT_PROFILE } = require('./variation')
const { applyRender, assertTransition, transition, newCreationId, versionsOf, interruptReview, ACTIVE_REVIEW } = require('./creations')
const { bad, notFound } = require('./errors')

const VIDEO_FORMATS = ['mp4', 'webm', 'gif']
const DEFAULTS = { width: 480, height: 270, fps: 30, durationSec: 4, format: 'mp4', atSec: 1, seed: 1 }
const MAX_TITLE = 80
// What to render; preview and create each take their own extra fields
const SOURCE_FIELDS = new Set(['skillId', 'code', 'html', 'params', 'seed', 'profile', 'width', 'height'])
const ORIGIN_LABELS = { code: 'the skill code', generated: 'the generated prelude', import: 'the imported script' }
// An edited skill example has the same cap as imported HTML
const MAX_CODE_BYTES = MAX_HTML_BYTES

const originLabel = (origin) => ORIGIN_LABELS[origin] || `asset ${origin}`

const assertCode = (code) => {
  if (typeof code !== 'string' || !code.trim()) throw bad('code must be the example code as a non-empty string')
  if (Buffer.byteLength(code, 'utf8') > MAX_CODE_BYTES) throw bad(`code must be at most ${MAX_CODE_BYTES / 1024} KB`)
  return code
}

// A renderer error whose line counts lines of the composed code, rewritten to point at the skill
// code, an asset or the imported script
const mapRenderError = (err, mapLine) => {
  if (!err || !Number.isInteger(err.line)) return err
  const mapped = mapLine(err.line)
  if (!mapped.origin) return err
  const where = mapped.line ? `line ${mapped.line} of ${originLabel(mapped.origin)}` : originLabel(mapped.origin)
  err.message = String(err.message).replace(`line ${err.line}`, where)
  if (Array.isArray(err.errors)) err.errors = err.errors.map(e => ({ ...e, ...(Number.isInteger(e.line) ? mapLine(e.line) : {}) }))
  return Object.assign(err, { line: mapped.line, origin: mapped.origin })
}

const createWorkspace = ({ media, ipfs, store, skills, invalidSkills = [], library, endStaleReview = null, now = () => new Date().toISOString() }) => {
  // Without a reviewer (tests) no job can be running, so a running review is simply interrupted
  const endStale = endStaleReview || ((creation) => store.save(interruptReview(creation, now())))

  const skillOrThrow = (id) => {
    if (typeof id !== 'string' || !skills.has(id)) throw notFound(`Unknown skill ${id}`)
    return skills.get(id)
  }

  const summary = (skill) => {
    const { doc, code, ...rest } = skill
    return rest
  }

  // Request body -> { input (renderer input without format/time), source fields for the creation, mapLine }
  const prepare = (body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('The request body must be a JSON object')
    const unknown = Object.keys(body).filter(k => !SOURCE_FIELDS.has(k))
    if (unknown.length) throw bad(`Unknown field(s): ${unknown.join(', ')}`)
    const seed = assertSeed(body.seed ?? DEFAULTS.seed)
    if ((body.skillId === undefined) === (body.html === undefined)) throw bad('Send either skillId or html')

    if (body.html !== undefined) {
      if (body.params !== undefined || body.profile !== undefined || body.code !== undefined) throw bad('params, profile and code apply to skills, not imported HTML')
      const imported = importHtml(body.html)
      const mapLine = (line) => (line > imported.preludeLines ? { origin: 'import', line: line - imported.preludeLines } : { origin: 'generated', line: null })
      return {
        input: { kind: 'canvas', code: imported.code, width: body.width ?? imported.width, height: body.height ?? imported.height, seed },
        source: { source: 'import', skillId: null, skillVersion: null, params: null, profile: null, assets: [], code: imported.code, importNotes: imported.notes },
        title: `Imported sketch #${seed}`,
        mapLine
      }
    }

    const skill = skillOrThrow(body.skillId)
    const profile = body.profile === undefined ? null : assertProfile(body.profile)
    const params = resolveParams(skill, body.params ?? {})
    const types = Object.fromEntries(skill.params.map(p => [p.name, p.type]))
    // code: the owner's edit of the skill's example, composed with the skill's params and assets like the original
    const code = body.code === undefined ? skill.code : assertCode(body.code)
    const composed = composeCode({ kind: skill.kind, code, params, seed, library, types })
    return {
      input: { kind: skill.kind, code: composed.code, width: body.width ?? DEFAULTS.width, height: body.height ?? DEFAULTS.height, seed },
      source: { source: 'skill', skillId: skill.id, skillVersion: skill.version, exampleEdited: code !== skill.code, params, profile, assets: composed.used },
      title: `${skill.name} #${seed}`,
      mapLine: composed.mapLine
    }
  }

  // Keeps a rendering creation in step with its render, ends a review whose job is gone, saves any change
  // -> the creation, or null if it was deleted meanwhile
  const sync = async (stored) => {
    const creation = stored.review?.status === ACTIVE_REVIEW ? await endStale(stored) : stored
    if (creation?.status !== 'rendering') return creation
    const next = applyRender(creation, await media.get(creation.renderId), now())
    const changed = next.status !== creation.status || next.progress !== creation.progress
    return changed ? store.save(next) : next
  }

  const find = async (id) => {
    const creation = await store.get(id)
    const synced = creation && await sync(creation)
    if (!synced) throw notFound('Creation not found')
    return synced
  }

  return {
    profiles: () => Object.keys(PROFILES),

    skills: () => [...skills.values()].map(summary),
    skill: (id) => skillOrThrow(id),
    invalidSkills: () => invalidSkills,
    assets: () => [...library.assets.values()].map(({ source, ...rest }) => rest),
    assetErrors: () => library.errors,

    vary: ({ skillId, seed, profile = DEFAULT_PROFILE } = {}) => ({ params: deriveParams(skillOrThrow(skillId), { seed, profile }), profile }),

    // The code the renderer would run for this source, without rendering: { code, kind, assets, params }
    compose: (body = {}) => {
      const { input, source } = prepare(body)
      return { code: input.code, kind: input.kind, assets: source.assets, params: source.params }
    },

    // One PNG frame at atSec: { image (data: URL), check, params, width, height }
    preview: async (body = {}) => {
      const { atSec = DEFAULTS.atSec, fps = DEFAULTS.fps, ...rest } = body
      const prepared = prepare(rest)
      const { png, check } = await media.still({ ...prepared.input, fps, format: 'png', atSec })
        .catch(err => { throw mapRenderError(err, prepared.mapLine) })
      return {
        image: `data:image/png;base64,${png.toString('base64')}`,
        check,
        params: prepared.source.params,
        width: prepared.input.width,
        height: prepared.input.height
      }
    },

    // Starts a video render and records the creation
    create: async (body = {}) => {
      const { fps = DEFAULTS.fps, durationSec = DEFAULTS.durationSec, format = DEFAULTS.format, title, ...rest } = body
      if (!VIDEO_FORMATS.includes(format)) throw bad(`format must be one of ${VIDEO_FORMATS.join(', ')}`)
      if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.length > MAX_TITLE)) throw bad(`title must be 1-${MAX_TITLE} characters`)
      const prepared = prepare(rest)
      const input = { ...prepared.input, fps, durationSec, format }
      const { id: renderId } = await media.render(input).catch(err => { throw mapRenderError(err, prepared.mapLine) })
      const at = now()
      const creation = {
        id: newCreationId(),
        title: title ? title.trim() : prepared.title,
        ...prepared.source,
        kind: input.kind,
        seed: input.seed,
        settings: { width: input.width, height: input.height, fps, durationSec, format },
        codeSha256: crypto.createHash('sha256').update(input.code).digest('hex'),
        renderId,
        status: 'rendering',
        progress: 0,
        quality: null,
        cid: null,
        gatewayUrl: null,
        history: [],
        createdAt: at,
        updatedAt: at
      }
      await store.save(creation)
      await store.saveCode(creation.id, 1, input.code)
      return creation
    },

    list: async () => {
      const creations = []
      for (const creation of await store.list()) creations.push(await sync(creation))
      return creations.filter(Boolean)
    },
    get: find,

    // approve | reject
    act: async (id, action) => store.save(transition(await find(id), action, { now: now() })),

    // Pins the approved creation's file to IPFS and records the cid
    export: async (id) => {
      const creation = await find(id)
      assertTransition(creation, 'export')
      const file = await media.file(creation.renderId)
      if (!file) throw notFound('The rendered file is gone; render the creation again')
      const pin = await ipfs.add({ path: file.path }, { name: `${creation.id}.${creation.settings.format}` })
      return store.save(transition(creation, 'export', { now: now(), cid: pin.cid, gatewayUrl: pin.gatewayUrl || null }))
    },

    // The file of the creation's current render, or of version n (an AI review round)
    file: async (id, n) => {
      const creation = await find(id)
      const renderId = n === undefined ? creation.renderId : versionsOf(creation).find(v => v.n === n)?.renderId
      return renderId ? media.file(renderId) : null
    },

    // Deletes the creation and the render of every version (cancelling one still running); an IPFS pin stays
    remove: async (id) => {
      const creation = await store.get(id)
      if (!creation) throw notFound('Creation not found')
      const renderIds = new Set([creation.renderId, ...versionsOf(creation).map(v => v.renderId)].filter(Boolean))
      for (const renderId of renderIds) await media.remove(renderId)
      await store.remove(id)
      return creation
    }
  }
}

module.exports = { createWorkspace }
