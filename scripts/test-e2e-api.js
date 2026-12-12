#!/usr/bin/env node
/**
 * API E2E run against a throwaway server: boots `node server/index.js` in lite mode (no Neo4j, IPFS
 * or Ollama) with a temp data dir and the boot smoke test's allowlisted env, waits for /health, runs
 * the Cucumber `api` profile (cucumber.js) without a browser, then stops the server and deletes the
 * temp dir. Never touches data/ or a server already running.
 *
 * Usage: npm run test:e2e:api [-- <extra cucumber args>]
 *   VOID_E2E_PORT  port for the server (default: a random free port)
 */
const { spawn, spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { ROOT, freePort, getStatus, buildEnv, exitOf, withTimeout, sleep } = require('./smoke-boot')

const HEALTH_TIMEOUT_MS = 60000
const SHUTDOWN_TIMEOUT_MS = 15000
const LOG_TAIL_LINES = 80

const waitForHealth = async (child, port) => {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS
  while (Date.now() < deadline && child.exitCode === null) {
    if (await getStatus(port) === 200) return true
    await sleep(250)
  }
  return false
}

const stopServer = async (child, exited) => {
  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  if (!(await withTimeout(exited, SHUTDOWN_TIMEOUT_MS))) child.kill('SIGKILL')
}

const main = async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-e2e-api-'))
  const port = Number(process.env.VOID_E2E_PORT) || await freePort()
  const dataDir = path.join(tmp, 'data')
  fs.mkdirSync(dataDir, { recursive: true })

  console.log(`e2e-api: booting server/index.js (lite mode) on port ${port}`)
  const log = []
  // cwd is the temp dir so a local .env (dotenv reads it from cwd) is never picked up
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: tmp,
    // The relay URL refuses connections, so a run never registers with the public relay hub
    env: { ...buildEnv(tmp, port), RELAY_URL: 'http://127.0.0.1:9' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const collect = chunk => log.push(...chunk.toString().split('\n').filter(Boolean))
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  const exited = exitOf(child)

  let status = 1
  if (await waitForHealth(child, port)) {
    console.log('e2e-api: server healthy, running the api profile')
    const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'test-e2e.js'), '--profile', 'api', ...process.argv.slice(2)], {
      cwd: ROOT,
      stdio: 'inherit',
      env: {
        ...process.env,
        TEST_ENV: 'native',
        TEST_NO_BROWSER: 'true',
        TEST_APP_URL: `http://127.0.0.1:${port}`,
        TEST_OWNER_KEY: fs.readFileSync(path.join(dataDir, '.owner-key'), 'utf8').trim()
      }
    })
    status = result.status === null ? 1 : result.status
  } else {
    console.error(`e2e-api: server did not answer GET /health within ${HEALTH_TIMEOUT_MS}ms (exit code ${child.exitCode})`)
  }

  await stopServer(child, exited)
  if (status !== 0) {
    console.error(`--- last ${LOG_TAIL_LINES} server log lines ---`)
    log.slice(-LOG_TAIL_LINES).forEach(line => console.error(line))
  }
  fs.rmSync(tmp, { recursive: true, force: true })
  process.exit(status)
}

main()
