#!/usr/bin/env node
// Safe self-update for a git checkout of void-server; the steps live in scripts/lib/updater.js.
// CommonJS like the rest of scripts/, so the server lint rules (no shell commands) and the unit tests
// cover it. update.sh and update.ps1 call it; the server starts it with --detach (POST /api/version/update).
// Status: data/update/status.json; log: data/update/update.log.
const childProcess = require('child_process')
const fs = require('fs')
const path = require('path')
const { DATA_DIR } = require('../server/utils/data-dir')
const { createUpdateState, logFile, newRunId, initialStatus } = require('../server/lib/update-state')
const { createPm2Service } = require('../server/services/pm2-service')
const {
  createUpdater, assessTarget, breakingFromChangelog, breakingFromFragment, newBreakingEntries
} = require('./lib/updater')

const ROOT = path.join(__dirname, '..')
const OUTPUT_CAP = 256 * 1024
const EXIT = { ok: 0, failed: 1, usage: 2, refused: 3 }

const VALUE_FLAGS = ['--branch', '--remote', '--port', '--health-timeout', '--check-archive', '--from-version', '--adopt-lock', '--run-id']
const BOOLEAN_FLAGS = ['--no-compose', '--json', '--help', '--from-archive', '--compose-changed', '--detach', '--worker']

const USAGE = `Usage: node scripts/update.js [options]
  --branch <name>          branch to follow (default: VOID_UPDATE_BRANCH or main)
  --remote <name>          remote to fetch from (default: origin)
  --port <n>               port the server answers /health on (default: PORT or 4420)
  --health-timeout <s>     seconds to wait for a healthy server after each restart (default 120)
  --no-compose             never run docker compose, even when docker-compose.yml changed
  --json                   print the final status as JSON
  --help                   show this help
Archive (non-git) installs, used by update.sh / update.ps1:
  --check-archive <dir>    compare an unpacked release with this install; refuse majors and breaking releases
  --from-archive           the release is already copied in: skip the git steps, always install
  --from-version <v>       with --from-archive: the version installed before
  --compose-changed        with --from-archive: docker-compose.yml changed
Used by the server (POST /api/version/update):
  --detach                 run the update in a detached process and return at once
  --adopt-lock <pid>       take over the update lock the server (pid) took for this run
  --run-id <id>            status id the server already announced
Exit codes: 0 updated or up to date, 1 failed, 2 bad arguments, 3 refused (nothing changed).`

/** Parses argv into options; { error } on a bad argument. */
const parseArgs = (argv, env = process.env) => {
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (BOOLEAN_FLAGS.includes(arg)) flags[arg] = true
    else if (VALUE_FLAGS.includes(arg)) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) return { error: `${arg} needs a value` }
      flags[arg] = argv[++i]
    } else return { error: `Unknown option: ${arg}` }
  }
  const port = Number(flags['--port'] ?? env.PORT ?? 4420)
  const healthTimeout = Number(flags['--health-timeout'] ?? 120)
  const adoptLock = flags['--adopt-lock'] === undefined ? null : Number(flags['--adopt-lock'])
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: `Invalid port: ${flags['--port'] ?? env.PORT}` }
  if (!Number.isFinite(healthTimeout) || healthTimeout <= 0) return { error: `Invalid --health-timeout: ${flags['--health-timeout']}` }
  if (adoptLock !== null && (!Number.isInteger(adoptLock) || adoptLock <= 0)) return { error: `Invalid --adopt-lock: ${flags['--adopt-lock']}` }
  const name = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/
  const branch = flags['--branch'] ?? env.VOID_UPDATE_BRANCH ?? 'main'
  const remote = flags['--remote'] ?? 'origin'
  if (!name.test(branch) || branch.includes('..')) return { error: `Invalid branch: ${branch}` }
  if (!name.test(remote) || remote.includes('..')) return { error: `Invalid remote: ${remote}` }
  if (flags['--run-id'] !== undefined && !/^[A-Za-z0-9-]{1,64}$/.test(flags['--run-id'])) return { error: `Invalid --run-id: ${flags['--run-id']}` }
  return {
    help: !!flags['--help'],
    json: !!flags['--json'],
    detach: !!flags['--detach'],
    worker: !!flags['--worker'],
    checkArchive: flags['--check-archive'] ?? null,
    adoptLock,
    runId: flags['--run-id'] ?? null,
    updater: {
      branch,
      remote,
      port,
      healthTimeoutMs: healthTimeout * 1000,
      compose: !flags['--no-compose'],
      archive: !!flags['--from-archive'],
      fromVersion: flags['--from-version'] ?? null,
      composeChanged: !!flags['--compose-changed']
    }
  }
}

