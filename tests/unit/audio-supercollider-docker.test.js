// End to end: real SuperCollider renders in the Docker sandbox. Opt-in: runs only with
// VOID_TEST_SUPERCOLLIDER_DOCKER=1, when Docker is up and the void-supercollider:local image is built from
// the current docker/supercollider files (Settings › AI › Software, or `docker build` with the label from
// server/lib/audio-render/supercollider/docker.js buildArgs()); otherwise every test is skipped with the
// reason. Routine unit runs start no containers. One container runs at a time, with 256 MB of memory.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const { createSuperColliderEngine } = require('../../server/lib/audio-render/supercollider')
const { IMAGE, LIMITS, CONTEXT_DIR } = require('../../server/lib/audio-render/supercollider/docker')
const { createSettingsStore } = require('../../server/lib/audio-render/supercollider/settings')
const { checkRenderedAudio } = require('../../server/lib/audio-render/checks')

const PING = `// Four pings a second apart
SynthDef(\\ping, { |out = 0, freq = 440, amp = 0.3|
\tvar env = EnvGen.kr(Env.perc(0.01, 0.6), doneAction: 2);
\tOut.ar(out, (SinOsc.ar(freq) * env * amp) ! ~channels);
}).add;
Score([
\t[0.0, [\\s_new, \\ping, 1000, 0, 0, \\freq, 440]],
\t[0.5, [\\s_new, \\ping, 1001, 0, 0, \\freq, 660]],
\t[1.0, [\\s_new, \\ping, 1002, 0, 0, \\freq, 880]],
\t[1.5, [\\s_new, \\ping, 1003, 0, 0, \\freq, 990]],
\t[9.0, [\\s_new, \\ping, 1004, 0, 0, \\freq, 990]]
])
`

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-sc-docker-'))
test.after(() => fs.rmSync(dir, { recursive: true, force: true }))

const engine = createSuperColliderEngine({
  settings: createSettingsStore({ file: path.join(dir, 'supercollider.json') }),
  limits: { ...LIMITS, memory: '256m' },
  timeoutMs: 60000
})

const OPT_IN = 'VOID_TEST_SUPERCOLLIDER_DOCKER'

// The reason to skip, or null when the sandbox can render
const skipReason = new Promise((resolve) => {
  if (process.env[OPT_IN] !== '1') return resolve(`set ${OPT_IN}=1 to run: these tests start SuperCollider render containers, which share the Docker VM's memory with whatever else runs there`)
  execFile('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 10000 }, (err) => {
    if (err) return resolve(err.code === 'ENOENT' ? 'Docker is not installed' : 'Docker is not running')
    engine.status().then((s) => resolve(s.available ? null : `the SuperCollider image is not ready: ${s.reason}`), (e) => resolve(e.message))
  })
})

const sandboxTest = (name, fn) => test(name, { timeout: 120000 }, async (t) => {
  const reason = await skipReason
  if (reason) return t.skip(reason)
  await fn(t)
})

sandboxTest('a Score renders to the requested length, rate and channels', async () => {
  const result = await engine.render({ code: PING, durationSec: 2, sampleRate: 44100, channels: 2 })
  assert.equal(result.mode, 'docker')
  assert.equal(result.channelData.length, 2)
  assert.equal(result.channelData[0].length, 88200)
  assert.deepEqual(result.warnings.map(w => w.code), ['events-after-end'])
  const check = checkRenderedAudio(result.channelData, result.sampleRate, { pageErrors: result.pageErrors })
  assert.equal(check.stats.channels, 2)
  assert.ok(check.stats.peakDbfs > -15 && check.stats.peakDbfs < 0, `peak ${check.stats.peakDbfs} dBFS`)
  assert.ok(check.stats.leadingSilenceSec < 0.05)
  assert.deepEqual(check.issues, [])
})

sandboxTest('the same code renders the same samples', async () => {
  const noise = 'SynthDef(\\n, { Out.ar(0, WhiteNoise.ar(0.1) * Line.kr(1, 0, 0.5, doneAction: 2)) }).add;\n[[0.0, [\\s_new, \\n, 1000, 0, 0, \\gain, 1.0.rand]]]'
  const [a, b] = [await engine.render({ code: noise, durationSec: 0.5, sampleRate: 22050, channels: 1 }), await engine.render({ code: noise, durationSec: 0.5, sampleRate: 22050, channels: 1 })]
  assert.deepEqual(a.channelData[0], b.channelData[0])
})

sandboxTest('a Pattern renders with the default instrument', async () => {
  const result = await engine.render({ code: '(\nPbind(\\degree, Pseq([0, 2, 4], inf), \\dur, 0.25)\n)', durationSec: 1, sampleRate: 22050, channels: 1 })
  const check = checkRenderedAudio(result.channelData, result.sampleRate)
  assert.ok(check.stats.peakDbfs !== null)
})

sandboxTest('syntax and runtime errors come back with the line when sclang has one', async () => {
  await assert.rejects(engine.render({ code: 'var a = 1;\nvar b = SinOsc.ar(440 + );\nScore([])', durationSec: 1, sampleRate: 22050, channels: 1 }),
    { status: 422, line: 2, column: 25, message: /^Syntax error: .+ \(line 2, column 25\)$/ })
  await assert.rejects(engine.render({ code: 'var x = nil;\nx.foo(3);\nScore([])', durationSec: 1, sampleRate: 22050, channels: 1 }),
    { status: 422, line: null, message: "Message 'foo' not understood." })
  await assert.rejects(engine.render({ code: '42', durationSec: 1, sampleRate: 22050, channels: 1 }),
    { status: 422, message: /must end with a Score.+\(it ended with Integer\)/ })
})

