// "Register with Ollama": a Modelfile (FROM base + ADAPTER path) and `ollama create` through the command
// runner when Ollama answers; otherwise the commands for the owner to run.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createOllama, ollamaHost } = require('../server/ollama')
require('./support/core-lib')

const setup = () => {
  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finetune-ollama-'))
  const adapterPath = path.join(jobDir, 'out')
  fs.mkdirSync(adapterPath)
  return { jobDir, adapterPath }
}

const ok = { ok: true, code: 0, stdout: 'NAME\n', stderr: '', error: null }

test('ollamaHost derives the host from OLLAMA_URL without /v1', () => {
  assert.equal(ollamaHost('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434')
  assert.equal(ollamaHost('http://gpu.lan:11434/'), 'http://gpu.lan:11434')
  assert.equal(ollamaHost(undefined), 'http://127.0.0.1:11434')
  assert.equal(ollamaHost('not a url'), 'http://127.0.0.1:11434')
})

test('when Ollama answers, the Modelfile is written and ollama create runs with an argument array', async () => {
  const { jobDir, adapterPath } = setup()
  const calls = []
  const run = async (file, args, options) => { calls.push({ file, args, options }); return ok }
  const ollama = createOllama({ run, which: () => true, url: 'http://127.0.0.1:11434/v1' })
  const result = await ollama.register({ jobDir, adapterPath, name: 'fern:v1', from: 'llama3.2:3b' })
  assert.equal(result.created, true)
  const modelfile = path.join(jobDir, 'Modelfile')
  assert.equal(fs.readFileSync(modelfile, 'utf8'), `FROM llama3.2:3b\nADAPTER ${adapterPath}\n`)
  assert.deepEqual(calls.map(c => [c.file, ...c.args]), [['ollama', 'list'], ['ollama', 'create', 'fern:v1', '-f', modelfile]])
  assert.equal(calls[1].options.env.OLLAMA_HOST, 'http://127.0.0.1:11434')
})

test('when Ollama is missing or unreachable, nothing runs and the commands are returned', async () => {
  const { jobDir, adapterPath } = setup()
  const missing = await createOllama({ run: async () => { throw new Error('must not run') }, which: () => false }).register({ jobDir, adapterPath, name: 'fern', from: 'llama3.2:3b' })
  assert.equal(missing.created, false)
  assert.match(missing.reason, /not installed/)
  assert.deepEqual(missing.command, ['ollama', 'create', 'fern', '-f', path.join(jobDir, 'Modelfile')])
  assert.ok(fs.existsSync(path.join(jobDir, 'Modelfile')))

  const calls = []
  const down = await createOllama({ run: async (file, args) => { calls.push(args); return { ok: false, code: 1, stdout: '', stderr: 'could not connect', error: new Error('x') } }, which: () => true })
    .register({ jobDir, adapterPath, name: 'fern', from: 'llama3.2:3b' })
  assert.equal(down.created, false)
  assert.match(down.reason, /not reachable/)
  assert.deepEqual(calls, [['list']])
})

test('names, bases and adapter paths are validated before anything is written', async () => {
  const { jobDir, adapterPath } = setup()
  const ollama = createOllama({ run: async () => ok, which: () => true })
  await assert.rejects(ollama.register({ jobDir, adapterPath, name: 'bad name', from: 'llama3.2:3b' }), /name/i)
  await assert.rejects(ollama.register({ jobDir, adapterPath, name: 'fern', from: 'llama3\nADAPTER /etc' }), /base/i)
  await assert.rejects(ollama.register({ jobDir, adapterPath: path.join(jobDir, 'missing'), name: 'fern', from: 'llama3.2:3b' }), /adapter/i)
  assert.equal(fs.existsSync(path.join(jobDir, 'Modelfile')), false)
})