// --- process runners: argument arrays, never a shell ----------------------------------------------

/**
 * Runs file with args; resolves { code, stdout, stderr } and never rejects (a spawn error is code -1).
 * Output is passed to onOutput as it arrives and kept (capped) for error messages.
 */
const runCommand = (file, args, { cwd = ROOT, env = process.env, timeoutMs = 0, onOutput = () => {}, spawn = childProcess.spawn } = {}) => new Promise((resolve) => {
  const child = spawn(file, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const out = { stdout: '', stderr: '' }
  const collect = (stream) => (chunk) => {
    const text = chunk.toString()
    out[stream] = (out[stream] + text).slice(-OUTPUT_CAP)
    onOutput(text)
  }
  child.stdout?.on('data', collect('stdout'))
  child.stderr?.on('data', collect('stderr'))
  const timer = timeoutMs ? setTimeout(() => { out.stderr += `\nTimed out after ${timeoutMs} ms`; child.kill() }, timeoutMs) : null
  let settled = false
  const settle = (code) => {
    if (settled) return
    settled = true
    if (timer) clearTimeout(timer)
    resolve({ code, ...out })
  }
  child.on('error', (err) => { out.stderr += err.message; settle(-1) })
  child.on('close', (code) => settle(code === null ? -1 : code))
})

// git never prompts (a detached update has no terminal) and never follows a GIT_DIR from the caller.
const gitEnv = (env) => {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...rest } = env
  return { ...rest, GIT_TERMINAL_PROMPT: '0' }
}

// npm's own CLI script, run with this node: works on Windows, where npm is a .cmd that needs a shell.
const npmCommand = (env = process.env, execPath = process.execPath, exists = fs.existsSync) => {
  const candidates = [
    env.npm_execpath,
    path.join(path.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  ].filter(file => file && /npm-cli\.js$/.test(file))
  const cli = candidates.find(file => exists(file))
  return cli ? [execPath, [cli]] : ['npm', []]
}

/** The real runners for createUpdater. log(line) writes to the console and/or the log file. */
const createRunners = ({ root = ROOT, log, env = process.env, pm2Service = createPm2Service() }) => {
  const echo = (text) => log(text.replace(/\n$/, ''), { raw: true })
  const announce = (file, args) => log(`$ ${[file, ...args].join(' ')}`)
  const [npmFile, npmPrefix] = npmCommand(env)

  const git = (args, { quiet = false } = {}) => {
    if (!quiet) announce('git', args)
    return runCommand('git', ['-c', 'core.quotePath=false', ...args], {
      cwd: root, env: gitEnv(env), timeoutMs: 120000, onOutput: quiet ? () => {} : echo
    })
  }
  const npm = (args) => {
    announce('npm', args)
    return runCommand(npmFile, [...npmPrefix, ...args], { cwd: root, env, onOutput: echo })
  }
  const node = (args) => {
    announce('node', args)
    return runCommand(process.execPath, args, { cwd: root, env, onOutput: echo })
  }
  const docker = (args) => {
    announce('docker', args)
    return runCommand('docker', args, { cwd: root, env, timeoutMs: 600000, onOutput: echo })
  }
  // pm2 through the shared pm2 service (node <pm2 bin> ...args, no shell).
  const pm2 = (args) => {
    announce('pm2', args)
    return runCommand(null, args, {
      cwd: root,
      env,
      timeoutMs: 120000,
      onOutput: echo,
      spawn: (_file, argv, opts) => pm2Service.spawnPm2(argv, opts)
    })
  }
  const http = (url, { headers = {}, timeoutMs = 3000 } = {}) => fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
    .then(async res => ({ status: res.status, body: await res.json().catch(() => null) }))
    .catch(() => null)

  return { git, npm, node, docker, pm2, http }
}

// --- archive (non-git) installs -----------------------------------------------------------------

const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)

const breakingInTree = (dir) => {
  const entries = breakingFromChangelog(readText(path.join(dir, 'CHANGELOG.md')))
  const fragmentDir = path.join(dir, '.changelog')
  const fragments = fs.existsSync(fragmentDir) ? fs.readdirSync(fragmentDir).filter(f => f.endsWith('.md') && f !== 'README.md') : []
  for (const file of fragments) entries.push(...breakingFromFragment(readText(path.join(fragmentDir, file))))
  return entries
}

