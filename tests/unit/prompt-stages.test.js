// Staged prompts (server/services/prompt-stages.js): loading and strict validation of stage
// directories, user overrides, and runStaged with a fake AI provider (order, element passing, JSON
// output with one retry, failure stopping the run, dry renders).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createPromptStages } = require('../../server/services/prompt-stages')

const tmp = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `prompt-stages-${label}-`))

// Writes a staged prompt directory: files is { 'stage-config.json': object, 'a.md': text }.
const writeStaged = (root, name, files) => {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  for (const [file, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, file), typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  }
  return dir
}

const TWO_STAGES = {
  'stage-config.json': {
    description: 'Two stages',
    inputs: ['subject', { name: 'tone', required: false }],
    stages: [
      { name: 'plan', tier: 'light', output: 'json', include: ['subject'], maxTokens: 100, temperature: 0.1 },
      { name: 'write', tier: 'deep', include: ['subject', 'tone', 'house', 'stages.plan.output'] }
    ]
  },
  'plan.md': 'Plan {{subject}} as JSON.\n',
  'write.md': 'Write about {{subject}}{{#tone}} in a {{tone}} tone{{/tone}}.\n{{house}}\n{{#stages.plan.output.steps}}\n- {{.}}\n{{/stages.plan.output.steps}}\n'
}

// A fake provider: replies are taken in order; every call is recorded.
const fakeAi = (replies, { resolveError } = {}) => {
  const calls = []
  const resolves = []
  const queue = [...replies]
  const resolveProvider = async (template) => {
    resolves.push(template)
    if (resolveError) return { error: resolveError }
    const key = template?.provider?.preset || 'assigned-preset'
    return {
      key,
      provider: {
        generate: async (prompt, options) => {
          calls.push({ prompt, options, key })
          const next = queue.shift()
          return typeof next === 'string' ? { success: true, content: next, model: 'fake-model', usage: { input_tokens: 1 } } : next
        }
      }
    }
  }
  return { calls, resolves, resolveProvider }
}

const fakeClock = () => {
  let t = 1000
  return () => (t += 10)
}

const VARIABLES = { house: { id: 'house', content: 'House style: short sentences.' } }

const setup = ({ shipped = {}, user = {}, ai = fakeAi([]) } = {}) => {
  const shippedDir = tmp('shipped')
  const userDir = tmp('user')
  for (const [name, files] of Object.entries(shipped)) writeStaged(shippedDir, name, files)
  for (const [name, files] of Object.entries(user)) writeStaged(userDir, name, files)
  const stages = createPromptStages({
    shippedDir,
    userDir,
    getVariable: (id) => VARIABLES[id] || null,
    resolveProvider: ai.resolveProvider,
    now: fakeClock()
  })
  return { stages, shippedDir, userDir, ai }
}

const withConfig = (patch) => ({ ...TWO_STAGES, 'stage-config.json': { ...structuredClone(TWO_STAGES['stage-config.json']), ...patch } })
const withStage = (index, patch) => {
  const config = structuredClone(TWO_STAGES['stage-config.json'])
  config.stages[index] = { ...config.stages[index], ...patch }
  return { ...TWO_STAGES, 'stage-config.json': config }
}
const errorsOf = (files) => setup({ shipped: { s: files } }).stages.getStaged('s').errors

// --- loading and validation ---------------------------------------------------------------------------

test('a valid staged prompt loads with its stages, templates and defaults', () => {
  const { stages } = setup({ shipped: { two: TWO_STAGES } })
  const staged = stages.getStaged('two')
  assert.deepEqual(staged.errors, [])
  assert.equal(staged.source, 'shipped')
  assert.deepEqual(staged.inputs, [
    { name: 'subject', description: '', required: true },
    { name: 'tone', description: '', required: false }
  ])
  assert.deepEqual(staged.stages.map(s => [s.name, s.tier, s.output, s.file]), [
    ['plan', 'light', 'json', 'stages/two/plan.md'],
    ['write', 'deep', 'text', 'stages/two/write.md']
  ])
  assert.equal(staged.stages[0].template, 'Plan {{subject}} as JSON.\n')
  assert.equal(stages.getStaged('missing'), null)
  assert.equal(stages.getStaged('../two'), null, 'names are plain directory names')
})

