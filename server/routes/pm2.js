// PM2 process list and log streaming (Logs page). Owner-only.
// pm2 runs as `node <pm2 bin> ...args` with an argument array: no shell, so request values
// cannot inject commands, and it works the same on Windows (where npx needs a shell).
const express = require('express')
const childProcess = require('child_process')
const { requireOwner } = require('../middleware/require-owner')

const PM2_BIN = require.resolve('pm2/bin/pm2')

// A process name, id or 'all'. Must not start with '-' so it cannot be read as a pm2 option.
const PROCESS_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const MAX_LINES = 1000

const clampLines = (value) => {
  const n = Number.parseInt(value, 10)
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), MAX_LINES) : 100
}

const logEvent = (message, stream) =>
  `data: ${JSON.stringify({ type: 'log', message, stream, timestamp: new Date().toISOString() })}\n\n`

const createPm2Routes = ({ execFile = childProcess.execFile, spawn = childProcess.spawn } = {}) => {
  const router = express.Router()
  const pm2Args = (args) => [PM2_BIN, ...args]
  const runPm2 = (args) => new Promise((resolve, reject) => {
    execFile(process.execPath, pm2Args(args), { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })

  router.use(requireOwner)

  router.get('/processes', (req, res) => {
    runPm2(['jlist']).then((stdout) => {
      // PM2 sometimes prints extra text before the JSON (e.g. ">>> In-memory PM2...")
      const jsonStart = stdout.indexOf('[')
      const processes = JSON.parse(jsonStart >= 0 ? stdout.slice(jsonStart) : '[]')
      res.json({
        success: true,
        processes: processes.map(p => ({
          name: p.name,
          pm_id: p.pm_id,
          status: p.pm2_env?.status,
          memory: p.monit?.memory,
          cpu: p.monit?.cpu,
          uptime: p.pm2_env?.pm_uptime
        }))
      })
    }).catch((error) => {
      console.log(`❌ pm2 jlist failed: ${error.message}`)
      res.status(500).json({ success: false, error: 'Failed to list PM2 processes' })
    })
  })

  // Server-sent events: recent lines first, then live lines until the client disconnects.
  router.get('/logs', (req, res) => {
    const processName = req.query.process ?? 'all'
    if (typeof processName !== 'string' || !PROCESS_NAME.test(processName)) {
      return res.status(400).json({ success: false, error: 'Invalid process name' })
    }
    const target = processName === 'all' ? [] : [processName]
    const initialLines = clampLines(req.query.lines)

    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.write(': connected\n\n')

    let tail = null
    let closed = false
    const cleanup = () => {
      closed = true
      if (tail && !tail.killed) tail.kill()
      tail = null
    }
    // Watch the response: a request can emit 'close' once its (empty) body is consumed.
    res.on('close', cleanup)

    const writeLines = (stream) => (data) => {
      if (res.writableEnded) return cleanup()
      data.toString().split('\n').filter(line => line.trim()).forEach(line => res.write(logEvent(line, stream)))
    }

    runPm2(['logs', ...target, '--lines', String(initialLines), '--nostream', '--raw'])
      .then(writeLines('out'), () => {})
      .then(() => {
        if (closed || res.writableEnded) return
        tail = spawn(process.execPath, pm2Args(['logs', ...target, '--lines', '0', '--raw']), { windowsHide: true })
        tail.stdout.on('data', writeLines('out'))
        tail.stderr.on('data', writeLines('err'))
        tail.on('error', (error) => {
          if (!res.writableEnded) res.write(logEvent(`[ERROR] Failed to spawn pm2: ${error.message}`, 'err'))
          cleanup()
        })
        tail.on('exit', cleanup)
      })
  })

  return router
}

module.exports = { createPm2Routes }