sandboxTest('the sandbox has no network and cannot write to its input', async () => {
  // Built at run time so the static checks do not refuse them: the sandbox is what holds
  const probe = `var r = ("uni" ++ "xCmdGetStdOut").asSymbol;
var net = "getent hosts example.com || echo no-network".perform(r);
var write = "touch /work/in/x 2>&1 || echo read-only".perform(r);
var root = "touch /etc/x 2>&1 || echo read-only".perform(r);
("VOID-EVENT|warning|probe|" ++ [net, write, root].join(" / ").replace("\n", " ")).postln;
Score([])`
  const result = await engine.render({ code: probe, durationSec: 0.1, sampleRate: 22050, channels: 1 })
  const { message } = result.warnings.find(w => w.code === 'probe')
  assert.match(message, /no-network/)
  assert.equal((message.match(/read-only/g) || []).length, 2, message)
})

// Shell commands built at run time (the static checks refuse the plain names), run through sclang's sh
const shell = (command) => `("uni" ++ "xCmdGetStdOut").asSymbol.applyTo(${JSON.stringify(command)});\n`
const SHORT = { durationSec: 1, sampleRate: 22050, channels: 1 }

sandboxTest('the code cannot write into the audio output', async () => {
  const clean = await engine.render({ code: PING, ...SHORT })
  // Descriptor 3 is closed for sclang
  const direct = await engine.render({ code: shell('printf junkjunkjunkjunk >&3 2>/dev/null; true') + PING, ...SHORT })
  assert.deepEqual(direct.channelData[0], clean.channelData[0])
  // Nothing the code starts outlives it: this writer waits until scsynth runs, which is only after
  // render.sh's kill and marker, so it never writes while sclang runs (that would be refused, the case
  // below) and changes the samples only if it survived the kill. A fixed delay instead raced sclang
  // under load.
  const later = await engine.render({ code: shell('(until grep -qs scsynth /proc/[0-9]*/comm; do sleep 0.01; done; for f in /proc/[0-9]*/fd/*; do printf junkjunkjunkjunk > "$f"; done) >/dev/null 2>&1 &') + PING, ...SHORT })
  assert.deepEqual(later.channelData[0], clean.channelData[0])
  // Through render.sh's descriptors in /proc while the code runs: the bytes come before render.sh's
  // marker, and the render is refused
  await assert.rejects(engine.render({ code: shell('for f in /proc/1/fd/*; do printf junkjunkjunkjunk > "$f"; done 2>/dev/null; true') + PING, ...SHORT }),
    { status: 422, message: /Something other than scsynth wrote to the audio output/ })
})

// render.sh's end_others(), run on its own in the image as PID 1 (as render.sh is). kill -1 only queues
// SIGKILL, so it waits until /proc lists no other process before render.sh writes the marker.
const endOthers = () => {
  const found = /^end_others\(\) \{\n[\s\S]*?\n\}\n/m.exec(fs.readFileSync(path.join(CONTEXT_DIR, 'render.sh'), 'utf8'))
  assert.ok(found, 'render.sh defines end_others()')
  return found[0]
}
// Counts the processes other than PID 1 the script can see
const COUNT = 'n=0; for p in /proc/[0-9]*; do [ "${p#/proc/}" = "$$" ] || n=$((n + 1)); done'
// Runs a shell script as PID 1 in a small container ($1... are params) -> { stdout, field(name) }
const runInImage = (script, { user = [], params = [] } = {}) => new Promise((resolve, reject) => execFile('docker',
  ['run', '--rm', '--network', 'none', '--memory', '64m', '--pids-limit', '16', ...user, '--entrypoint', 'sh', IMAGE, '-c', script, 'sh', ...params],
  { timeout: 60000 }, (err, stdout, stderr) => {
    if (err) return reject(new Error(`${err.message} ${stderr}`))
    resolve({ stdout, field: (name) => (stdout.split('\n').find(l => l.startsWith(`${name} `)) || '').slice(name.length + 1).trim() })
  }))

sandboxTest('render.sh waits until every process the code started is gone', async () => {
  // A sleeper, one whose name holds ") Z" and a newline (it cannot pass for a zombie: nothing is
  // parsed), and a zombie (its parent never waits): all four count until they are gone
  const { stdout, field } = await runInImage(`${endOthers()}
sleep 30 &
ln -s /bin/sleep "/tmp/x) Z
y"
"/tmp/x) Z
y" 30 &
(sleep 0 & exec sleep 30) &
sleep 0.5
${COUNT}; echo "before $n"
end_others; echo "rc $?"
${COUNT}; echo "after $n"
`)
  assert.equal(field('before'), '4', stdout)
  assert.equal(field('rc'), '0', stdout)
  assert.equal(field('after'), '0', stdout)
})

sandboxTest('render.sh refuses the render when a process does not go away', async () => {
  // A process PID 1 cannot kill stands in for one that does not die: root starts it, then PID 1 becomes
  // the sandbox's unprivileged user (through perl, which the image has) and runs end_others
  const inner = `${endOthers()}
start=$(date +%s)
end_others; rc=$?
echo "rc $rc"
echo "seconds $(( $(date +%s) - start ))"
`
  const { stdout, field } = await runInImage(`sleep 60 &
exec perl -e '$( = 65534; $) = "65534 65534"; ($<, $>) = (65534, 65534); exec "sh", "-c", $ARGV[0] or die' "$1"`,
  { user: ['--user', '0:0'], params: [inner] })
  assert.equal(field('rc'), '1', stdout)
  assert.ok(Number(field('seconds')) >= 4, stdout)
})

sandboxTest('score times before 0 are refused', async () => {
  await assert.rejects(engine.render({ code: '[[-1.0, [\\c_set, 0, 0]]]', ...SHORT }),
    { status: 422, message: /Score entry 1 starts at -1(\.0)? s: times start at 0/ })
})