test('unknown keys at the top level, in a stage and in an input are reported with the file name', () => {
  const config = structuredClone(TWO_STAGES['stage-config.json'])
  config.extra = 1
  config.stages[0].colour = 'blue'
  config.inputs[1].hint = 'x'
  const errors = errorsOf({ ...TWO_STAGES, 'stage-config.json': config })
  assert.deepEqual(errors.map(e => e.file), Array(3).fill('stages/s/stage-config.json'))
  assert.deepEqual(errors.map(e => e.message), [
    'unknown key "extra"',
    'inputs[1] (tone): unknown key "hint"',
    'stages[0] (plan): unknown key "colour"'
  ])
})

test('tiers, output formats, token and temperature limits, and preset ids are checked', () => {
  const messages = (files) => errorsOf(files).map(e => e.message)
  assert.deepEqual(messages(withStage(0, { tier: 'huge' })), ['stages[0] (plan): unknown tier "huge" (use light, medium or deep)'])
  assert.deepEqual(messages(withStage(0, { output: 'yaml' })), ['stages[0] (plan): "output" must be "text" or "json"'])
  assert.deepEqual(messages(withStage(0, { maxTokens: 0 })), ['stages[0] (plan): "maxTokens" must be a whole number from 1 to 200000'])
  assert.deepEqual(messages(withStage(0, { temperature: 3 })), ['stages[0] (plan): "temperature" must be a number from 0 to 2'])
  assert.deepEqual(messages(withStage(0, { preset: 'Bad Id' })), ['stages[0] (plan): "preset" must be a preset id'])
  assert.deepEqual(messages(withStage(0, { preset: 'a', provider: 'b' })), ['stages[0] (plan): set "preset" or "provider", not both'])
  assert.deepEqual(messages(withStage(1, { name: 'plan' })), [
    'stages[1] (plan): duplicate stage name "plan"',
    'stages[1] (plan): unknown element "stages.plan.output": a stage cannot include its own output',
    'not a stage in stage-config.json'
  ])
  assert.deepEqual(messages(withConfig({ stages: [] })).slice(0, 1), ['"stages" must be a non-empty array'])
  assert.deepEqual(messages(withConfig({ inputs: ['stages'] })).slice(0, 1), ['inputs[0]: "stages" is reserved for stage outputs'])
})

test('elements must be an input, a stored variable, or an earlier stage\'s output', () => {
  const config = structuredClone(TWO_STAGES['stage-config.json'])
  config.stages[0].include = ['nobody', 'stages.write.output', 'stages.ghost.output', 'stages.plan', 'subject', 'subject']
  const errors = errorsOf({ ...TWO_STAGES, 'stage-config.json': config, 'plan.md': 'Plan.' })
  assert.deepEqual(errors.map(e => e.message), [
    'stages[0] (plan): unknown element "nobody": not an input or a stored variable',
    'stages[0] (plan): unknown element "stages.write.output": stage "write" runs after "plan"',
    'stages[0] (plan): unknown element "stages.ghost.output": there is no stage "ghost"',
    'stages[0] (plan): unknown element "stages.plan": stage outputs are included as stages.<name>.output',
    'stages[0] (plan): element "subject" is listed twice'
  ])
})

test('a stage template may only use the elements its stage includes', () => {
  const errors = errorsOf({ ...TWO_STAGES, 'plan.md': 'Plan {{subject}}.\nUse {{tone}} and {{stages.write.output}}.\n{{#items}}{{name}}{{/items}}' })
  assert.deepEqual(errors, [
    { file: 'stages/s/plan.md', line: 2, column: 5, message: '{{tone}} is not an element of stage "plan" (add it to "include")' },
    { file: 'stages/s/plan.md', line: 2, column: 18, message: '{{stages.write.output}} is not an element of stage "plan" (add it to "include")' },
    { file: 'stages/s/plan.md', line: 3, column: 1, message: '{{items}} is not an element of stage "plan" (add it to "include")' }
  ])
})

test('template syntax errors, missing stage files and stray .md files are reported per file', () => {
  const files = { ...TWO_STAGES, 'plan.md': 'Plan {{#subject}}\n', 'notes.md': 'scratch' }
  delete files['write.md']
  assert.deepEqual(errorsOf(files), [
    { file: 'stages/s/plan.md', line: 1, column: 6, message: 'Section {{#subject}} is never closed' },
    { file: 'stages/s/write.md', message: 'missing: every stage needs its template file' },
    { file: 'stages/s/notes.md', message: 'not a stage in stage-config.json' }
  ])
})

