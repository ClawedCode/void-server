// Owner-only API under /api/finetune. Dataset exports, deletions, job launches, cancels, deletions, Ollama
// registrations, settings changes and runner-token changes are audited (plugin.finetune.*) with ids, counts
// and changed keys; never dataset text, YAML or the token.
const { parseSpec, buildDataset } = require('./dataset')
const { FILES } = require('./dataset-store')
const { checkJobId } = require('./commands')
const { TOKEN_SECRET } = require('./jobs')
const { bad, notFound, conflict } = require('./errors')

const MAX_PREVIEW_ITEMS = 2000
const MAX_PREVIEW_TURN = 2000
const MAX_REWRITES = 500
const TOKEN = /^[\x21-\x7e]{16,4096}$/

const REWRITE_PROMPT = [
  'Turn the memory below into one training example for a personal assistant: a question a user could naturally ask,',
  'and an answer that states the facts of the memory accurately, adding nothing that is not in it.',
  'Reply with JSON only: {"question": "...", "answer": "..."}'
].join(' ')

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'dataset'

const clipTurns = (item) => (item.turns
  ? { ...item, turns: item.turns.map(t => ({ role: t.role, content: t.content.length > MAX_PREVIEW_TURN ? `${t.content.slice(0, MAX_PREVIEW_TURN)}…` : t.content })) }
  : item)

const countBy = (values) => {
  const counts = {}
  for (const v of values) counts[v] = (counts[v] || 0) + 1
  return counts
}

