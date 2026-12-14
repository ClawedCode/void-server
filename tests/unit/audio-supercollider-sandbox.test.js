// The SuperCollider sandbox: docker run arguments, image detection, the process runner and the parsing
// of what sclang and scsynth print. No Docker or SuperCollider needed.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const docker = require('../../server/lib/audio-render/supercollider/docker')
const { runStep } = require('../../server/lib/audio-render/supercollider/process')
const { parseEvents, parseSyntaxError, parseServerErrors, deinterleave } = require('../../server/lib/audio-render/supercollider/output')

const RUN = { name: 'void-sc-render-abc', instance: 'org.void-server.instance=0123456789ab', inputDir: '/tmp/job/in', durationSec: 2.5, sampleRate: 48000, channels: 2, seed: 1, timeLimitSec: 600 }

const flagValues = (args, flag) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []))

test('docker run: no network, read-only, no capabilities, capped, one read-only mount', () => {
  const args = docker.dockerRunArgs(RUN)
  assert.deepEqual(args.slice(0, 4), ['run', '--rm', '--name', 'void-sc-render-abc'])
  assert.deepEqual(flagValues(args, '--label'), ['org.void-server.role=supercollider-render', 'org.void-server.instance=0123456789ab'])
  assert.deepEqual(flagValues(args, '--network'), ['none'])
  assert.ok(args.includes('--read-only'))
  assert.deepEqual(flagValues(args, '--cap-drop'), ['ALL'])
  assert.deepEqual(flagValues(args, '--security-opt'), ['no-new-privileges'])
  assert.deepEqual(flagValues(args, '--user'), ['65534:65534'])
  assert.deepEqual(flagValues(args, '--memory'), ['512m'])
  assert.deepEqual(flagValues(args, '--memory-swap'), ['512m'], 'no swap beyond the memory limit')
  assert.deepEqual(flagValues(args, '--cpus'), ['1'])
  assert.deepEqual(flagValues(args, '--pids-limit'), ['64'])
  assert.deepEqual(flagValues(args, '--tmpfs'), ['/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777'])
  assert.deepEqual(flagValues(args, '--mount'), ['type=bind,source=/tmp/job/in,target=/work/in,readonly'])
  assert.deepEqual(flagValues(args, '--log-driver'), ['none'])
  for (const flag of ['-v', '--volume', '--privileged', '--cap-add', '-p', '--publish', '--device', '-e', '--env']) {
    assert.ok(!args.includes(flag), `${flag} is never passed`)
  }
  assert.deepEqual(args.slice(-6), ['void-supercollider:local', '2.5', '48000', '2', '1', '600'])
})

test('the image contract is a hash of the build context', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-sc-context-'))
  try {
    fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM scratch\n')
    fs.writeFileSync(path.join(dir, 'render.sh'), 'echo 1\n')
    const before = docker.contextHash(dir)
    assert.match(before, /^[0-9a-f]{16}$/)
    assert.equal(docker.contextHash(dir), before)
    fs.writeFileSync(path.join(dir, 'render.sh'), 'echo 2\n')
    assert.notEqual(docker.contextHash(dir), before)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(docker.CONTRACT, docker.contextHash())
  assert.match(docker.VERSION, /^\d+\.\d+\.\d+$/)
  assert.ok(docker.buildArgs().includes(`org.opencontainers.image.version=${docker.VERSION}`))
  assert.match(fs.readFileSync(path.join(docker.CONTEXT_DIR, 'Dockerfile'), 'utf8'), /^FROM debian:trixie-slim@sha256:[0-9a-f]{64}$/m)
  assert.ok(fs.existsSync(path.join(docker.CONTEXT_DIR, 'Dockerfile')))
  assert.ok(fs.existsSync(path.join(docker.CONTEXT_DIR, 'build-score.scd')))
})

