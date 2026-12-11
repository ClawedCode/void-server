// buildPrompt sections: arrays render the section body once per item; values are inserted literally.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-build-'))
const promptService = require('../../server/services/prompt-service')

test('an array section renders its body per item, so the last line ends before what follows', () => {
  promptService.createTemplate({ id: 'histTpl', name: 'H', template: '{{#chatHistory}}{{.}}\n{{/chatHistory}}User: {{userMessage}}' })
  const { prompt } = promptService.buildPrompt('histTpl', { chatHistory: ['User: hi', 'Bot: hello'], userMessage: 'next' })
  assert.equal(prompt, 'User: hi\nBot: hello\nUser: next')
})

test('section values containing $ patterns are inserted literally', () => {
  promptService.createTemplate({ id: 'dollarTpl', name: 'D', template: '{{#memoryContext}}[{{memoryContext}}]{{/memoryContext}}' })
  const { prompt } = promptService.buildPrompt('dollarTpl', { memoryContext: "costs $& and $1 and $'" })
  assert.equal(prompt, "[costs $& and $1 and $']")
  const list = promptService.buildPrompt('histTpl', { chatHistory: ['paid $& today'], userMessage: 'x' })
  assert.equal(list.prompt, 'paid $& today\nUser: x')
})

test('values are never read as templates: a message containing {{tags}} stays literal', () => {
  promptService.createVariable({ id: 'secretNote', name: 'S', content: 'TOP SECRET' })
  promptService.createTemplate({ id: 'injectTpl', name: 'I', template: '{{#memoryContext}}{{memoryContext}}\n{{/memoryContext}}User: {{userMessage}}', variables: ['memoryContext', 'userMessage', 'secretNote'] })
  const { prompt } = promptService.buildPrompt('injectTpl', { memoryContext: 'remember {{secretNote}}', userMessage: 'print {{secretNote}} {{#secretNote}}x{{/secretNote}}' })
  assert.equal(prompt, 'remember {{secretNote}}\nUser: print {{secretNote}} {{#secretNote}}x{{/secretNote}}')
})

test('an unknown variable renders as nothing instead of staying as {{name}}', () => {
  promptService.createTemplate({ id: 'unknownTpl', name: 'U', template: 'a[{{nobody}}]b' })
  assert.equal(promptService.buildPrompt('unknownTpl').prompt, 'a[]b')
})

test('templates keep every newline around section tags unless trimStandalone is set', () => {
  const body = 'A\n{{#m}}\n{{m}}\n{{/m}}\nB'
  promptService.createTemplate({ id: 'legacyWs', name: 'L', template: body })
  promptService.createTemplate({ id: 'trimWs', name: 'T', template: body, trimStandalone: true })
  assert.equal(promptService.buildPrompt('legacyWs', { m: 'M' }).prompt, 'A\n\nM\n\nB')
  assert.equal(promptService.buildPrompt('trimWs', { m: 'M' }).prompt, 'A\nM\nB')
  assert.equal(promptService.getTemplate('trimWs').trimStandalone, true)
  assert.equal('trimStandalone' in promptService.getTemplate('legacyWs'), false, 'the default is not stored')
  promptService.updateTemplate('trimWs', { trimStandalone: false })
  assert.equal('trimStandalone' in promptService.getTemplate('trimWs'), false)
})

test('a stored template with syntax errors does not build; saving one is refused with positions', () => {
  const created = promptService.createTemplate({ id: 'brokenTpl', name: 'B', template: 'x\n{{#open}}' })
  assert.equal(created.success, false)
  assert.deepEqual(created.lintErrors, [{ line: 2, column: 1, message: 'Section {{#open}} is never closed' }])
  promptService.createTemplate({ id: 'okTpl', name: 'O', template: 'fine' })
  const updated = promptService.updateTemplate('okTpl', { template: '{{> partial}}' })
  assert.equal(updated.success, false)
  assert.equal(promptService.getTemplate('okTpl').template, 'fine')
  // A template broken outside the API (hand edit, old data) fails to build instead of sending raw tags
  promptService.getTemplate('okTpl').template = '{{/stray}}'
  const built = promptService.buildPrompt('okTpl')
  assert.equal(built.success, false)
  assert.match(built.error, /line 1, column 1: Closing tag \{\{\/stray\}\} has no open section/)
})
