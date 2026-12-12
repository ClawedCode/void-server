// Owner-only API under /api/devtools. Every action that changes something is audited as plugin.devtools.<action>
// with ids, counts and outcomes, never command lines, prompts, commit messages or output:
// process.kill (pid; signal, name, outcome, whether it is still alive), git.stage / git.unstage (path count),
// git.commit (sha; file count, message length), agent.start (session id; preset, harness, prompt length,
// timeout) and agent.cancel (session id). A refused kill is audited too.
const SSE_PING_MS = 20000

const wantsTrue = (value) => value === '1' || value === 'true'

function createRouter ({ express, processes, git, sessions, checkout, audit, requireOwner }) {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/status', (req, res) => res.json({
    success: true,
    checkout: { root: checkout.root, isTestCheckout: checkout.isTestCheckout },
    platform: process.platform
  }))

  // ---- processes ----

  router.get('/processes', async (req, res) => res.json({ success: true, ...(await processes.list()) }))

  router.post('/processes/:pid/kill', async (req, res) => {
    const { signal, expectedCommand } = req.body || {}
    const target = String(req.params.pid).slice(0, 20)
    const result = await processes.kill({ pid: req.params.pid, signal, expectedCommand }).catch((err) => {
      audit(req, 'process.kill', target, { signal: String(signal).slice(0, 10), outcome: 'refused', status: err.status || 500 })
      throw err
    })
    audit(req, 'process.kill', String(result.pid), { signal: result.signal, name: result.name, outcome: 'sent', alive: result.alive })
    res.json({ success: true, ...result })
  })

  // ---- git ----

  router.get('/git/status', async (req, res) => res.json({ success: true, status: await git.status() }))

  router.get('/git/diff', async (req, res) => res.json({ success: true, diff: await git.diff({ path: req.query.path, staged: wantsTrue(req.query.staged) }) }))

  router.post('/git/stage', async (req, res) => {
    const result = await git.stage(req.body?.paths)
    audit(req, 'git.stage', null, { count: result.staged.length })
    res.json({ success: true, ...result })
  })

  router.post('/git/unstage', async (req, res) => {
    const result = await git.unstage(req.body?.paths)
    audit(req, 'git.unstage', null, { count: result.unstaged.length })
    res.json({ success: true, ...result })
  })

  router.post('/git/commit', async (req, res) => {
    const message = req.body?.message
    const result = await git.commit(message)
    audit(req, 'git.commit', result.sha, { files: result.files, messageLength: message.length })
    res.json({ success: true, ...result })
  })

  // ---- agent console ----

  router.get('/agent/presets', (req, res) => res.json({ success: true, presets: checkout.agents() }))

  router.get('/agent/sessions', async (req, res) => res.json({ success: true, sessions: await sessions.list(), running: sessions.current() }))

  router.post('/agent/sessions', async (req, res) => {
    const { preset, prompt, timeoutMinutes } = req.body || {}
    const session = await sessions.start({ preset, prompt, timeoutMinutes })
    audit(req, 'agent.start', session.id, { preset: session.preset, harness: session.harness, promptLength: prompt.length, timeoutMinutes: session.timeoutMinutes })
    res.status(201).json({ success: true, session })
  })

  router.get('/agent/sessions/:id', async (req, res) => res.json({ success: true, session: await sessions.get(req.params.id) }))

  router.post('/agent/sessions/:id/cancel', async (req, res) => {
    const result = await sessions.cancel(req.params.id)
    audit(req, 'agent.cancel', result.id, {})
    res.json({ success: true })
  })

  // Server-sent events: { type: 'snapshot', session } with the output so far, then { type: 'output', text } as it
  // arrives and { type: 'end', session } when the run ends (at once for a finished session).
  router.get('/agent/sessions/:id/stream', async (req, res) => {
    const session = await sessions.get(req.params.id)
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`)
    send({ type: 'snapshot', session })
    const end = async () => {
      const { output, ...done } = await sessions.get(session.id)
      send({ type: 'end', session: done })
      res.end()
    }
    if (session.status !== 'running') return end()
    const ping = setInterval(() => res.write(': ping\n\n'), SSE_PING_MS)
    const off = sessions.subscribe(session.id, (event) => {
      send(event)
      if (event.type === 'end') res.end()
    })
    res.on('close', () => {
      clearInterval(ping)
      off?.()
    })
    if (!off) end() // it ended between the read and the subscription
  })

  return router
}

module.exports = { createRouter }
