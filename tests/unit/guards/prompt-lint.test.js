// Guard: every shipped prompt template and staged prompt lints clean, and every staged prompt
// validates (config keys, tiers, elements, and the names each stage template uses).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { lint } = require('../../../server/lib/prompt-template')
const { createPromptStages, SHIPPED_DIR } = require('../../../server/services/prompt-stages')

const PROMPTS = path.join(__dirname, '../../../data_template/prompts')
const read = (file) => JSON.parse(fs.readFileSync(path.join(PROMPTS, file), 'utf8'))

test('every shipped template lints clean', () => {
  const problems = Object.values(read('templates.json').templates)
    .flatMap(t => lint(t.template).map(e => `templates.json ${t.id} ${e.line}:${e.column} ${e.message}`))
  assert.deepEqual(problems, [])
})

test('every shipped staged prompt and stage file lints and validates clean', () => {
  const variables = read('variables.json').variables
  const stages = createPromptStages({
    shippedDir: SHIPPED_DIR,
    userDir: fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-lint-guard-')),
    getVariable: (id) => variables[id] || null,
    resolveProvider: async () => ({ error: { code: 'OFFLINE', reason: 'not used' } })
  })
  const list = stages.listStaged()
  assert.ok(list.length > 0, 'at least one staged prompt is shipped')
  const problems = list.flatMap(({ name }) => stages.getStaged(name).errors.map(e => `${e.file}${e.line ? `:${e.line}:${e.column}` : ''} ${e.message}`))
  assert.deepEqual(problems, [])
})
