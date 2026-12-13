// Golden renders of the shipped prompt templates: buildPrompt must produce these bytes for these inputs.
// The fixtures were written by the renderer the shipped templates were designed for; a change in what
// any shipped template sends to the model shows up here. Regenerate only for an intended change:
//   UPDATE_GOLDEN=1 node --test tests/unit/prompt-golden.test.js
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-golden-'))
const promptService = require('../../server/services/prompt-service')

const ROOT = path.join(__dirname, '../..')
const GOLDEN_DIR = path.join(__dirname, 'fixtures/prompt-golden')
const SHIPPED = JSON.parse(fs.readFileSync(path.join(ROOT, 'data_template/prompts/templates.json'), 'utf8')).templates
const UPDATE = process.env.UPDATE_GOLDEN === '1'

const MEMORY = 'Relevant memories:\n- The user keeps bees on a rooftop.\n- They prefer short answers.'
const INSTRUCTIONS = '## Memory Storage\n\nWrap anything worth keeping in a <memory> tag.\n'
const HISTORY = ['User: hello', 'Assistant: hi there', 'User: what is a hive?', 'Assistant: a home for a colony']

// What the chat executor passes (userMessage, chatHistory, memoryContext, memoryInstructions); stored
// variables (persona, system prompt) come from the shipped defaults unless a scenario overrides them.
const SCENARIOS = {
  full: { userMessage: 'And honey?', chatHistory: HISTORY, memoryContext: MEMORY, memoryInstructions: INSTRUCTIONS },
  empty: { userMessage: 'Hello', chatHistory: [], memoryContext: '', memoryInstructions: '' },
  'history-only': { userMessage: 'Go on', chatHistory: HISTORY.slice(0, 2), memoryContext: '', memoryInstructions: INSTRUCTIONS },
  'memory-only': { userMessage: 'Remind me', chatHistory: [], memoryContext: MEMORY, memoryInstructions: INSTRUCTIONS },
  'literal-dollars': {
    userMessage: "it costs $& or $1, maybe $' and $` and $$",
    chatHistory: ['User: $& twice $&', 'Assistant: $1 $2'],
    memoryContext: 'Paid $5 for $&',
    memoryInstructions: 'Use $<name> literally'
  },
  whitespace: {
    userMessage: '  spaced out  \n',
    chatHistory: ['  indented line', '', 'Assistant: trailing   '],
    memoryContext: '\n\nfloating memory\n\n',
    memoryInstructions: '   '
  },
  'stored-override': {
    userMessage: 'Who are you?',
    chatHistory: ['User: hi'],
    memoryContext: '',
    memoryInstructions: INSTRUCTIONS,
    systemPrompt: '',
    clawedPersona: 'A custom persona line.',
    systemContext: 'Custom context.\nSecond line.'
  }
}

const goldenFile = (id, scenario) => path.join(GOLDEN_DIR, `${id}.${scenario}.txt`)

test('every shipped template renders byte-identically to its golden output', () => {
  if (UPDATE) fs.mkdirSync(GOLDEN_DIR, { recursive: true })
  for (const id of Object.keys(SHIPPED)) {
    for (const [scenario, values] of Object.entries(SCENARIOS)) {
      const result = promptService.buildPrompt(id, values)
      assert.equal(result.success, true, `${id}/${scenario}: ${result.error}`)
      const file = goldenFile(id, scenario)
      if (UPDATE) fs.writeFileSync(file, result.prompt)
      assert.ok(fs.existsSync(file), `missing golden ${path.relative(ROOT, file)} (run with UPDATE_GOLDEN=1 for a new template)`)
      assert.equal(result.prompt, fs.readFileSync(file, 'utf8'), `${id}/${scenario} differs from its golden output`)
    }
  }
})

test('every golden file belongs to a shipped template and scenario', () => {
  const expected = new Set(Object.keys(SHIPPED).flatMap(id => Object.keys(SCENARIOS).map(s => `${id}.${s}.txt`)))
  const stray = fs.readdirSync(GOLDEN_DIR).filter(f => !expected.has(f))
  assert.deepEqual(stray, [])
})

// The memory context changes every turn, so a template that sends it before the history changes the prompt
// prefix every turn and provider prompt caches never hit on the history (stable between folds, see
// server/services/chat-fold.js). Two turns with the same history and different memories must agree on
// everything up to the end of the history.
test('shipped chat templates send the memory context after the history', () => {
  const chatTemplates = Object.values(SHIPPED).filter(t => t.variables.includes('chatHistory') && t.variables.includes('memoryContext'))
  assert.ok(chatTemplates.length >= 2)
  for (const { id } of chatTemplates) {
    const turn = (memoryContext) => promptService.buildPrompt(id, { userMessage: 'And honey?', chatHistory: HISTORY, memoryContext, memoryInstructions: INSTRUCTIONS }).prompt
    const first = turn('- The user keeps bees on a rooftop.')
    const second = turn('- They prefer short answers.')
    const historyEnd = first.indexOf(HISTORY.at(-1)) + HISTORY.at(-1).length
    assert.ok(historyEnd > HISTORY.at(-1).length, `${id}: the history is in the prompt`)
    assert.equal(second.slice(0, historyEnd), first.slice(0, historyEnd), `${id}: the prompt up to the end of the history must not depend on the memory context`)
  }
})