test('a missing or unparseable stage-config.json is reported', () => {
  const missing = errorsOf({ 'plan.md': 'x' })
  assert.deepEqual(missing.slice(0, 1), [{ file: 'stages/s/stage-config.json', message: 'missing' }])
  const broken = errorsOf({ 'stage-config.json': '{ "stages": [', 'plan.md': 'x' })
  assert.equal(broken[0].file, 'stages/s/stage-config.json')
  assert.match(broken[0].message, /^invalid JSON: /)
})

test('user staged prompts override shipped ones of the same name, and both are listed', () => {
  const userCopy = withConfig({ description: 'Mine' })
  const { stages } = setup({ shipped: { two: TWO_STAGES, other: TWO_STAGES }, user: { two: userCopy, mine: TWO_STAGES } })
  const list = stages.listStaged()
  assert.deepEqual(list.map(s => [s.name, s.source, s.description, s.valid]), [
    ['mine', 'user', 'Two stages', true],
    ['other', 'shipped', 'Two stages', true],
    ['two', 'user', 'Mine', true]
  ])
  assert.deepEqual(list[0].stages, ['plan', 'write'])
  assert.equal(stages.getStaged('two').description, 'Mine')
})

// --- running ------------------------------------------------------------------------------------------

test('stages run in order; each sees only its elements, earlier outputs included', async () => {
  const ai = fakeAi(['{"steps": ["gather {{secret}}", "write"]}', 'final text $&'])
  const { stages } = setup({ shipped: { two: TWO_STAGES }, ai })
  const result = await stages.runStaged('two', { subject: 'bees', tone: 'calm', secret: 'never shown' })

  assert.equal(result.success, true)
  assert.deepEqual(result.outputs, { plan: { steps: ['gather {{secret}}', 'write'] }, write: 'final text $&' })
  assert.equal(ai.calls.length, 2)
  assert.equal(ai.calls[0].prompt, 'Plan bees as JSON.\n')
  assert.equal(ai.calls[1].prompt, 'Write about bees in a calm tone.\nHouse style: short sentences.\n- gather {{secret}}\n- write\n')
  assert.deepEqual(ai.calls[0].options, { modelType: 'light', feature: 'prompt-stage:two', temperature: 0.1, max_tokens: 100 })
  assert.deepEqual(ai.calls[1].options, { modelType: 'deep', feature: 'prompt-stage:two' })
  assert.deepEqual(result.stages.map(s => [s.name, s.format, s.preset, s.calls, s.durationMs]), [
    ['plan', 'json', 'assigned-preset', 1, 10],
    ['write', 'text', 'assigned-preset', 1, 10]
  ])
  assert.equal(result.stages[1].model, 'fake-model')
  assert.equal(result.durationMs, 50)
})

test('an optional input may be left out; a required one may not', async () => {
  const ai = fakeAi(['{}', 'ok'])
  const { stages } = setup({ shipped: { two: TWO_STAGES }, ai })
  const missing = await stages.runStaged('two', { tone: 'calm' })
  assert.deepEqual(missing, { success: false, code: 'MISSING_INPUTS', error: 'Missing required input: subject', missing: ['subject'] })
  assert.equal(ai.calls.length, 0)
  const result = await stages.runStaged('two', { subject: 'bees' })
  assert.equal(result.success, true)
  assert.match(ai.calls[1].prompt, /^Write about bees\.\n/)
})

test('a stage preset (or provider) overrides the chat assignment', async () => {
  const ai = fakeAi(['{}', 'ok'])
  const files = withStage(0, { preset: 'quick' })
  files['stage-config.json'].stages[1].provider = 'careful'
  const { stages } = setup({ shipped: { two: files }, ai })
  const result = await stages.runStaged('two', { subject: 'x' })
  assert.deepEqual(ai.resolves, [{ provider: { preset: 'quick' } }, { provider: { preset: 'careful' } }])
  assert.deepEqual(result.stages.map(s => s.preset), ['quick', 'careful'])
})

