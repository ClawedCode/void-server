const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { STAGES } = require('../server/ai/stages')
const { createRunStage, renderTemplate, PROMPTS_DIR } = require('../server/ai/run-stage')
// The real core wrapper behind ctx.services.ai, so the 503 contract is exercised end to end
const { createPluginAi } = require('../../../server/services/plugin-api/plugin-ai')
require('./support/core-lib')

const tempPrompts = (t, files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-prompts-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
  return dir
}

const fakeAi = (reply = 'ok') => {
  const calls = []
  return { calls, generate: async (prompt, opts) => { calls.push({ prompt, opts }); return reply } }
}

test('STAGES maps every stage to a prompt file, tier and json flag', () => {
  const tiers = Object.fromEntries(Object.entries(STAGES).map(([stage, { tier }]) => [stage, tier]))
  assert.deepEqual(tiers, {
    mudNarrator: 'deep',
    mudRefine: 'deep',
    mudPlayer: 'medium',
    mudRewriteAction: 'medium',
    mudInvitation: 'medium',
    mudInvitationResponse: 'medium',
    mudOpeningNarration: 'medium',
    mudAdventureSummary: 'medium',
    mudSummarizer: 'light',
    mudActionValidator: 'light',
    mudTurnValidator: 'light',
    mudContentGenerate: 'light',
    mudWorldDress: 'medium'
  })
  const jsonStages = Object.keys(STAGES).filter(stage => STAGES[stage].json)
  assert.deepEqual(jsonStages.sort(), ['mudActionValidator', 'mudTurnValidator'])
  for (const { file } of Object.values(STAGES)) assert.ok(fs.existsSync(path.join(PROMPTS_DIR, file)), file)
})

test('runStage substitutes vars and passes tier', async (t) => {
  const promptsDir = tempPrompts(t, { 'mudRefine.md': 'Fix {{originalContent}} because {{issue}}.{{missing}}' })
  const ai = fakeAi('refined')
  const runStage = createRunStage({ ai, promptsDir })
  assert.equal(await runStage('mudRefine', { originalContent: 'draft', issue: 'too long' }), 'refined')
  assert.deepEqual(ai.calls, [{ prompt: 'Fix draft because too long.', opts: { tier: 'deep', json: false } }])
})

test('runStage requests JSON for validator stages and returns the parsed object', async (t) => {
  const promptsDir = tempPrompts(t, { 'mudTurnValidator.md': 'Check {{narration}}' })
  const ai = fakeAi({ valid: true, issues: [] })
  const result = await createRunStage({ ai, promptsDir })('mudTurnValidator', { narration: 'n' })
  assert.deepEqual(result, { valid: true, issues: [] })
  assert.deepEqual(ai.calls[0].opts, { tier: 'light', json: true })
})

test('runStage never sends a system prompt (CLI providers ignore it)', async () => {
  const ai = fakeAi('text')
  await createRunStage({ ai, promptsDir: PROMPTS_DIR })('mudInvitation', { hostPersona: 'HOST PERSONA', playerName: 'Zed' })
  assert.equal('system' in ai.calls[0].opts, false)
  assert.ok(ai.calls[0].prompt.startsWith('HOST PERSONA'))
})

test('runStage surfaces provider failure as 503', async () => {
  const ai = createPluginAi({ generate: async () => ({ success: false, error: 'provider disabled' }) })
  const runStage = createRunStage({ ai, promptsDir: PROMPTS_DIR })
  await assert.rejects(runStage('mudNarrator', {}), (err) => {
    assert.equal(err.status, 503)
    assert.match(err.message, /^AI provider unavailable: provider disabled/)
    return true
  })
})

test('runStage surfaces unparseable validator JSON as 502', async () => {
  const ai = createPluginAi({ generate: async () => ({ success: true, content: 'not json' }) })
  await assert.rejects(createRunStage({ ai, promptsDir: PROMPTS_DIR })('mudActionValidator', {}), { status: 502 })
})

test('runStage rejects empty text output with 502', async () => {
  for (const reply of ['', '   \n', null]) {
    await assert.rejects(createRunStage({ ai: fakeAi(reply), promptsDir: PROMPTS_DIR })('mudPlayer', {}), { status: 502 })
  }
})

test('runStage rejects a non-object JSON result with 502', async () => {
  await assert.rejects(createRunStage({ ai: fakeAi('true'), promptsDir: PROMPTS_DIR })('mudActionValidator', {}), { status: 502 })
})

test('runStage rejects unknown and inherited stage names', async () => {
  const runStage = createRunStage({ ai: fakeAi(), promptsDir: PROMPTS_DIR })
  await assert.rejects(runStage('nope', {}), /Unknown MUD stage/)
  await assert.rejects(runStage('constructor', {}), /Unknown MUD stage/)
})

test('renderTemplate: sections, inverted sections, dotted paths and object context', () => {
  const template = '{{#on}}A{{/on}}{{^on}}B{{/on}}|{{#enc}}{{name}}/{{enc.hp}}/{{outer}}{{/enc}}|{{^enc}}none{{/enc}}|{{{raw}}}|{{n}}|{{#list}}<{{.}}>{{/list}}|{{^empty}}E{{/empty}}'
  assert.equal(
    renderTemplate(template, { on: true, enc: { name: 'Rat', hp: 3 }, outer: 'o', raw: 'r', n: 0, list: ['x', 'y'], empty: [] }),
    'A|Rat/3/o||r|0|<x><y>|E'
  )
  assert.equal(renderTemplate(template, {}), 'B||none||||E')
})

test('renderTemplate drops lines that hold only a section tag', () => {
  const template = 'A\n{{#on}}\n  B {{x}}\n{{/on}}\n{{^on}}\nC\n{{/on}}\nD {{#on}}E{{/on}}\n'
  assert.equal(renderTemplate(template, { on: true, x: 1 }), 'A\n  B 1\nD E\n')
  assert.equal(renderTemplate(template, {}), 'A\nC\nD \n')
})

test('renderTemplate never re-parses substituted values', () => {
  const vars = { action: '{{#secret}}leak{{/secret}} {{secret}}', secret: 'SECRET' }
  assert.equal(renderTemplate('Do: {{action}}', vars), 'Do: {{#secret}}leak{{/secret}} {{secret}}')
})

test('renderTemplate rejects unbalanced sections', () => {
  assert.throws(() => renderTemplate('{{#a}}x', {}), /Unclosed section/)
  assert.throws(() => renderTemplate('{{#a}}x{{/b}}', {}), /Mismatched/)
})

test('every stage prompt renders without leftover tags', async () => {
  const ai = fakeAi('ok')
  const runStage = createRunStage({ ai, promptsDir: PROMPTS_DIR })
  for (const stage of Object.keys(STAGES)) {
    if (STAGES[stage].json) continue
    await runStage(stage, {})
  }
  for (const { prompt } of ai.calls) assert.doesNotMatch(prompt, /\{\{|\}\}/)
})
