// Finding Blender and running it.
//
// Blender is never installed or downloaded here. It is looked for at the owner's configured path (Settings on
// the page; it must be an existing executable file), else in the macOS app bundles, on each absolute PATH
// entry and in the usual Linux install places, and asked for its version (`--version`, 20 s).
//
// A render always runs the same way: execFile with the absolute program path, an argument array and
// shell: false; `-b --factory-startup -noaudio --disable-autoexec` (no user preferences or add-ons, scripts
// embedded in .blend files never auto-run), `--python <the bundled studio.py>`, and after `--` the path of
// the job file the server wrote. Owner parameters only ever reach Blender inside that JSON file, which the
// script validates before use. Blender gets a short environment allowlist (no API keys, no PYTHONPATH), a
// timeout and an output cap, and a cancel, timeout or overflow kills every process it started.
const childProcess = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { bad } = require('./errors')

const LIMITS = Object.freeze({
  versionTimeoutMs: 20 * 1000,
  renderTimeoutMs: 15 * 60 * 1000,
  outputBytes: 8 * 1024 * 1024,
  pathLength: 1024
})
const MIN_VERSION = [3, 6]
const CONTROL = /[\u0000-\u001f\u007f]/ // eslint-disable-line no-control-regex
const ENV_ALLOWLIST = ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'WINDIR', 'LANG', 'LC_ALL', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR']

const isExecutable = (file) => {
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  return Boolean(stat?.isFile() && (process.platform === 'win32' || (stat.mode & 0o111)))
}

// Where Blender usually is, in the order they are tried
const candidatePaths = ({ platform = process.platform, home = os.homedir(), pathEnv = process.env.PATH || '' } = {}) => {
  const exe = platform === 'win32' ? 'blender.exe' : 'blender'
  const onPath = pathEnv.split(path.delimiter).filter(dir => dir && path.isAbsolute(dir)).map(dir => path.join(dir, exe))
  const bundles = platform === 'darwin'
    ? ['/Applications/Blender.app/Contents/MacOS/Blender', path.join(home, 'Applications/Blender.app/Contents/MacOS/Blender')]
    : []
  const linux = platform === 'linux' ? ['/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender', '/opt/blender/blender'] : []
  return [...new Set([...bundles, ...onPath, ...linux])]
}

// The owner's Blender path: null/'' clears it; otherwise the absolute path of an existing executable file
const checkBlenderPath = (value, { executable = isExecutable } = {}) => {
  if (value === null || value === '') return null
  if (typeof value !== 'string' || value.length > LIMITS.pathLength || CONTROL.test(value) || !path.isAbsolute(value)) {
    throw bad('blenderPath must be the absolute path of the Blender program, or null')
  }
  if (!executable(value)) throw bad('blenderPath: no executable file at that path (on macOS: /Applications/Blender.app/Contents/MacOS/Blender)')
  return value
}

const parseVersion = (text) => /^Blender (\d+\.\d+(?:\.\d+)?)/m.exec(String(text))?.[1] || null

const versionSupported = (version) => {
  const [major, minor] = version.split('.').map(Number)
  return major > MIN_VERSION[0] || (major === MIN_VERSION[0] && minor >= MIN_VERSION[1])
}

const passable = (value) => typeof value === 'string' && path.isAbsolute(value) && !CONTROL.test(value)

// The one argument list a render runs with
const buildArgs = ({ script, jobFile }) => {
  if (!passable(script) || !script.endsWith('.py')) throw new Error('the studio script must be an absolute path to a .py file')
  if (!passable(jobFile) || !jobFile.endsWith('.json')) throw new Error('the job file must be an absolute path to a .json file')
  return ['-b', '--factory-startup', '-noaudio', '--disable-autoexec', '--python-exit-code', '1', '--python', script, '--', jobFile]
}

// The environment Blender runs with: the allowlisted variables that are set, and temp files in the job dir
const blenderEnv = (workDir, env = process.env) => ({
  ...Object.fromEntries(ENV_ALLOWLIST.filter(key => typeof env[key] === 'string').map(key => [key, env[key]])),
  TMPDIR: workDir,
  TEMP: workDir,
  TMP: workDir
})

// Every process below `pid` (children first found, then theirs), from one `ps` listing; [] when ps fails
const descendants = (execFile, pid) => new Promise((resolve) => {
  execFile('/bin/ps', ['-A', '-o', 'pid=,ppid='], { windowsHide: true }, (error, stdout) => {
    if (error) return resolve([])
    const children = new Map()
    for (const line of String(stdout).split('\n')) {
      const [child, parent] = line.trim().split(/\s+/).map(Number)
      if (child && parent) children.set(parent, [...(children.get(parent) || []), child])
    }
    const found = []
    for (let queue = [pid]; queue.length;) {
      const next = children.get(queue.shift()) || []
      found.push(...next)
      queue.push(...next)
    }
    resolve(found)
  })
})

