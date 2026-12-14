// Static checks of SuperCollider code before a render (server/lib/audio-render/supercollider/check.js)
const test = require('node:test')
const assert = require('node:assert/strict')
const { checkCode, assertRenderableCode, scanSclang } = require('../../server/lib/audio-render/supercollider/check')

const PIECE = `// A ping every half second
SynthDef(\\ping, { |out = 0, freq = 440, amp = 0.2|
\tvar env = EnvGen.kr(Env.perc(0.01, 0.8), doneAction: 2);
\tOut.ar(out, (SinOsc.ar(freq) * env * amp) ! 2);
}).add;
Pbind(\\instrument, \\ping, \\freq, Pseq([440, 550, 660], inf), \\dur, 0.5)
`

const codes = (code) => checkCode(code).errors.map(e => e.code)

test('a SynthDef and a Pattern pass', () => {
  const result = checkCode(PIECE)
  assert.deepEqual(result, { ok: true, errors: [], warnings: [] })
})

test('comments (nested), strings, symbols and character literals are not code', () => {
  const code = '/* outer /* inner .play */ still comment unixCmd */ "a ( string File"; \'sym (\'; $( ; $\\) ; x = [1, 2] // .boot'
  const { masked, strings, problems } = scanSclang(code)
  assert.deepEqual(problems, [])
  assert.doesNotMatch(masked, /play|unixCmd|File|boot|sym/)
  assert.equal(strings[0].value, 'a ( string File')
  assert.equal(masked.length, code.length)
  assert.deepEqual(checkCode(`${code}\nScore([])`).errors, [])
})

test('unbalanced and mismatched brackets point at their line and column', () => {
  const [unclosed] = checkCode('var a = 1;\nScore([\n  [0, [\\c_set, 0, 0]]\n').errors
  assert.deepEqual(unclosed, { line: 2, column: 6, code: 'syntax', message: "This '(' is never closed" })
  const mismatch = checkCode('Score([)\n').errors.find(e => /Expected/.test(e.message))
  assert.deepEqual({ line: mismatch.line, column: mismatch.column }, { line: 1, column: 8 })
  assert.equal(checkCode('x = 1);').errors[0].message, "This ')' has no matching '('")
  assert.equal(checkCode('x = "never closed;\nScore([])').errors[0].message, 'This string is never closed')
  assert.equal(checkCode('/* never closed\nScore([])').errors[0].message, 'This /* comment is never closed')
})

test('what cannot work in a render is refused with its line', () => {
  assert.deepEqual(codes('"ls".unixCmd;\nScore([])'), ['shell'])
  assert.deepEqual(codes('"rm -rf /".systemCmd'), ['shell'])
  assert.deepEqual(codes('Pipe.new("ls", "r")'), ['shell'])
  assert.deepEqual(codes('File.readAllString("/etc/passwd")'), ['file'])
  assert.deepEqual(codes('"~/x.scd".load'), ['file'])
  assert.deepEqual(codes('Buffer.read(s, "x")'), ['sample-file'])
  assert.deepEqual(codes('[0, [\\b_allocRead, 0, "/tmp/a"]]'), ['sample-file'])
  assert.deepEqual(codes('NetAddr("10.0.0.1", 57110).sendMsg("/x")'), ['network', 'network'])
  assert.deepEqual(codes('MIDIIn.connectAll'), ['input-device'])
  assert.deepEqual(codes('s.boot;'), ['realtime'])
  assert.deepEqual(codes('s.waitForBoot { }'), ['realtime'])
  assert.deepEqual(codes('Pbind(\\freq, 440).play'), ['realtime'])
  assert.deepEqual(codes('{ SinOsc.ar }.play'), ['realtime'])
  assert.deepEqual(codes('Synth(\\ping)'), ['realtime'])
  assert.deepEqual(codes('s.sync'), ['realtime'])
  assert.deepEqual(codes('x = "https://example.com/a.scd"'), ['remote-url'])
  assert.deepEqual(codes('x = "drums.wav"'), ['sample-file'])
  const [shell] = checkCode('var a = 1;\n\n  "ls".unixCmd;').errors
  assert.deepEqual({ line: shell.line, column: shell.column }, { line: 3, column: 8 })
})

test('names that only look alike are not refused', () => {
  assert.deepEqual(codes('~profile = 1; ~display = 2; x = Buffer.loadCollection; y = \\played; Score([])'), [])
  assert.deepEqual(codes('Pbind(\\dur, 0.5).asScore(4)'), [])
})

test('wall-clock waits and windows are warnings', () => {
  const result = checkCode('fork { 1.wait };\n{ SinOsc.ar }.plot;\nScore([])')
  assert.equal(result.ok, true)
  assert.deepEqual(result.warnings.map(w => [w.code, w.line]), [['wall-clock', 1], ['wall-clock', 1], ['gui', 2]])
})

test('empty code, wrong types and oversized code', () => {
  assert.deepEqual(codes('   \n'), ['empty'])
  assert.deepEqual(codes('  \n// only a comment\n/* and another */'), ['empty'])
  assert.throws(() => checkCode(42), { status: 400 })
  assert.throws(() => checkCode('x'.repeat(201 * 1024)), { status: 400, message: /larger than 200 KB/ })
})

test('assertRenderableCode throws a 422 with the first located problem', () => {
  assert.throws(() => assertRenderableCode('Score([])\n"ls".unixCmd\ns.boot'), (err) => {
    assert.equal(err.status, 422)
    assert.equal(err.line, 2)
    assert.match(err.message, /Shell commands cannot run during a render \(line 2\) and 1 more problem/)
    assert.equal(err.errors.length, 2)
    return true
  })
  assert.equal(assertRenderableCode(PIECE).ok, true)
})
