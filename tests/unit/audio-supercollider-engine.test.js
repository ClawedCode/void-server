// The SuperCollider engine (server/lib/audio-render/supercollider): status, checks, the Docker and native
// render paths and native mode's refusal of code the owner did not write. docker, sclang and scsynth are
// played by tests/unit/fixtures/fake-supercollider.js, so neither Docker nor SuperCollider is needed.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn: nodeSpawn } = require('child_process')
const { createSuperColliderEngine, nativeRefusal, nativeEnv } = require('../../server/lib/audio-render/supercollider')
const { createSettingsStore } = require('../../server/lib/audio-render/supercollider/settings')
const { CONTRACT, CONTRACT_LABEL } = require('../../server/lib/audio-render/supercollider/docker')

const FAKE = path.join(__dirname, 'fixtures', 'fake-supercollider.js')
const PIECE = 'SynthDef(\\ping, { Out.ar(0, SinOsc.ar(440) * 0.1 ! 2) }).add;\nScore([[0.0, [\\s_new, \\ping, 1000, 0, 0]]])\n'
const OPTIONS = { durationSec: 1, sampleRate: 22050, channels: 2 }

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-sc-engine-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const imageWith = (labels) => async (file, args) => {
  if (args[0] === 'image') return { stdout: JSON.stringify([{ Config: { Labels: labels } }]) }
  return { stdout: '' }
}
const CURRENT_IMAGE = { [CONTRACT_LABEL]: CONTRACT, 'org.opencontainers.image.version': '3.13' }

// An engine whose docker/sclang/scsynth are the fake; records every spawn and exec
const makeEngine = (t, { mode = 'docker', labels = CURRENT_IMAGE, exec, ...overrides } = {}) => {
  const dir = tempDir(t)
  const settingsFile = path.join(dir, 'supercollider.json')
  if (mode !== 'docker') fs.writeFileSync(settingsFile, JSON.stringify({ mode }))
  const spawned = []
  const execs = []
  const tmpRoot = path.join(dir, 'tmp')
  fs.mkdirSync(tmpRoot)
  const engine = createSuperColliderEngine({
    settings: createSettingsStore({ file: settingsFile }),
    exec: async (file, args) => { execs.push([file, ...args]); return (exec || imageWith(labels))(file, args) },
    spawn: (command, args, opts) => { spawned.push({ command, args }); return nodeSpawn(process.execPath, [FAKE, command, ...args], opts) },
    which: (command) => `/usr/local/bin/${command}`,
    isDocker: () => false,
    platform: 'linux',
    tmpRoot,
    timeoutMs: 5000,
    ...overrides
  })
  return { engine, spawned, execs, tmpRoot, settingsFile }
}

test('the engine describes itself', (t) => {
  const { engine } = makeEngine(t)
  assert.deepEqual([engine.id, engine.name, engine.license], ['supercollider', 'SuperCollider', 'GPL-3.0'])
})

