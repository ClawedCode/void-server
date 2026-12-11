// Every external command this plugin runs, and the one wrapper that runs them.
//
// Commands are a file plus an argument array, run with execFile/spawn and shell: false, so nothing is ever
// read as shell syntax on this machine. Values that reach a command (ssh host alias, remote directory, job id,
// Ollama model names) are checked against strict patterns first. ssh is the one place a remote shell joins the
// arguments into a command line, so every remote token is limited to characters that mean nothing to a shell
// (letters, digits and . _ - / : =) and the host alias goes after `--` so it can never be read as an option.
const childProcess = require('child_process')
const fs = require('fs')
const path = require('path')
const { bad } = require('./errors')

const MAX_BUFFER = 4 * 1024 * 1024
const COMMAND = /^[A-Za-z0-9_./-]+$/

// run(file, args, { timeout, cwd, env, signal }) -> { ok, code, stdout, stderr, error }; never rejects for a
// failing command (code is the exit code, or the error code such as ENOENT or ETIMEDOUT), only for bad input.
const createRunner = ({ execFile = childProcess.execFile } = {}) => (file, args, options = {}) => new Promise((resolve, reject) => {
  if (typeof file !== 'string' || !COMMAND.test(file)) return reject(bad('command must be a program name or path'))
  if (!Array.isArray(args) || !args.every(a => typeof a === 'string')) return reject(bad('command arguments must be an argument array of strings'))
  if (options.shell) return reject(bad('commands never run in a shell'))
  const { timeout = 10000, cwd, env, signal } = options
  execFile(file, args, { timeout, cwd, env, signal, maxBuffer: MAX_BUFFER, windowsHide: true, shell: false }, (error, stdout, stderr) => {
    const code = error ? (typeof error.code === 'number' || typeof error.code === 'string' ? error.code : (error.killed ? 'ETIMEDOUT' : 1)) : 0
    resolve({ ok: !error, code, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error: error || null })
  })
})

// `command` on PATH (no shell); true when an executable file is found
const which = (command) => {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD').split(';') : ['']
  return (process.env.PATH || '').split(path.delimiter).filter(Boolean)
    .some(dir => exts.some(ext => {
      const candidate = path.join(dir, command + ext)
      return fs.existsSync(candidate) && fs.statSync(candidate).isFile()
    }))
}

// ---- validation ----

const HOST_ALIAS = /^[A-Za-z0-9._-]+$/
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/
const JOB_ID = /^job-[0-9]{8}-[0-9a-f]{6}$/
const OLLAMA_PART = '[a-z0-9][a-z0-9._-]{0,63}'
const OLLAMA_NAME = new RegExp(`^(?:${OLLAMA_PART}/)?${OLLAMA_PART}(?::[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$`)
// Remote tokens: nothing a shell would treat specially
const SHELL_SAFE = /^[A-Za-z0-9_./:=-]+$/

function checkHostAlias (value) {
  if (typeof value !== 'string' || value.length > 253 || !HOST_ALIAS.test(value) || value.startsWith('-')) {
    throw bad('host must be an ssh host alias (letters, digits, dots, dashes and underscores)')
  }
  return value
}

function checkRemoteDir (value) {
  const valid = typeof value === 'string' && value.length > 0 && value.length <= 200 &&
    value.replace(/^\//, '').split('/').every(s => SEGMENT.test(s))
  if (!valid) throw bad('remote directory must be a path of plain names (letters, digits, . _ -), without .. or a leading dash')
  return value
}

const checkJobId = (value) => {
  if (typeof value !== 'string' || !JOB_ID.test(value)) throw bad('invalid job id')
  return value
}

function checkOllamaName (value) {
  if (typeof value !== 'string' || !OLLAMA_NAME.test(value)) throw bad('model name must look like name or name:tag (lower-case letters, digits, . _ -)')
  return value
}

function checkOllamaBase (value) {
  if (typeof value !== 'string' || !OLLAMA_NAME.test(value)) throw bad('base model must be an Ollama model such as llama3.2:3b')
  return value
}

const checkLocalPath = (value) => {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) throw bad('path is not usable')
  if (!path.isAbsolute(value)) throw bad('local paths must be absolute')
  return value
}

const remoteToken = (value) => {
  if (!SHELL_SAFE.test(value)) throw bad('remote command token is not safe')
  return value
}

// Host aliases from an ssh config: explicit names on Host lines (wildcards and negations skipped), deduplicated
function parseSshHosts (text) {
  const hosts = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*host\s+(.+)$/i.exec(line)
    if (!match) continue
    for (const name of match[1].trim().split(/\s+/)) {
      if (/[*?!]/.test(name) || !HOST_ALIAS.test(name) || name.startsWith('-') || hosts.includes(name)) continue
      hosts.push(name)
    }
  }
  return hosts
}

// ---- builders ----

function localTrainCommand ({ axolotlCli }, configPath) {
  checkLocalPath(configPath)
  return axolotlCli
    ? { file: 'axolotl', args: ['train', configPath] }
    : { file: 'accelerate', args: ['launch', '-m', 'axolotl.cli.train', configPath] }
}

const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15']