function createRouter ({ express, lib, audit, requireOwner, datasets, ai, secrets, safety, store, settings, environment, manager, ollama, workerStatus }) {
  const { asyncRoute } = lib
  const router = express.Router()
  router.use(requireOwner)

  const unavailable = () => Object.assign(new Error('Memories could not be read'), { status: 503 })

  // The chats (with their turns) and memories a spec asks for
  const loadSources = async (spec) => {
    const chats = spec.chats.enabled
      ? await Promise.all((await datasets.listChats())
        .filter(c => !spec.chats.ids.length || spec.chats.ids.includes(c.id))
        .map(async c => ({ ...c, messages: (await datasets.chatMessages(c.id)) || [] })))
      : []
    const memories = spec.memories.enabled ? await datasets.listMemories().catch(() => { throw unavailable() }) : []
    return { chats, memories }
  }

  // The optional AI rewrite of memory items: question/answer JSON from the light tier, the memory passed as
  // untrusted data; anything unusable falls back to the template
  const createRewrite = () => {
    let calls = 0
    return async (memory) => {
      if (calls >= MAX_REWRITES) return null
      calls += 1
      const reply = await ai.generate(REWRITE_PROMPT, { tier: 'light', json: true, untrusted: [{ label: 'memory', text: memory.text }] }).catch(() => null)
      const question = typeof reply?.question === 'string' ? reply.question.trim() : ''
      const answer = typeof reply?.answer === 'string' ? reply.answer.trim() : ''
      if (!question || !answer || question.length > 2000 || answer.length > 8000) return null
      return [{ role: 'user', content: question }, { role: 'assistant', content: answer }]
    }
  }

  // ---- status and sources ----

  router.get('/status', asyncRoute(async (req, res) => {
    const [env, config, token] = await Promise.all([environment.get(), settings.get(), secrets.get(TOKEN_SECRET)])
    res.json({ success: true, worker: workerStatus(), environment: env, settings: config, tokenSet: Boolean(token), sshHosts: settings.sshHosts() })
  }))

  router.post('/environment/refresh', asyncRoute(async (req, res) => {
    res.json({ success: true, environment: await environment.refresh() })
  }))

  router.get('/sources', asyncRoute(async (req, res) => {
    const chats = await datasets.listChats()
    const memories = await datasets.listMemories().then(
      list => ({
        available: true,
        total: list.length,
        categories: countBy(list.map(m => m.category || 'none')),
        scopes: countBy(list.map(m => m.scope)),
        untrusted: list.filter(m => m.untrusted).length
      }),
      () => ({ available: false, total: 0, categories: {}, scopes: {}, untrusted: 0 })
    )
    const spaces = [...new Set(chats.map(c => c.space).filter(Boolean))].sort()
    res.json({ success: true, chats, memories, spaces })
  }))

  // ---- datasets ----

  router.post('/preview', asyncRoute(async (req, res) => {
    const spec = parseSpec(req.body)
    const result = await buildDataset({ ...(await loadSources(spec)), spec, safety })
    res.json({
      success: true,
      stats: result.stats,
      items: result.items.slice(0, MAX_PREVIEW_ITEMS).map(clipTurns),
      truncated: result.items.length > MAX_PREVIEW_ITEMS
    })
  }))

  router.post('/datasets', asyncRoute(async (req, res) => {
    const { name, rewrite = false, ...options } = req.body || {}
    if (typeof rewrite !== 'boolean') throw bad('rewrite must be true or false')
    if (rewrite && !ai) throw bad('the AI rewrite needs the ai capability')
    const spec = parseSpec(options)
    const result = await buildDataset({ ...(await loadSources(spec)), spec, safety, rewrite: rewrite ? createRewrite() : null })
    if (!result.stats.kept) throw bad('nothing to export: every item was filtered out')
    const manifest = await store.save({ name, spec, result })
    audit(req, 'dataset.export', manifest.id, { format: spec.format, train: result.stats.train, val: result.stats.val, rewrite })
    res.json({ success: true, dataset: manifest, stats: result.stats })
  }))

  router.get('/datasets', asyncRoute(async (req, res) => {
    res.json({ success: true, datasets: await store.list() })
  }))

  const findDataset = async (id) => {
    if (!store.isDatasetId(id)) throw bad('invalid dataset id')
    const manifest = await store.get(id)
    if (!manifest) throw notFound('dataset not found')
    return manifest
  }

  router.get('/datasets/:id', asyncRoute(async (req, res) => {
    res.json({ success: true, dataset: await findDataset(req.params.id) })
  }))

  router.get('/datasets/:id/files/:file', asyncRoute(async (req, res) => {
    const { file } = req.params
    if (!FILES.includes(file)) throw bad(`file must be one of ${FILES.join(', ')}`)
    const manifest = await findDataset(req.params.id)
    res.attachment(`${slug(manifest.name)}-${file}`)
    res.type(file.endsWith('.jsonl') ? 'application/x-ndjson' : 'application/json')
    res.sendFile(store.filePath(manifest.id, file))
  }))

  router.delete('/datasets/:id', asyncRoute(async (req, res) => {
    const manifest = await findDataset(req.params.id)
    await store.remove(manifest.id)
    audit(req, 'dataset.delete', manifest.id, {})
    res.json({ success: true })
  }))

  // ---- training ----

  router.post('/config/preview', asyncRoute(async (req, res) => {
    const { datasetId, target, form } = req.body || {}
    res.json({ success: true, yaml: await manager.previewConfig({ datasetId, target, form }) })
  }))

  router.put('/settings', asyncRoute(async (req, res) => {
    const { value, changed } = await settings.update(req.body || {})
    if (changed.length) audit(req, 'settings.update', null, { changed })
    res.json({ success: true, settings: value })
  }))

  router.put('/runner-token', asyncRoute(async (req, res) => {
    const token = req.body?.token
    if (typeof token !== 'string' || !TOKEN.test(token)) throw bad('token must be 16 to 4096 printable characters without spaces')
    await secrets.set(TOKEN_SECRET, token, { description: 'Bearer token for the fine-tune HTTP runner' })
    audit(req, 'token.set', null, {})
    res.json({ success: true, tokenSet: true })
  }))

  router.delete('/runner-token', asyncRoute(async (req, res) => {
    if (await secrets.delete(TOKEN_SECRET)) audit(req, 'token.delete', null, {})
    res.json({ success: true, tokenSet: false })
  }))

  router.get('/jobs', asyncRoute(async (req, res) => {
    res.json({ success: true, jobs: await manager.list() })
  }))

  const findJob = async (id) => {
    const job = await manager.get(checkJobId(id))
    if (!job) throw notFound('job not found')
    return job
  }

  router.get('/jobs/:id', asyncRoute(async (req, res) => {
    res.json({ success: true, job: await findJob(req.params.id) })
  }))

  router.post('/jobs', asyncRoute(async (req, res) => {
    const { datasetId, target, form } = req.body || {}
    const job = await manager.create({ datasetId, target, form })
    audit(req, 'job.launch', job.id, { datasetId, target, baseModel: job.form.baseModel })
    res.json({ success: true, job })
  }))

  router.post('/jobs/:id/cancel', asyncRoute(async (req, res) => {
    const job = await manager.cancel(checkJobId(req.params.id))
    audit(req, 'job.cancel', job.id, { state: job.state })
    res.json({ success: true, job })
  }))

  router.delete('/jobs/:id', asyncRoute(async (req, res) => {
    const id = checkJobId(req.params.id)
    await manager.remove(id)
    audit(req, 'job.delete', id, {})
    res.json({ success: true })
  }))

  router.post('/jobs/:id/ollama', asyncRoute(async (req, res) => {
    const job = await findJob(req.params.id)
    if (job.state !== 'succeeded' || job.target !== 'local' || !job.adapterPath) {
      throw conflict('only a finished local job with an adapter on this machine can be registered')
    }
    const { name, from } = req.body || {}
    const result = await ollama.register({ jobDir: manager.jobDir(job.id), adapterPath: job.adapterPath, name, from })
    if (result.created) await manager.annotate(job.id, { ollama: { name, from, createdAt: new Date().toISOString() } })
    audit(req, 'job.ollama', job.id, { name, created: result.created })
    res.json({ success: true, result })
  }))

  return router
}

module.exports = { createRouter }