test('status in Docker mode explains what is missing', async (t) => {
  const fail = (err) => async () => { throw err }
  const cases = [
    [fail(Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' })), false, 'not-installed', 'missing', /Needs Docker/],
    [fail(Object.assign(new Error('Cannot connect to the Docker daemon'), { code: 1 })), false, 'not-installed', 'down', /Docker is not running/],
    [fail(Object.assign(new Error('Error: No such image: void-supercollider:local'), { code: 1 })), false, 'not-installed', 'up', /Build the SuperCollider image in Settings › AI › Software/],
    [imageWith({ [CONTRACT_LABEL]: 'older' }), true, 'outdated', 'up', /built from older files/]
  ]
  for (const [exec, installed, state, docker, reason] of cases) {
    const status = await makeEngine(t, { exec }).engine.status()
    assert.deepEqual({ i: status.installed, a: status.available, s: status.state, d: status.details.docker }, { i: installed, a: false, s: state, d: docker })
    assert.match(status.reason, reason)
  }
  const ok = await makeEngine(t).engine.status()
  assert.deepEqual(ok, {
    installed: true,
    available: true,
    state: 'installed',
    version: '3.13',
    reason: null,
    details: { mode: 'docker', sandboxed: true, nativeSince: null, docker: 'up', image: { name: 'void-supercollider:local', present: true, current: true, version: '3.13' } }
  })
  const inDocker = await makeEngine(t, { isDocker: () => true }).engine.status()
  assert.match(inDocker.reason, /Void Server itself runs in Docker/)
  assert.equal(inDocker.details.docker, 'host')
})

test('status in native mode finds the programs without exposing their paths', async (t) => {
  const found = await makeEngine(t, { mode: 'native' }).engine.status()
  assert.deepEqual({ a: found.available, s: found.details.sandboxed, m: found.details.mode, n: found.details.native }, { a: true, s: false, m: 'native', n: { sclang: true, scsynth: true } })
  assert.doesNotMatch(JSON.stringify(found), /\/usr\/local/)
  const missing = await makeEngine(t, { mode: 'native', which: (c) => (c === 'sclang' ? '/x/sclang' : null) }).engine.status()
  assert.deepEqual({ a: missing.available, r: missing.reason }, { a: false, r: 'scsynth not found: install SuperCollider or set the program paths in Settings › AI › Software' })
  const mac = await makeEngine(t, { mode: 'native', which: () => null, platform: 'darwin', exists: (p) => p.startsWith('/Applications/SuperCollider.app/') }).engine.status()
  assert.equal(mac.available, true)
  const windows = await makeEngine(t, { mode: 'native', platform: 'win32' }).engine.status()
  assert.match(windows.reason, /not supported on Windows/)
})

test('check runs the static checks and validates the options', async (t) => {
  const { engine } = makeEngine(t)
  assert.deepEqual(await engine.check(PIECE, { durationSec: 12 }), { ok: true, errors: [], warnings: [], options: { durationSec: 12, sampleRate: 44100, channels: 2 } })
  assert.deepEqual((await engine.check('"ls".unixCmd')).errors.map(e => e.code), ['shell'])
  await assert.rejects(engine.check(PIECE, { durationSec: 1000 }), { status: 400 })
  await assert.rejects(engine.check(PIECE, { bogus: 1 }), { status: 400 })
})

test('a Docker render streams exact-length float channels with progress', async (t) => {
  const { engine, spawned, tmpRoot } = makeEngine(t)
  const progress = []
  const result = await engine.render({ code: PIECE, ...OPTIONS, onProgress: (p) => progress.push(p) })
  assert.equal(result.sampleRate, 22050)
  assert.equal(result.channelData.length, 2)
  assert.equal(result.channelData[0].length, 22050, 'the block overshoot is trimmed')
  assert.ok(Math.abs(result.channelData[1][15] - 0.5 * Math.sin((64 + 15) / 10)) < 1e-6, 'the one-block preroll is dropped')
  assert.deepEqual([result.pageErrors, result.warnings, result.mode], [[], [], 'docker'])
  assert.equal(progress.at(-1), 1)
  assert.ok(progress.every((p, i) => i === 0 || p >= progress[i - 1]))
  const [run] = spawned
  assert.equal(run.command, 'docker')
  assert.equal(run.args[0], 'run')
  assert.match(run.args[run.args.indexOf('--mount') + 1], /^type=bind,source=.+\/in,target=\/work\/in,readonly$/)
  assert.deepEqual(run.args.slice(-5), ['1', '22050', '2', '1', '5'])
  assert.ok(run.args.includes('org.void-server.role=supercollider-render'))
  assert.ok(run.args.some(a => /^org\.void-server\.instance=[0-9a-f]{12}$/.test(a)))
  assert.deepEqual(fs.readdirSync(tmpRoot), [], 'the job directory is removed')
})

test('code problems come back as 422s with the line when sclang knows it', async (t) => {
  const { engine, tmpRoot } = makeEngine(t)
  await assert.rejects(engine.render({ code: `// FAKE: syntax\n${PIECE}`, ...OPTIONS }), (err) => {
    assert.equal(err.status, 422)
    assert.equal(err.line, 2)
    assert.equal(err.column, 5)
    assert.match(err.message, /^Syntax error: syntax error, unexpected '\)' \(line 2, column 5\)$/)
    return true
  })
  await assert.rejects(engine.render({ code: `// FAKE: error\n${PIECE}`, ...OPTIONS }), { status: 422, message: "Message 'foo' not understood." })
  await assert.rejects(engine.render({ code: '"ls".unixCmd', ...OPTIONS }), { status: 422, message: /Shell commands/ })
  assert.deepEqual(fs.readdirSync(tmpRoot), [])
})

test('warnings, server failures and a short render are reported with the audio', async (t) => {
  const { engine } = makeEngine(t)
  const warned = await engine.render({ code: `// FAKE: warn\nfork { 1.wait };\n${PIECE}`, ...OPTIONS })
  assert.deepEqual(warned.warnings.map(w => w.code), ['wall-clock', 'wall-clock', 'events-after-end'])
  assert.deepEqual(warned.pageErrors, [{ message: 'FAILURE IN SERVER /s_new SynthDef not found', line: null }])
  const short = await engine.render({ code: `// FAKE: short\n${PIECE}`, ...OPTIONS })
  assert.equal(short.channelData[0].length, 22050)
  assert.equal(short.channelData[0][22049], 0)
  assert.match(short.warnings.at(-1).message, /stopped 0\.50 s before the end/)
})

test('runaway renders are stopped and the container removed', async (t) => {
  const { engine, execs, tmpRoot } = makeEngine(t, { timeoutMs: 500 })
  await assert.rejects(engine.render({ code: `// FAKE: hang\n${PIECE}`, ...OPTIONS }), { status: 422, message: /took longer than 1 s/ })
  const removed = execs.find(e => e[1] === 'rm')
  assert.deepEqual(removed.slice(0, 3), ['docker', 'rm', '-f'])
  assert.match(removed[3], /^void-sc-render-[0-9a-f]{12}$/)
  await assert.rejects(engine.render({ code: `// FAKE: flood\n${PIECE}`, ...OPTIONS }), { status: 422, message: /more audio than the requested length/ })
  await assert.rejects(engine.render({ code: `// FAKE: oom\n${PIECE}`, ...OPTIONS }), { status: 422, message: /ran out of memory \(limit 512m\)/ })
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 100)
  await assert.rejects(makeEngine(t).engine.render({ code: `// FAKE: hang\n${PIECE}`, ...OPTIONS, signal: controller.signal }), /cancelled/)
  assert.deepEqual(fs.readdirSync(tmpRoot), [])
})

test('audio that does not start with render.sh\'s marker is refused', async (t) => {
  const { engine } = makeEngine(t)
  for (const mode of ['forge', 'nomarker']) {
    await assert.rejects(engine.render({ code: `// FAKE: ${mode}\n${PIECE}`, ...OPTIONS }), { status: 422, message: /Something other than scsynth wrote to the audio output/ })
  }
})

test('render validates the options itself', async (t) => {
  const { engine, spawned } = makeEngine(t)
  for (const bad of [{ durationSec: 10000 }, { durationSec: -1 }, { sampleRate: 1e9 }, { channels: 64 }, { durationSec: '5' }, { extra: true }]) {
    await assert.rejects(engine.render({ code: PIECE, ...OPTIONS, ...bad }), { status: 400 })
  }
  assert.equal(spawned.length, 0)
})

test('an unavailable engine answers 503 with the reason', async (t) => {
  const { engine, spawned } = makeEngine(t, { labels: { [CONTRACT_LABEL]: 'older' } })
  await assert.rejects(engine.render({ code: PIECE, ...OPTIONS }), { status: 503, message: /built from older files/ })
  assert.equal(spawned.length, 0)
})

test('native mode runs only code the owner wrote or changed', async (t) => {
  assert.equal(nativeRefusal('owner'), null)
  assert.match(nativeRefusal('peer'), /^This code came from a peer\. Native SuperCollider runs code with the server's own permissions/)
  assert.match(nativeRefusal('ai'), /written by an AI. .+only runs code you wrote or changed yourself/)
  assert.match(nativeRefusal(undefined), /Where this code came from is not known/)

  const { engine, spawned } = makeEngine(t, { mode: 'native' })
  for (const origin of ['peer', 'ai', undefined, null, 'OWNER']) {
    await assert.rejects(engine.render({ code: PIECE, ...OPTIONS, origin }), { status: 403 })
  }
  // No origin at all: refused like a peer's
  await assert.rejects(engine.render({ code: PIECE, ...OPTIONS }), { status: 403, message: /Where this code came from is not known/ })
  assert.equal(spawned.length, 0, 'nothing ran')

  const result = await engine.render({ code: PIECE, ...OPTIONS, origin: 'owner' })
  assert.equal(result.mode, 'native')
  assert.equal(result.channelData[0].length, 22050)
  assert.deepEqual(spawned.map(s => s.command), ['/usr/local/bin/sclang', '/usr/local/bin/scsynth'])
  assert.match(spawned[0].args[0], /docker\/supercollider\/build-score\.scd$/)
  assert.deepEqual(spawned[1].args.slice(-6), [spawned[1].args.at(-6), '_', '/dev/fd/3', '22050', 'raw', 'float'])

  // The sandbox ignores where the code came from: it contains whatever runs
  const sandboxed = makeEngine(t)
  assert.equal((await sandboxed.engine.render({ code: PIECE, ...OPTIONS, origin: 'peer' })).mode, 'docker')
})

test('native mode maps sclang errors like the sandbox does', async (t) => {
  const { engine, spawned } = makeEngine(t, { mode: 'native' })
  await assert.rejects(engine.render({ code: `// FAKE: syntax\n${PIECE}`, ...OPTIONS, origin: 'owner' }), { status: 422, line: 2 })
  assert.equal(spawned.length, 1, 'scsynth does not run after a failed score')
})

test('settings: Docker by default; native is an explicit, recorded choice; paths are checked', async (t) => {
  const dir = tempDir(t)
  const store = createSettingsStore({ file: path.join(dir, 'audio', 'supercollider.json'), now: () => '2026-12-13T00:00:00.000Z' })
  assert.deepEqual(await store.read(), { mode: 'docker', sclang: null, scsynth: null, nativeSince: null })
  const native = await store.update({ mode: 'native' })
  assert.deepEqual({ mode: native.mode, since: native.nativeSince }, { mode: 'native', since: '2026-12-13T00:00:00.000Z' })
  // A program is kept only when it is an executable named sclang/scsynth that answers -v like SuperCollider's
  const program = path.join(dir, 'sclang')
  fs.writeFileSync(program, "#!/bin/sh\necho \"sclang 3.13.0 (Built from '' [na])\"\n", { mode: 0o755 })
  assert.equal((await store.update({ sclang: program })).sclang, program)
  await assert.rejects(store.update({ sclang: '/bin/sh' }), { status: 400, message: /must name the sclang program/ })
  const bin = fs.mkdtempSync(path.join(dir, 'bin-'))
  const impostor = path.join(bin, 'scsynth')
  fs.writeFileSync(impostor, '#!/bin/sh\necho hello\n', { mode: 0o755 })
  await assert.rejects(store.update({ scsynth: impostor }), { status: 400, message: /does not answer -v/ })
  fs.chmodSync(impostor, 0o644)
  await assert.rejects(store.update({ scsynth: impostor }), { status: 400, message: /not executable/ })
  const probed = []
  const fakeProbe = createSettingsStore({ file: path.join(dir, 'other.json'), probe: async (file) => { probed.push(file); return 'scsynth 3.13.0' } })
  fs.chmodSync(impostor, 0o755)
  assert.equal((await fakeProbe.update({ scsynth: impostor })).scsynth, impostor)
  assert.deepEqual(probed, [impostor])
  assert.equal((await store.update({ sclang: null })).sclang, null)
  assert.equal((await store.update({ mode: 'docker' })).nativeSince, null)
  await assert.rejects(store.update({ mode: 'root' }), { status: 400 })
  await assert.rejects(store.update({ sclang: 'sclang' }), { status: 400, message: /absolute path/ })
  await assert.rejects(store.update({ scsynth: path.join(dir, 'missing', 'scsynth') }), { status: 400, message: /no file/ })
  await assert.rejects(store.update({ extra: 1 }), { status: 400, message: /Unknown field/ })
  await assert.rejects(store.update([]), { status: 400 })
  assert.equal(JSON.parse(fs.readFileSync(store.file, 'utf8')).mode, 'docker')
})

test('native steps run in their own process group, and errors do not name host paths', async (t) => {
  const groups = []
  const { engine } = makeEngine(t, {
    mode: 'native',
    spawn: (command, args, opts) => { groups.push(opts.detached); return nodeSpawn(process.execPath, [FAKE, command, ...args], opts) }
  })
  await engine.render({ code: PIECE, ...OPTIONS, origin: 'owner' })
  assert.deepEqual(groups, [true, true])
  await assert.rejects(engine.render({ code: `// FAKE: crash\n${PIECE}`, ...OPTIONS, origin: 'owner' }), (err) => {
    assert.match(err.message, /^sclang exited with code 3: cannot open <job>\/score\.osc under ~$/)
    return true
  })
})

test('native programs get a minimal environment, never the server\'s secrets', () => {
  const env = nativeEnv({ PATH: '/opt/sc/bin:/usr/bin', HOME: '/home/me', LANG: 'en_US.UTF-8', ADMIN_TOKEN: 'secret', OPENAI_API_KEY: 'sk-x', HTTPS_PROXY: 'http://u:p@proxy' })
  assert.deepEqual(env, { PATH: '/opt/sc/bin:/usr/bin', HOME: '/home/me', LANG: 'en_US.UTF-8', QT_QPA_PLATFORM: 'offscreen' })
})

test('cleanup removes only this server\'s leftover render containers', async (t) => {
  const calls = []
  const exec = async (file, args) => {
    calls.push(args)
    return { stdout: args[0] === 'ps' ? 'abc123def456\n0123456789ab\n' : '' }
  }
  const { engine } = makeEngine(t, { exec, instance: 'org.void-server.instance=aaaaaaaaaaaa' })
  assert.equal(await engine.cleanup(), 2)
  assert.deepEqual(calls[0], ['ps', '-aq', '--filter', 'label=org.void-server.role=supercollider-render', '--filter', 'label=org.void-server.instance=aaaaaaaaaaaa'])
  assert.deepEqual(calls[1], ['rm', '-f', 'abc123def456', '0123456789ab'])
  const none = makeEngine(t, { exec: async () => { throw Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }) } })
  assert.equal(await none.engine.cleanup(), 0)
})