const versionInTree = (dir) => {
  const text = readText(path.join(dir, 'package.json'))
  return text ? JSON.parse(text).version : null
}

/** Same version checks as the git preflight, for an unpacked release archive. */
const checkArchive = (currentDir, newDir) => assessTarget({
  fromVersion: versionInTree(currentDir),
  toVersion: versionInTree(newDir),
  breaking: newBreakingEntries(breakingInTree(currentDir), breakingInTree(newDir))
})

// --- modes -------------------------------------------------------------------------------------

const timestamp = () => new Date().toISOString()

// Console and/or log file. Command output (raw) is written as is; messages get a timestamp.
const createLog = ({ toConsole, file }) => (text, { raw = false } = {}) => {
  const line = raw ? `${text}\n` : `[${timestamp()}] ${text}\n`
  if (toConsole) process.stdout.write(line)
  if (file) fs.appendFileSync(file, line)
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const exitCodeFor = (status) => (status.state === 'succeeded' ? EXIT.ok : status.state === 'refused' ? EXIT.refused : EXIT.failed)

// Runs the state machine in this process. The worker's stdout is already the log file.
const runHere = async (opts, { worker }) => {
  const state = createUpdateState({ dataDir: DATA_DIR })
  const id = opts.runId || newRunId()
  const locked = opts.adoptLock ? await state.adoptLock(opts.adoptLock) : (await state.acquireLock()).ok
  if (!locked) {
    const holder = await state.lockHolder()
    const message = opts.adoptLock
      ? `Could not take over the update lock from pid ${opts.adoptLock}`
      : `Another update is running (pid ${holder?.pid}, started ${holder?.startedAt}); see data/update/status.json`
    process.stdout.write(`❌ ${message}\n`)
    if (opts.adoptLock) await state.writeStatus({ ...initialStatus({ id, trigger: 'server' }), state: 'failed', result: { outcome: 'failed', code: 'lock-handoff', message } })
    return EXIT.refused
  }
  // The worker's log was rotated by the launcher, and its stdout is the log file.
  if (!worker) await state.rotateLog()
  const log = createLog({ toConsole: true, file: worker ? null : logFile(DATA_DIR) })

  const updater = createUpdater({
    root: ROOT,
    dataDir: DATA_DIR,
    ...createRunners({ log }),
    exists: fs.existsSync,
    readFile: readText,
    sleep,
    log,
    state,
    options: { ...opts.updater, id, trigger: opts.adoptLock ? 'server' : 'cli' }
  })
  const status = await updater.run().catch(err => updater.crash(err)).finally(() => state.releaseLock())
  if (opts.json) process.stdout.write(`${JSON.stringify(status, null, 2)}\n`)
  return exitCodeFor(status)
}

// Starts a worker that outlives the caller: detached, its own session, stdio on the log file. The
// caller (the server) exits right after or is restarted by the update; the worker is no child of the
// server any more once this launcher exits, so restarting the server's process tree cannot reach it.
const detach = async (argv) => {
  const state = createUpdateState({ dataDir: DATA_DIR })
  await state.rotateLog()
  const fd = fs.openSync(logFile(DATA_DIR), 'a')
  const args = [__filename, '--worker', ...argv.filter(arg => arg !== '--detach')]
  const child = childProcess.spawn(process.execPath, args, {
    cwd: ROOT, detached: true, stdio: ['ignore', fd, fd], windowsHide: true, shell: false
  })
  child.unref()
  fs.closeSync(fd)
  process.stdout.write(`${JSON.stringify({ pid: child.pid })}\n`)
  return EXIT.ok
}

const main = async (argv) => {
  const opts = parseArgs(argv)
  if (opts.error) {
    process.stderr.write(`${opts.error}\n\n${USAGE}\n`)
    return EXIT.usage
  }
  if (opts.help) {
    process.stdout.write(`${USAGE}\n`)
    return EXIT.ok
  }
  if (opts.checkArchive) {
    const manual = checkArchive(ROOT, path.resolve(opts.checkArchive))
    if (!manual) return EXIT.ok
    process.stdout.write(`Manual update required (${manual.code}): ${manual.message}\n`)
    return EXIT.refused
  }
  if (opts.detach) return detach(argv)
  return runHere(opts, { worker: opts.worker })
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code })
}

module.exports = { main, parseArgs, runCommand, gitEnv, npmCommand, createRunners, checkArchive, EXIT }