const signal = (pid) => {
  // The process may have exited since it was listed
  try {
    process.kill(pid, 'SIGKILL')
  } catch {}
}

// run(file, args, { timeout, maxBuffer, env, onOutput }) -> { done, kill }. `done` resolves to
// { ok, code, stdout, stderr, timedOut, killed, overflow } and never rejects; `onOutput` gets stdout lines
// as they come. Bad input throws at once. A timeout, an output overflow or kill() stop the program and
// every process it started (taskkill /T on Windows; elsewhere the tree from ps, listed before anything is
// killed so no child is orphaned out of reach).
const createRunner = ({ execFile = childProcess.execFile, platform = process.platform } = {}) => (file, args, options = {}) => {
  if (!passable(file)) throw new Error('the program must be an absolute path')
  if (!Array.isArray(args) || !args.every(a => typeof a === 'string')) throw new Error('arguments must be an argument array of strings')
  if (options.shell) throw new Error('Blender never runs in a shell')
  const { timeout = LIMITS.versionTimeoutMs, maxBuffer = LIMITS.outputBytes, env = {}, onOutput } = options
  const state = { timedOut: false, killed: false, overflow: false }

  let child = null
  let stopping = null
  const killTree = () => {
    if (stopping || child.exitCode !== null || child.signalCode !== null) return
    if (platform === 'win32') {
      const { SystemRoot = 'C:\\Windows' } = process.env
      const taskkill = path.join(SystemRoot, 'System32', 'taskkill.exe')
      stopping = new Promise(resolve => execFile(taskkill, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, resolve))
      return
    }
    stopping = descendants(execFile, child.pid).then((tree) => [child.pid, ...tree].forEach(signal))
  }

  let timer = null
  // execFile's own cap is a backstop above ours: ours stops the whole tree first
  const done = new Promise((resolve) => {
    child = execFile(file, args, { maxBuffer: maxBuffer + 65536, env, shell: false, windowsHide: true }, (error, stdout, stderr) => {
      clearTimeout(timer)
      resolve({
        ok: !error,
        code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        ...state
      })
    })
    child.stdin?.end()
    timer = setTimeout(() => {
      state.timedOut = true
      killTree()
    }, timeout)
  })

  let bytes = 0
  let pending = ''
  const watch = (stream, lines) => stream?.on('data', (chunk) => {
    bytes += chunk.length
    if (bytes > maxBuffer && !state.overflow) {
      state.overflow = true
      killTree()
    }
    if (!lines) return
    const parts = (pending + chunk).split(/\r?\n/)
    pending = parts.pop()
    parts.forEach(onOutput)
  })
  watch(child.stdout, Boolean(onOutput))
  watch(child.stderr, false)
  if (onOutput) child.stdout?.on('end', () => { if (pending) onOutput(pending) })

  const kill = () => {
    state.killed = true
    killTree()
  }
  return { done, kill }
}

// detect() -> { available, path, version, source: 'settings' | 'auto' | null, reason }
function createBlender ({ getSettings, run = createRunner(), candidates = candidatePaths, isExecutable: executable = isExecutable }) {
  const versions = new Map()

  const versionOf = async (file) => {
    const mtime = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0
    const cached = versions.get(file)
    if (cached && cached.mtime === mtime) return cached.version
    const result = await run(file, ['--version'], { timeout: LIMITS.versionTimeoutMs, env: blenderEnv(os.tmpdir()) }).done
    const version = result.ok ? parseVersion(result.stdout) : null
    if (version) versions.set(file, { mtime, version })
    return version
  }

  const locate = async () => {
    const { blenderPath } = await getSettings()
    if (blenderPath) {
      return executable(blenderPath)
        ? { file: blenderPath, source: 'settings' }
        : { reason: `The configured Blender path is not an executable file any more: ${blenderPath}` }
    }
    const file = candidates().find(executable)
    return file
      ? { file, source: 'auto' }
      : { reason: 'Blender was not found. Install it from blender.org (on macOS into /Applications), or set the path to the Blender program below.' }
  }

  const detect = async () => {
    const found = await locate()
    const out = { available: false, path: found.file || null, version: null, source: found.source || null, reason: found.reason || null }
    if (!found.file) return out
    out.version = await versionOf(found.file)
    if (!out.version) return { ...out, reason: `${found.file} did not report a Blender version` }
    if (!versionSupported(out.version)) return { ...out, reason: `Blender ${out.version} is too old; the studio needs ${MIN_VERSION.join('.')} or newer` }
    return { ...out, available: true }
  }

  return { detect }
}

module.exports = { LIMITS, candidatePaths, checkBlenderPath, parseVersion, versionSupported, buildArgs, blenderEnv, createRunner, createBlender }
