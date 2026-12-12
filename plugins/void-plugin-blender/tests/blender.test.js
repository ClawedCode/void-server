// Finding Blender, the fixed argument list, the environment it gets, and the runner (execFile with an argument
// array, a timeout, an output cap and a kill that takes the whole process tree). The runner tests start real
// Node child processes standing in for Blender; nothing here needs Blender itself.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
require('./support/core-lib')
const {
  LIMITS, candidatePaths, checkBlenderPath, parseVersion, versionSupported, buildArgs, blenderEnv, createRunner, createBlender
} = require('../server/blender')

const tmpDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blender-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const SCRIPT = '/plugins/void-plugin-blender/blender/studio.py'
const JOB = '/data/void-plugin-blender/work/r1/job.json'

// ---- detection ----

test('candidatePaths: the macOS app bundles, then blender on each absolute PATH entry', () => {
  const list = candidatePaths({ platform: 'darwin', home: '/var/owner', pathEnv: ['/opt/homebrew/bin', 'relative/bin', '', '/usr/bin'].join(path.delimiter) })
  assert.deepEqual(list, [
    '/Applications/Blender.app/Contents/MacOS/Blender',
    '/var/owner/Applications/Blender.app/Contents/MacOS/Blender',
    '/opt/homebrew/bin/blender',
    '/usr/bin/blender'
  ])
})

test('candidatePaths: PATH first on Linux, then the usual install places, without duplicates', () => {
  const list = candidatePaths({ platform: 'linux', home: '/home/me', pathEnv: ['/usr/bin', '/usr/local/bin'].join(path.delimiter) })
  assert.deepEqual(list, ['/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender', '/opt/blender/blender'])
})

test('checkBlenderPath: null clears; anything but the absolute path of an executable file is a 400', (t) => {
  const dir = tmpDir(t)
  const exe = path.join(dir, 'blender')
  fs.writeFileSync(exe, '#!/bin/sh\n', { mode: 0o755 })
  const plain = path.join(dir, 'notes.txt')
  fs.writeFileSync(plain, 'x', { mode: 0o644 })

  assert.equal(checkBlenderPath(null), null)
  assert.equal(checkBlenderPath(''), null)
  assert.equal(checkBlenderPath(exe), exe)
  const refused = ['blender', './blender', `${exe}\n`, `${exe}\u0000`, dir, plain, path.join(dir, 'missing'), 42, ['x'], { path: exe }, `/${'a'.repeat(1100)}`]
  if (process.platform === 'win32') refused.splice(refused.indexOf(plain), 1) // no exec bit on Windows
  for (const value of refused) {
    assert.throws(() => checkBlenderPath(value), (err) => err.status === 400, JSON.stringify(value))
  }
})

test('parseVersion reads the first line of blender --version', () => {
  assert.equal(parseVersion('Blender 5.3.0\n\tbuild date: 2026-11-10\n'), '5.3.0')
  assert.equal(parseVersion('Blender 4.2.1 LTS\n'), '4.2.1')
  assert.equal(parseVersion('Color management: ...\nBlender 3.6.5\n'), '3.6.5')
  assert.equal(parseVersion('Blender 4.2\n'), '4.2')
  assert.equal(parseVersion('Usage: something else'), null)
  assert.equal(parseVersion(''), null)
})

test('versionSupported: 3.6 or newer', () => {
  assert.equal(versionSupported('3.6.0'), true)
  assert.equal(versionSupported('4.2'), true)
  assert.equal(versionSupported('10.0.1'), true)
  assert.equal(versionSupported('3.5.1'), false)
  assert.equal(versionSupported('2.93.18'), false)
})

const fakeDetect = (t, { configured = null, executables = [], version = 'Blender 5.3.0\n', ok = true } = {}) => {
  const runs = []
  const blender = createBlender({
    getSettings: async () => ({ blenderPath: configured }),
    candidates: () => ['/Applications/Blender.app/Contents/MacOS/Blender', '/usr/bin/blender'],
    isExecutable: (file) => executables.includes(file),
    run: (file, args, options) => {
      runs.push({ file, args, options })
      return { done: Promise.resolve({ ok, code: ok ? 0 : 1, stdout: version, stderr: ok ? '' : 'boom' }), kill: () => {} }
    }
  })
  return { blender, runs }
}

test('detect finds the first executable candidate and asks it for its version, once', async (t) => {
  const { blender, runs } = fakeDetect(t, { executables: ['/usr/bin/blender'] })
  const status = await blender.detect()
  assert.deepEqual(status, { available: true, path: '/usr/bin/blender', version: '5.3.0', source: 'auto', reason: null })
  await blender.detect()
  assert.equal(runs.length, 1, 'the version is cached for the same binary')
  assert.deepEqual(runs[0].args, ['--version'])
  assert.equal(runs[0].options.timeout, LIMITS.versionTimeoutMs)
})

test('detect prefers the owner\'s configured path, and says so when it is gone', async (t) => {
  const configured = '/opt/custom/blender'
  const found = await fakeDetect(t, { configured, executables: [configured, '/usr/bin/blender'] }).blender.detect()
  assert.equal(found.path, configured)
  assert.equal(found.source, 'settings')

  const gone = await fakeDetect(t, { configured, executables: ['/usr/bin/blender'] }).blender.detect()
  assert.equal(gone.available, false)
  assert.match(gone.reason, /configured Blender path/)
})