test('JSON output: fenced JSON is accepted; invalid JSON gets one retry with a reminder', async () => {
  const fenced = fakeAi(['```json\n{"steps": []}\n```', 'ok'])
  const first = await setup({ shipped: { two: TWO_STAGES }, ai: fenced }).stages.runStaged('two', { subject: 'x' })
  assert.deepEqual(first.outputs.plan, { steps: [] })

  const retried = fakeAi(['Sure! Here it is: {steps}', '{"steps": ["a"]}', 'ok'])
  const second = await setup({ shipped: { two: TWO_STAGES }, ai: retried }).stages.runStaged('two', { subject: 'x' })
  assert.equal(second.success, true)
  assert.equal(retried.calls.length, 3)
  assert.equal(retried.calls[1].prompt.startsWith(retried.calls[0].prompt), true)
  assert.match(retried.calls[1].prompt.slice(retried.calls[0].prompt.length), /not valid JSON.*valid JSON only/s)
  assert.deepEqual(second.stages[0].calls, 2)
  assert.equal(second.stages[0].jsonRetried, true)
})

test('JSON output wrapped in prose is accepted without a retry', async () => {
  const ai = fakeAi(['Here is the plan:\n```json\n{"steps": ["a"]}\n```\nGood luck!', 'ok'])
  const result = await setup({ shipped: { two: TWO_STAGES }, ai }).stages.runStaged('two', { subject: 'x' })
  assert.deepEqual(result.outputs.plan, { steps: ['a'] })
  assert.equal(ai.calls.length, 2)
})

test('JSON output that is still invalid after the retry fails the stage and stops the run', async () => {
  const ai = fakeAi(['nope', 'still nope', 'never used'])
  const result = await setup({ shipped: { two: TWO_STAGES }, ai }).stages.runStaged('two', { subject: 'x' })
  assert.equal(result.success, false)
  assert.equal(result.failedStage, 'plan')
  assert.equal(result.kind, 'invalid-json')
  assert.match(result.error, /Stage "plan" did not return valid JSON after one retry/)
  assert.equal(ai.calls.length, 2)
  assert.deepEqual(result.stages.map(s => s.name), ['plan'])
})

test('a failed AI call stops the run and names the stage', async () => {
  const files = withConfig({})
  files['stage-config.json'].stages.push({ name: 'polish', tier: 'medium', include: ['stages.write.output'] })
  files['polish.md'] = 'Polish {{stages.write.output}}'
  const ai = fakeAi(['{}', { success: false, error: 'rate limited', kind: 'rate-limit', servedBy: 'assigned-preset' }, 'never'])
  const result = await setup({ shipped: { three: files }, ai }).stages.runStaged('three', { subject: 'x' })
  assert.equal(result.success, false)
  assert.equal(result.failedStage, 'write')
  assert.equal(result.error, 'Stage "write" failed: rate limited')
  assert.equal(result.kind, 'rate-limit')
  assert.equal(ai.calls.length, 2, 'the third stage never runs')
  assert.deepEqual(result.stages.map(s => [s.name, s.error ?? null]), [['plan', null], ['write', 'rate limited']])
  assert.deepEqual(Object.keys(result.outputs), ['plan'])
})

test('a preset that is not ready fails the stage with its code and fix', async () => {
  const ai = fakeAi([], { resolveError: { code: 'PRESET_NOT_READY', presetId: 'p', reason: 'Not signed in', fix: { kind: 'openSettings' } } })
  const result = await setup({ shipped: { two: TWO_STAGES }, ai }).stages.runStaged('two', { subject: 'x' })
  assert.equal(result.success, false)
  assert.equal(result.code, 'PRESET_NOT_READY')
  assert.equal(result.failedStage, 'plan')
  assert.deepEqual(result.fix, { kind: 'openSettings' })
})

test('an invalid staged prompt is not run', async () => {
  const ai = fakeAi(['x'])
  const result = await setup({ shipped: { two: withStage(0, { tier: 'huge' }) }, ai }).stages.runStaged('two', { subject: 'x' })
  assert.equal(result.success, false)
  assert.equal(result.code, 'STAGED_INVALID')
  assert.equal(result.errors.length, 1)
  assert.equal(ai.calls.length, 0)
})

test('a dry run renders every stage without calling AI, with placeholders for outputs and missing inputs', async () => {
  const ai = fakeAi([])
  const result = await setup({ shipped: { two: TWO_STAGES }, ai }).stages.runStaged('two', {}, { dryRun: true })
  assert.equal(result.success, true)
  assert.equal(result.dryRun, true)
  assert.equal(ai.calls.length + ai.resolves.length, 0)
  assert.deepEqual(result.stages.map(s => s.prompt), [
    'Plan [subject] as JSON.\n',
    'Write about [subject] in a [tone] tone.\nHouse style: short sentences.\n'
  ])
})
