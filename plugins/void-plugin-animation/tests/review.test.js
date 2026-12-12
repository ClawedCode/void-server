// The pure parts of the visual review loop: options, the review question, the verdict schema (model
// output is untrusted), the flash gate, the revision prompt and pulling code out of the coder's reply.
const test = require('node:test')
const assert = require('node:assert/strict')
require('./support/core-lib')
const { parseJsonFromModel } = require('../../../server/lib/fenced-json')
const {
  checkReviewOptions, reviewQuestion, parseVerdict, gateVerdict, revisionPrompt, extractCode,
  DEFAULT_ROUNDS, MAX_ROUNDS, DEFAULT_CHECKLIST
} = require('../server/review')

const status = (fn) => {
  try {
    fn()
  } catch (err) {
    return err.status
  }
  return null
}

const SKILL = { name: 'Watercolour', description: 'Layered translucent blobs.', doc: '# Watercolour\n\nStack washes.', checklist: ['Washes are translucent', 'Edges bleed'] }

test('checkReviewOptions: defaults, bounds and unknown fields', () => {
  assert.deepEqual(checkReviewOptions({}), { rounds: DEFAULT_ROUNDS, brief: null, reviewPreset: null, coderPreset: null })
  assert.deepEqual(checkReviewOptions({ rounds: 4, brief: '  Calm blue washes  ', reviewPreset: 'eyes', coderPreset: 'coder' }),
    { rounds: 4, brief: 'Calm blue washes', reviewPreset: 'eyes', coderPreset: 'coder' })
  assert.equal(DEFAULT_ROUNDS, 2)
  assert.equal(MAX_ROUNDS, 4)
  for (const bad of [{ rounds: 0 }, { rounds: 5 }, { rounds: 1.5 }, { brief: 'x'.repeat(601) }, { brief: 3 }, { reviewPreset: '../x' }, { coderPreset: '' }, { colour: 1 }]) {
    assert.equal(status(() => checkReviewOptions(bad)), 400, JSON.stringify(bad))
  }
  assert.equal(checkReviewOptions({ brief: '   ' }).brief, null)
})

test('reviewQuestion carries the brief, the technique, every checklist item, the quality result and the JSON shape', () => {
  const q = reviewQuestion({ brief: 'Calm blue washes', skill: SKILL, quality: { score: 81, flashSafe: true, issues: ['Limited colour variety'] } })
  assert.match(q, /Calm blue washes/)
  assert.match(q, /Watercolour: Layered translucent blobs\./)
  assert.match(q, /- Washes are translucent/)
  assert.match(q, /- Edges bleed/)
  assert.match(q, /81\/100/)
  assert.match(q, /Limited colour variety/)
  assert.match(q, /"pass"/)
  assert.match(q, /"fixes"/)
  // No skill (imported HTML) and no checklist: the default checklist
  const plain = reviewQuestion({ brief: 'A bouncing ball', skill: null, quality: null })
  for (const item of DEFAULT_CHECKLIST) assert.ok(plain.includes(item))
})

test('parseVerdict accepts a fenced JSON verdict and normalises it', () => {
  const answer = 'Here you go:\n```json\n{"pass": false, "summary": " Too dark. ", "issues": ["Washes are opaque", ""], "fixes": ["Lower the opacity per layer"]}\n```'
  assert.deepEqual(parseVerdict(answer, parseJsonFromModel), {
    ok: true,
    verdict: { pass: false, summary: 'Too dark.', issues: ['Washes are opaque'], fixes: ['Lower the opacity per layer'] }
  })
  const capped = parseVerdict(JSON.stringify({ pass: true, summary: 'x'.repeat(900), issues: Array(20).fill('i'), fixes: [] }), parseJsonFromModel)
  assert.equal(capped.verdict.summary.length, 500)
  assert.equal(capped.verdict.issues.length, 8)
})

test('parseVerdict refuses anything that is not a verdict', () => {
  for (const answer of ['I think it looks fine.', '{"pass": "yes", "summary": "ok"}', '{"pass": true}', '[1, 2]', '{"pass": true, "summary": "ok", "issues": "none"}',
    '{"pass": true, "summary": "ok", "__proto__": {"x": 1}}']) {
    const parsed = parseVerdict(answer, parseJsonFromModel)
    assert.equal(parsed.ok, false, answer)
    assert.match(parsed.error, /verdict/)
  }
})

test('gateVerdict fails a render that is not flash safe, whatever the model said', () => {
  const pass = { pass: true, summary: 'Lovely.', issues: [], fixes: [] }
  assert.deepEqual(gateVerdict(pass, { flashSafe: true }), pass)
  const unsafe = gateVerdict(pass, { flashSafe: false })
  assert.equal(unsafe.pass, false)
  assert.match(unsafe.issues[0], /flash/i)
  assert.ok(unsafe.fixes.some(f => /brightness/i.test(f)))
  assert.equal(gateVerdict(pass, { flashSafe: null }).pass, false)
})

test('revisionPrompt: code, brief, guide and contract in the prompt; the critique and render error as untrusted', () => {
  const verdict = { pass: false, summary: 'Too dark.', issues: ['Opaque washes'], fixes: ['Lower opacity'] }
  const { prompt, system, untrusted } = revisionPrompt({ kind: 'canvas', code: 'function render (ctx, info) {}', brief: 'Calm', skill: SKILL, verdict, renderError: 'SyntaxError (line 3)' })
  assert.match(prompt, /function render \(ctx, info\) \{\}/)
  assert.match(prompt, /```js/)
  assert.match(prompt, /Calm/)
  assert.match(prompt, /Stack washes/)
  assert.match(prompt, /render\(ctx, info\)/)
  assert.doesNotMatch(prompt, /Opaque washes/)
  assert.match(system, /one fenced code block/)
  assert.deepEqual(untrusted.map(u => u.label), ['review', 'render-error'])
  assert.match(untrusted[0].text, /Opaque washes/)
  assert.match(untrusted[1].text, /SyntaxError/)

  const glsl = revisionPrompt({ kind: 'glsl', code: 'void mainImage(out vec4 c, in vec2 p) {}', brief: null, skill: null, verdict, renderError: null })
  assert.match(glsl.prompt, /```glsl/)
  assert.match(glsl.prompt, /mainImage/)
  assert.deepEqual(glsl.untrusted.map(u => u.label), ['review'])
})

test('extractCode takes the longest fenced block, or the bare reply, and refuses empty or huge code', () => {
  assert.equal(extractCode('Sure!\n```js\nconst a = 1\n```\nand\n```js\nfunction render (ctx) {\n  ctx.fill()\n}\n```'), 'function render (ctx) {\n  ctx.fill()\n}')
  assert.equal(extractCode('function render (ctx) {}'), 'function render (ctx) {}')
  assert.equal(extractCode('```\n\n```'), null)
  assert.equal(extractCode('   '), null)
  assert.equal(extractCode(`\`\`\`js\n${'x'.repeat(200 * 1024 + 1)}\n\`\`\``), null)
})