// The commands of one remote job under <remoteDir>/<jobId> on <host>
function remoteCommands ({ host, remoteDir, jobId }) {
  checkHostAlias(host)
  checkRemoteDir(remoteDir)
  checkJobId(jobId)
  const dir = `${remoteDir}/${jobId}`
  const config = `${dir}/config.yml`
  const ssh = (...remote) => ({ file: 'ssh', args: [...SSH_OPTIONS, '--', host, ...remote.map(remoteToken)] })
  return {
    remoteDir: dir,
    mkdir: ssh('mkdir', '-p', dir),
    copy: (files) => ({
      file: 'scp',
      args: ['-B', '-q', '-o', 'ConnectTimeout=15', '--', ...files.map(checkLocalPath), `${host}:${remoteToken(dir)}/`]
    }),
    train: ssh('axolotl', 'train', config),
    cancel: ssh('pkill', '-TERM', '-f', config)
  }
}

function ollamaCreateCommand (name, modelfile) {
  return { file: 'ollama', args: ['create', checkOllamaName(name), '-f', checkLocalPath(modelfile)] }
}

// ---- environment ----

// A fixed probe script: versions of Python, PyTorch (and CUDA), Axolotl and Accelerate, as one JSON line.
// find_spec/metadata only, so Axolotl itself is never imported.
const PROBE = [
  'import json, platform, importlib.util, importlib.metadata as md',
  'def ver(name):',
  '    try:',
  '        return md.version(name)',
  '    except Exception:',
  '        return None',
  'out = {"python": platform.python_version(), "torch": None, "cuda": False, "cuda_version": None, "devices": [],',
  '       "axolotl": ver("axolotl") if importlib.util.find_spec("axolotl") else None, "accelerate": ver("accelerate")}',
  'if importlib.util.find_spec("torch"):',
  '    import torch',
  '    out["torch"] = torch.__version__',
  '    out["cuda"] = bool(torch.cuda.is_available())',
  '    out["cuda_version"] = torch.version.cuda',
  '    out["devices"] = [torch.cuda.get_device_name(i) for i in range(torch.cuda.device_count())] if out["cuda"] else []',
  'print(json.dumps(out))'
].join('\n')

// The probe's last output line as an object, or null when it printed something else
const parseProbe = (stdout) => {
  const line = stdout.trim().split('\n').pop() || ''
  try {
    const value = JSON.parse(line)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

const localReason = ({ platform, python, torch, axolotl, accelerate, axolotlCli }) => {
  if (!python.found) return 'Python 3 was not found on this machine. Install Python, PyTorch with CUDA and Axolotl to train here, or export the dataset and train elsewhere.'
  if (!torch.version) return 'PyTorch is not installed for this Python. Install PyTorch with CUDA and Axolotl to train here, or export the dataset and train elsewhere.'
  if (!torch.cuda) {
    return platform === 'darwin'
      ? 'This Mac has no CUDA GPU. QLoRA training with Axolotl needs an NVIDIA GPU with CUDA, so this machine can only export datasets: train on a CUDA machine or a remote runner.'
      : 'PyTorch reports no CUDA GPU. QLoRA training with Axolotl needs an NVIDIA GPU with CUDA; export the dataset and train elsewhere, or use a remote runner.'
  }
  if (!axolotlCli && !(axolotl && accelerate)) return 'Axolotl is not installed (neither the axolotl command nor the axolotl and accelerate Python packages). Install it to train here, or export the dataset.'
  return null
}

// What this machine can do: local training needs Python, PyTorch with CUDA and Axolotl; the ssh runner needs ssh
// and scp; "Register with Ollama" needs the ollama command. fakeTrainer (the test seam) skips the Python probe.
async function detectEnvironment ({ run, which: has = which, platform = process.platform, fakeTrainer = null }) {
  const ssh = { available: platform !== 'win32' && has('ssh') && has('scp') }
  const ollama = { cli: has('ollama') }
  if (fakeTrainer) {
    return { platform, python: { found: false }, torch: { version: null, cuda: false, devices: [] }, axolotl: { version: null, cli: false }, accelerate: { version: null }, local: { ready: true, fake: true, axolotlCli: false, reason: null }, ssh, ollama, checkedAt: new Date().toISOString() }
  }
  const probe = await run('python3', ['-c', PROBE], { timeout: 30000 })
  const info = probe.ok ? parseProbe(probe.stdout) : null
  const python = { found: Boolean(info), version: info?.python || null }
  const torch = { version: info?.torch || null, cuda: info?.cuda === true, cudaVersion: info?.cuda_version || null, devices: Array.isArray(info?.devices) ? info.devices.map(String) : [] }
  const axolotlCli = has('axolotl')
  const accelerateCli = has('accelerate')
  const reason = localReason({ platform, python, torch, axolotl: info?.axolotl, accelerate: info?.accelerate || accelerateCli, axolotlCli })
  return {
    platform,
    python,
    torch,
    axolotl: { version: info?.axolotl || null, cli: axolotlCli },
    accelerate: { version: info?.accelerate || null, cli: accelerateCli },
    local: { ready: !reason, fake: false, axolotlCli, reason },
    ssh,
    ollama,
    checkedAt: new Date().toISOString()
  }
}

module.exports = {
  createRunner,
  which,
  checkHostAlias,
  checkRemoteDir,
  checkJobId,
  checkOllamaName,
  checkOllamaBase,
  checkLocalPath,
  parseSshHosts,
  localTrainCommand,
  remoteCommands,
  ollamaCreateCommand,
  detectEnvironment
}