test('detect reports a missing, broken or too old Blender with a reason, and installs nothing', async (t) => {
  const none = await fakeDetect(t).blender.detect()
  assert.equal(none.available, false)
  assert.match(none.reason, /not found/i)

  const broken = await fakeDetect(t, { executables: ['/usr/bin/blender'], ok: false }).blender.detect()
  assert.equal(broken.available, false)
  assert.match(broken.reason, /version/)

  const old = await fakeDetect(t, { executables: ['/usr/bin/blender'], version: 'Blender 2.93.1\n' }).blender.detect()
  assert.equal(old.available, false)
  assert.equal(old.version, '2.93.1')
  assert.match(old.reason, /3\.6/)
})

// ---- arguments and environment ----

test('buildArgs: background, factory settings, no audio, auto-run off, the bundled script, then the job file after --', () => {
  assert.deepEqual(buildArgs({ script: SCRIPT, jobFile: JOB }), [
    '-b', '--factory-startup', '-noaudio', '--disable-autoexec', '--python-exit-code', '1', '--python', SCRIPT, '--', JOB
  ])
})

test('buildArgs refuses anything but absolute paths it can pass as single arguments', () => {
  for (const [script, jobFile] of [
    ['studio.py', JOB], [SCRIPT, 'job.json'], [SCRIPT, '/x/job.txt'], [SCRIPT, '/x/job.json\n--python-expr'],
    [`${SCRIPT}\u0000`, JOB], [SCRIPT, ['--python-expr', 'x']], [null, JOB]
  ]) {
    assert.throws(() => buildArgs({ script, jobFile }), /absolute/, `${script} ${jobFile}`)
  }
})

test('blenderEnv passes a short allowlist (no keys, no PYTHONPATH) and points temp files at the job directory', () => {
  const env = blenderEnv('/work/r1', {
    PATH: '/usr/bin', HOME: '/home/me', LANG: 'en_US.UTF-8', DISPLAY: ':0',
    OPENAI_API_KEY: 'sk-secret', VOID_OWNER_KEY: 'k', PYTHONPATH: '/evil', PYTHONSTARTUP: '/evil.py', BLENDER_USER_SCRIPTS: '/evil'
  })
  assert.deepEqual(env, { PATH: '/usr/bin', HOME: '/home/me', LANG: 'en_US.UTF-8', DISPLAY: ':0', TMPDIR: '/work/r1', TEMP: '/work/r1', TMP: '/work/r1' })
})

// ---- the runner, with real child processes ----

const node = process.execPath
const run = createRunner()

test('the runner refuses a relative program, non-string arguments and a shell', async () => {
  assert.throws(() => run('blender', ['--version']), /absolute/)
  assert.throws(() => run(node, ['-e', 1]), /argument array/)
  assert.throws(() => run(node, '-e 1'), /argument array/)
  // eslint-disable-next-line no-restricted-syntax -- proves the runner refuses a shell
  assert.throws(() => run(node, [], { shell: true }), /shell/)
})

test('arguments reach the program verbatim: nothing is read as shell syntax', async () => {
  const hostile = ['$(id)', '; rm -rf ~', '`id`', '| cat /etc/passwd', '--python-expr', '"quoted" \'single\'']
  const { done } = run(node, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...hostile], { timeout: 10000, env: { PATH: process.env.PATH } })
  const result = await done
  assert.equal(result.ok, true)
  assert.deepEqual(JSON.parse(result.stdout), hostile)
})

test('the program sees only the environment it is given', async () => {
  const { done } = run(node, ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env).filter(k => !k.startsWith("__CF"))))'], { timeout: 10000, env: { ONLY: '1' } })
  assert.deepEqual(JSON.parse((await done).stdout).filter(k => k !== 'ONLY' && !['SystemRoot', 'COMSPEC', 'PATHEXT'].includes(k)), [])
})

test('onOutput gets stdout line by line while the program runs', async () => {
  const lines = []
  const { done } = run(node, ['-e', 'process.stdout.write("Fra:1\\nSaved: \'a\'\\nFra:2"); setTimeout(() => process.stdout.write("\\nSaved: \'b\'\\n"), 20)'], { timeout: 10000, onOutput: line => lines.push(line) })
  await done
  assert.deepEqual(lines, ['Fra:1', "Saved: 'a'", 'Fra:2', "Saved: 'b'"])
})

test('a run past its timeout is killed and reported as timed out', async () => {
  const started = Date.now()
  const { done } = run(node, ['-e', 'setInterval(() => {}, 1000)'], { timeout: 300 })
  const result = await done
  assert.equal(result.ok, false)
  assert.equal(result.timedOut, true)
  assert.ok(Date.now() - started < 5000)
})

test('output past the cap stops the program', async () => {
  const { done } = run(node, ['-e', 'const s = "x".repeat(65536); setInterval(() => process.stdout.write(s), 1)'], { timeout: 10000, maxBuffer: 256 * 1024 })
  const result = await done
  assert.equal(result.ok, false)
  assert.equal(result.overflow, true)
})

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

test('kill stops the program and every process it started', { skip: process.platform === 'win32' ? 'process groups are POSIX' : false }, async () => {
  // The "Blender" starts a grandchild that would outlive a plain kill of its parent
  const parentCode = 'const c = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); console.log("child " + c.pid); setInterval(() => {}, 1000)'
  let grandchild = null
  const handle = run(node, ['-e', parentCode], {
    timeout: 20000,
    onOutput: (line) => {
      const match = /^child (\d+)$/.exec(line)
      if (match) {
        grandchild = Number(match[1])
        handle.kill()
      }
    }
  })
  const result = await handle.done
  assert.equal(result.ok, false)
  assert.equal(result.killed, true)
  assert.ok(grandchild, 'the grandchild started')
  const deadline = Date.now() + 3000
  while (alive(grandchild) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(alive(grandchild), false, 'the grandchild is gone too')
})
