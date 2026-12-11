#!/usr/bin/env node
/**
 * Boot smoke test: starts `node server/index.js` in lite mode (no Neo4j/IPFS/Ollama) with a
 * throwaway data dir, a minimal allowlisted env and a random free port, then checks that
 * GET /health answers 200, the process stays up, and SIGTERM shuts it down cleanly.
 *
 * Usage: npm run smoke   (exits non-zero on failure)
 */
const { spawn } = require('child_process')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const HEALTH_TIMEOUT_MS = 30000
const STAY_UP_MS = 2000
const SHUTDOWN_TIMEOUT_MS = 15000
const LOG_TAIL_LINES = 60

// Host variables the child may inherit; everything else is dropped so local config can't leak in
const PASSTHROUGH_ENV = ['PATH', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'ComSpec', 'PATHEXT', 'LANG']

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer()
  srv.unref()
  srv.on('error', reject)
  srv.listen(0, '127.0.0.1', () => {
    const { port } = srv.address()
    srv.close(() => resolve(port))
  })
})

const getStatus = (port, urlPath = '/health') => new Promise(resolve => {
  const req = http.get({ host: '127.0.0.1', port, path: urlPath, timeout: 2000 }, res => {
    res.resume()
    res.on('end', () => resolve(res.statusCode))
  })
  req.on('timeout', () => req.destroy())
  req.on('error', () => resolve(null))
})

const buildEnv = (tmp, port) => {
  const env = Object.fromEntries(PASSTHROUGH_ENV.filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]))
  return {
    ...env,
    HOME: tmp,
    USERPROFILE: tmp,
    NODE_ENV: 'production',
    VOID_LITE_MODE: 'true',
    VOID_DATA_DIR: path.join(tmp, 'data'),
    CONTENT_DIR: path.join(tmp, 'content'),
    PORT: String(port)
  }
}

const exitOf = (child) => new Promise(resolve => {
  if (child.exitCode !== null || child.signalCode !== null) return resolve({ code: child.exitCode, signal: child.signalCode })
  child.once('exit', (code, signal) => resolve({ code, signal }))
})

// Resolves null on timeout; the timer is unref'd so it never holds the process open
const withTimeout = (promise, ms) => Promise.race([promise, new Promise(resolve => setTimeout(resolve, ms, null).unref())])

const run = async (log, tmp) => {
  const port = await freePort()
  const dataDir = path.join(tmp, 'data')
  fs.mkdirSync(dataDir, { recursive: true })

  console.log(`smoke: booting server/index.js (lite mode) on port ${port}`)
  // cwd is the temp dir so a local .env (dotenv reads it from cwd) is never picked up
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: tmp,
    env: buildEnv(tmp, port),
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const collect = chunk => log.push(...chunk.toString().split('\n').filter(Boolean))
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  const exited = exitOf(child)

  const stop = () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }
  try {
    const deadline = Date.now() + HEALTH_TIMEOUT_MS
    let status = null
    while (Date.now() < deadline && child.exitCode === null && status !== 200) {
      status = await getStatus(port)
      if (status !== 200) await sleep(250)
    }
    if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}`)
    if (status !== 200) throw new Error(`GET /health did not return 200 within ${HEALTH_TIMEOUT_MS}ms (last: ${status})`)
    console.log('smoke: GET /health -> 200')

    await sleep(STAY_UP_MS)
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('server exited after becoming healthy')
    console.log(`smoke: still running after ${STAY_UP_MS}ms`)

    // The owner gate: API routes refuse callers without the owner key; sign-in status stays public.
    for (const [urlPath, expected] of [['/api/memories', 401], ['/wallet/api/wallet/groups', 401], ['/api/owner/status', 200]]) {
      const got = await getStatus(port, urlPath)
      if (got !== expected) throw new Error(`GET ${urlPath} returned ${got}, expected ${expected}`)
    }
    console.log('smoke: API routes need the owner key')

    if (!fs.existsSync(path.join(dataDir, '.owner-key'))) throw new Error('owner key not created in VOID_DATA_DIR')
    console.log('smoke: data written to the temp data dir')

    child.kill('SIGTERM')
    const result = await withTimeout(exited, SHUTDOWN_TIMEOUT_MS)
    if (!result) throw new Error(`server did not exit within ${SHUTDOWN_TIMEOUT_MS}ms of SIGTERM`)
    if (result.code !== 0) throw new Error(`server exited with code ${result.code} signal ${result.signal} after SIGTERM`)
    console.log('smoke: clean shutdown on SIGTERM (exit 0)')
  } finally {
    stop()
  }
}

const main = async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-smoke-'))
  const log = []
  const ok = await run(log, tmp).then(() => true, err => {
    console.error(`smoke: FAIL - ${err.message}`)
    console.error(`--- last ${LOG_TAIL_LINES} server log lines ---`)
    log.slice(-LOG_TAIL_LINES).forEach(line => console.error(line))
    return false
  })
  fs.rmSync(tmp, { recursive: true, force: true })
  if (!ok) process.exit(1)
  console.log('smoke: PASS')
}

main()
