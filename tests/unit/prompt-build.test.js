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
