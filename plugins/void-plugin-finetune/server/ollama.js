// "Register with Ollama": writes a Modelfile (FROM <base> + ADAPTER <adapter directory>) next to the job and
// runs `ollama create <name> -f <Modelfile>` through the command runner, but only when the ollama command is
// installed and answers `ollama list`. Otherwise nothing runs and the result carries the command for the
// owner. The Ollama endpoint comes from OLLAMA_URL (without /v1), as OLLAMA_HOST for the CLI.
const fs = require('fs')
const path = require('path')
const { bad } = require('./errors')
const { checkOllamaBase, checkLocalPath, ollamaCreateCommand, which: defaultWhich } = require('./commands')

const DEFAULT_HOST = 'http://127.0.0.1:11434'
const CREATE_TIMEOUT_MS = 30 * 60 * 1000

const ollamaHost = (url) => {
  if (typeof url !== 'string' || !URL.canParse(url)) return DEFAULT_HOST
  const parsed = new URL(url)
  return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/v1\/?$/, '').replace(/\/+$/, '')}`
}

const tail = (text, max = 2000) => (text.length > max ? text.slice(-max) : text)

const createOllama = ({ run, which = defaultWhich, url = process.env.OLLAMA_URL } = {}) => {
  const host = ollamaHost(url)
  const env = { ...process.env, OLLAMA_HOST: host }

  const register = async ({ jobDir, adapterPath, name, from }) => {
    const modelfile = path.join(jobDir, 'Modelfile')
    const { file, args } = ollamaCreateCommand(name, modelfile) // validates the name
    checkOllamaBase(from)
    checkLocalPath(adapterPath)
    if (!fs.existsSync(adapterPath) || !fs.statSync(adapterPath).isDirectory()) throw bad('the job has no adapter directory on this machine')
    fs.writeFileSync(modelfile, `FROM ${from}\nADAPTER ${adapterPath}\n`, { mode: 0o600 })
    const command = [file, ...args]
    const manual = (reason) => ({ created: false, reason, modelfile, command, host })

    if (!which('ollama')) return manual('The ollama command is not installed on this machine.')
    const list = await run('ollama', ['list'], { timeout: 10000, env })
    if (!list.ok) return manual(`Ollama is not reachable at ${host}.`)
    const created = await run(file, args, { timeout: CREATE_TIMEOUT_MS, env })
    if (!created.ok) return manual(`ollama create failed: ${tail(created.stderr || String(created.code))}`)
    return { created: true, name, modelfile, command, host, output: tail(created.stdout) }
  }

  return { register }
}

module.exports = { createOllama, ollamaHost }