test('inspectImage: missing Docker, daemon down, no image, outdated and current', async () => {
  const failing = (err) => async () => { throw err }
  assert.equal((await docker.inspectImage(failing(Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' })))).docker, 'missing')
  assert.equal((await docker.inspectImage(failing(Object.assign(new Error('Cannot connect to the Docker daemon'), { code: 1 })))).docker, 'down')
  const none = await docker.inspectImage(failing(Object.assign(new Error('Command failed'), { code: 1, stderr: 'Error: No such image: void-supercollider:local' })))
  assert.deepEqual({ d: none.docker, p: none.present }, { d: 'up', p: false })
  const labelled = (labels) => async () => ({ stdout: JSON.stringify([{ Config: { Labels: labels } }]) })
  const old = await docker.inspectImage(labelled({ [docker.CONTRACT_LABEL]: 'older' }))
  assert.deepEqual({ p: old.present, c: old.current }, { p: true, c: false })
  const current = await docker.inspectImage(labelled({ [docker.CONTRACT_LABEL]: docker.CONTRACT, 'org.opencontainers.image.version': '3.13' }))
  assert.deepEqual({ p: current.present, c: current.current, v: current.version }, { p: true, c: true, v: '3.13' })
  assert.equal(docker.parseInspect('not json').present, false)
})

// sclang's real output for `var a = 1;\nvar b = SinOsc.ar(440 + );` and for `Score([)` on line 4
const SCLANG_SYNTAX = `compile done
ERROR: syntax error, unexpected ')'
  in interpreted text
  line 2 char 25:

  var b = SinOsc.ar(440 + );
                          ^
-----------------------------------
ERROR: Command line parse failed
VOID-EVENT|syntax
cleaning up OSC`
const SCLANG_BRACKET = `ERROR: Parse error
  in interpreted text
  line 4 char 8:
  Score([)
         ^
-----------------------------------
opening bracket was a '[', but found a ')'
  in interpreted text line 4 char 8
ERROR: syntax error, unexpected BADTOKEN, expecting ']'
  in interpreted text
  line 4 char 8:
ERROR: Command line parse failed
VOID-EVENT|syntax`

test('sclang parse errors map to the line and column in the code', () => {
  assert.deepEqual(parseSyntaxError(SCLANG_SYNTAX), { message: "syntax error, unexpected ')'", line: 2, column: 25 })
  assert.deepEqual(parseSyntaxError(SCLANG_BRACKET), { message: "opening bracket was a '[', but found a ')'", line: 4, column: 8 })
  assert.deepEqual(parseSyntaxError('nothing useful'), { message: 'The code does not parse', line: null, column: null })
})

test('VOID-EVENT lines: syntax, the last error, warnings and the score', () => {
  const events = parseEvents([
    'hello from the code',
    'VOID-EVENT|warning|events-after-end|2 score entries start after the end',
    'VOID-EVENT|error|first',
    'VOID-EVENT|error|Message \'foo\' not understood.',
    'VOID-EVENT|bogus',
    'VOID-EVENT|score|12',
    'VOID-EVENT|audio|not-a-marker',
    'VOID-EVENT|audio|0123456789abcdef0123456789abcdef'
  ].join('\n'))
  assert.deepEqual(events, {
    syntax: false,
    error: "Message 'foo' not understood.",
    warnings: [{ code: 'events-after-end', message: '2 score entries start after the end' }],
    scored: true,
    marker: '0123456789abcdef0123456789abcdef'
  })
  assert.equal(parseEvents(SCLANG_SYNTAX).syntax, true)
})

test('scsynth failures are kept, deduplicated and capped', () => {
  const log = ['nextOSCPacket 0', 'FAILURE IN SERVER /s_new SynthDef not found', 'FAILURE IN SERVER /s_new SynthDef not found',
    ...Array.from({ length: 20 }, (_, i) => `*** ERROR: SynthDef x${i} not found`)].join('\n')
  const errors = parseServerErrors(log)
  assert.equal(errors.length, 10)
  assert.deepEqual(errors[0], { message: 'FAILURE IN SERVER /s_new SynthDef not found', line: null })
  assert.deepEqual(parseServerErrors('nextOSCPacket 1\nstart time 0'), [])
})

test('deinterleave trims the block overshoot and pads a short stream', () => {
  const frames = 4
  const buf = Buffer.alloc(6 * 2 * 4)
  for (let i = 0; i < 6; i++) { buf.writeFloatLE(i, i * 8); buf.writeFloatLE(-i, i * 8 + 4) }
  const { channelData, framesReceived } = deinterleave(buf, 2, frames)
  assert.equal(framesReceived, 4)
  assert.deepEqual([...channelData[0]], [0, 1, 2, 3])
  assert.deepEqual([...channelData[1]], [-0, -1, -2, -3])
  const short = deinterleave(buf.subarray(0, 16), 2, frames)
  assert.equal(short.framesReceived, 2)
  assert.deepEqual([...short.channelData[0]], [0, 1, 0, 0])
})

// runStep against real child processes (node), so pipes, extra descriptors and kills are the real thing
const node = (script) => ({ command: process.execPath, args: ['-e', script] })

test('runStep collects audio from stdout and the log from stderr', async () => {
  const progress = []
  const result = await runStep({
    ...node("process.stderr.write('log line\\n'); process.stdout.write(Buffer.alloc(4096, 1))"),
    audioFd: 1, maxAudioBytes: 8192, timeoutMs: 10000, onAudioBytes: (n) => progress.push(n)
  })
  assert.equal(result.code, 0)
  assert.equal(result.audio.length, 4096)
  assert.equal(result.log, 'log line\n')
  assert.equal(progress.at(-1), 4096)
  assert.deepEqual([result.timedOut, result.aborted, result.overflow], [false, false, false])
})

test('runStep reads audio from descriptor 3 and logs both standard streams', async () => {
  const result = await runStep({
    ...node("require('fs').writeSync(3, Buffer.alloc(100, 2)); console.log('out'); console.error('err')"),
    audioFd: 3, maxAudioBytes: 1000, timeoutMs: 10000
  })
  assert.equal(result.code, 0)
  assert.equal(result.audio.length, 100)
  assert.match(result.log, /out/)
  assert.match(result.log, /err/)
})

test('runStep stops a process on overflow, timeout and abort, and calls kill', async () => {
  let kills = 0
  const kill = async () => { kills++ }
  const flood = await runStep({
    ...node('const b = Buffer.alloc(65536); const w = () => { while (process.stdout.write(b)); process.stdout.once("drain", w) }; w()'),
    audioFd: 1, maxAudioBytes: 100000, timeoutMs: 10000, kill
  })
  assert.equal(flood.overflow, true)
  assert.ok(flood.audio.length <= 100000)

  const slow = await runStep({ ...node('setInterval(() => {}, 1000)'), timeoutMs: 200, kill })
  assert.equal(slow.timedOut, true)

  const controller = new AbortController()
  setTimeout(() => controller.abort(), 100)
  const aborted = await runStep({ ...node('setInterval(() => {}, 1000)'), timeoutMs: 10000, signal: controller.signal, kill })
  assert.equal(aborted.aborted, true)
  assert.equal(kills, 3)
})

test('runStep reports a program that cannot start without rejecting', async () => {
  const result = await runStep({ command: path.join(os.tmpdir(), 'no-such-program-void-sc'), args: [], timeoutMs: 1000 })
  assert.equal(result.code, -1)
  assert.equal(result.error.code, 'ENOENT')
})

test('runStep with group kills what the process left running', { skip: process.platform === 'win32' && 'process groups are POSIX' }, async () => {
  const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'void-sc-group-')), 'pid')
  // The step starts a detached-from-stdio grandchild that would run for a minute, then exits
  const script = `const { spawn } = require('child_process'); const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }); require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); process.exit(0)`
  const result = await runStep({ ...node(script), timeoutMs: 10000, group: true })
  assert.equal(result.code, 0)
  const pid = Number(fs.readFileSync(pidFile, 'utf8'))
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'the grandchild is gone')
  fs.rmSync(path.dirname(pidFile), { recursive: true, force: true })
})