test('install builds the image (a rebuild without the cache once it exists); uninstall removes it', async (t) => {
  const runs = []
  const run = async (command, args, { emit }) => { runs.push([command, ...args]); emit('step 1/4'); return { code: 0 } }
  const missing = async (file, args) => {
    if (args[0] === 'image' && args[1] === 'inspect') throw Object.assign(new Error('Error: No such image'), { code: 1 })
    return { stdout: '' }
  }
  const lines = []
  const fresh = makeEngine(t, { exec: missing, run })
  await fresh.engine.install({ emit: (line) => lines.push(line) })
  assert.equal(runs[0][0], 'docker')
  assert.ok(!runs[0].includes('--no-cache'))
  assert.match(lines[0], /^\$ docker build --pull .+ docker\/supercollider$/)
  const built = makeEngine(t, { run })
  const status = await built.engine.install({})
  assert.ok(runs[1].includes('--no-cache'))
  assert.equal(status.state, 'installed')
  await assert.rejects(makeEngine(t, { exec: missing, run: async () => ({ code: 1 }) }).engine.install({}), /docker build exited with code 1/)
  await assert.rejects(makeEngine(t, { isDocker: () => true, run }).engine.install({}), { status: 409 })

  await built.engine.uninstall()
  assert.deepEqual(built.execs.at(-2), ['docker', 'image', 'rm', 'void-supercollider:local'])
  await makeEngine(t, { exec: async (file, args) => { if (args[1] === 'rm') throw Object.assign(new Error('Error: No such image'), { code: 1 }); return imageWith(CURRENT_IMAGE)(file, args) } }).engine.uninstall()
})

test('refusal: only native mode refuses, and only code the owner did not write or save', async (t) => {
  assert.equal(await makeEngine(t).engine.refusal('peer'), null)
  const native = makeEngine(t, { mode: 'native' }).engine
  assert.equal(await native.refusal('owner'), null)
  for (const origin of ['peer', 'ai', 'unknown', undefined]) assert.match(await native.refusal(origin), /Native SuperCollider runs code with the server's own permissions/)
})
