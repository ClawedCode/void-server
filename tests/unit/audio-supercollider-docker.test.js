// End to end: real SuperCollider renders in the Docker sandbox. Runs only when Docker is up and the
// void-supercollider:local image is built from the current docker/supercollider files (Settings › AI ›
// Software, or `docker build` with the label from server/lib/audio-render/supercollider/docker.js
// buildArgs()); otherwise every test is skipped with the reason.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const { createSuperColliderEngine } = require('../../server/lib/audio-render/supercollider')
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
  timeoutMs: 60000
})

// The reason to skip, or null when the sandbox can render
const skipReason = new Promise((resolve) => {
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
  // Descriptor 3 is closed for sclang, and nothing it starts outlives it
  const direct = await engine.render({ code: shell('printf junkjunkjunkjunk >&3 2>/dev/null; true') + PING, ...SHORT })
  assert.deepEqual(direct.channelData[0], clean.channelData[0])
  const later = await engine.render({ code: shell('(sleep 1; for f in /proc/[0-9]*/fd/*; do printf junkjunkjunkjunk > "$f"; done) >/dev/null 2>&1 &') + PING, ...SHORT })
  assert.deepEqual(later.channelData[0], clean.channelData[0])
  // Through render.sh's descriptors in /proc while the code runs: the bytes come before render.sh's
  // marker, and the render is refused
  await assert.rejects(engine.render({ code: shell('for f in /proc/1/fd/*; do printf junkjunkjunkjunk > "$f"; done 2>/dev/null; true') + PING, ...SHORT }),
    { status: 422, message: /Something other than scsynth wrote to the audio output/ })
})

sandboxTest('score times before 0 are refused', async () => {
  await assert.rejects(engine.render({ code: '[[-1.0, [\\c_set, 0, 0]]]', ...SHORT }),
    { status: 422, message: /Score entry 1 starts at -1(\.0)? s: times start at 0/ })
})
