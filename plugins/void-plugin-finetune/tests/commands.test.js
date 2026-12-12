// Command construction and the command wrapper: every command is a file plus an argument array run without a
// shell; host aliases, remote paths and model names are validated, and injection attempts are refused.
const test = require('node:test')
const assert = require('node:assert/strict')
require('./support/core-lib')
const {
  createRunner, parseSshHosts, checkHostAlias, checkRemoteDir, checkOllamaName, checkOllamaBase,
  localTrainCommand, remoteCommands, ollamaCreateCommand, detectEnvironment
} = require('../server/commands')

const INJECTIONS = [
  '', '-oProxyCommand=sh', 'host;id', 'host && id', 'host|id', '$(id)', '`id`', 'host name', 'host\nid', "host'", 'host"',
  'a/b', '../x', 'x'.repeat(300)
]

test('the runner uses execFile with an argument array and never a shell', async () => {
  const calls = []
  const execFile = (file, args, options, cb) => { calls.push({ file, args, options }); cb(null, 'out', 'err') }
  const run = createRunner({ execFile })
  const result = await run('python3', ['-c', 'print(1)'], { timeout: 1234 })
  assert.deepEqual(result, { ok: true, code: 0, stdout: 'out', stderr: 'err', error: null })
  assert.equal(calls[0].file, 'python3')
  assert.deepEqual(calls[0].args, ['-c', 'print(1)'])
  assert.equal(calls[0].options.shell, false)
  assert.equal(calls[0].options.timeout, 1234)
  await assert.rejects(run('python3', '-c print(1)'), /argument array/)
  await assert.rejects(run('python3', ['ok', 42]), /argument array/)
  await assert.rejects(run('rm -rf /', []), /command/)
  // eslint-disable-next-line no-restricted-syntax -- the wrapper must refuse it
  await assert.rejects(run('python3', ['ok'], { shell: true }), /shell/)
})

test('the runner resolves failures with the exit code instead of throwing', async () => {
  const execFile = (file, args, options, cb) => cb(Object.assign(new Error('boom'), { code: 3 }), '', 'bad')
  const result = await createRunner({ execFile })('x', [])
  assert.equal(result.ok, false)
  assert.equal(result.code, 3)
  assert.equal(result.stderr, 'bad')
  const missing = await createRunner({ execFile: (f, a, o, cb) => cb(Object.assign(new Error('nope'), { code: 'ENOENT' }), '', '') })('x', [])
  assert.equal(missing.code, 'ENOENT')
})

test('host aliases must be plain ssh config names', () => {
  for (const ok of ['gpu-box', 'gpu.lan', 'trainer_1', 'A1']) assert.equal(checkHostAlias(ok), ok)
  for (const bad of INJECTIONS) assert.throws(() => checkHostAlias(bad), /host/i, JSON.stringify(bad))
  assert.throws(() => checkHostAlias(7), /host/i)
})

test('remote directories are relative or absolute paths of safe segments only', () => {
  for (const ok of ['void-finetune', 'work/void-finetune', '/srv/train', 'a_b/c.d']) assert.equal(checkRemoteDir(ok), ok)
  for (const bad of ['', '../up', 'a/../b', 'a//b', '-rf', 'a/-x', '.hidden', '~/x', 'a b', 'a;b', 'a$(id)', 'a\nb', 'x/', 'x'.repeat(250)]) {
    assert.throws(() => checkRemoteDir(bad), /remote/i, JSON.stringify(bad))
  }
})

test('ollama model names and bases are validated', () => {
  for (const ok of ['my-adapter', 'me/fern-helper:v1', 'llama3.2:3b']) assert.equal(checkOllamaName(ok), ok)
  for (const bad of ['', 'Has Space', '-x', 'a;b', 'a\nb', '../x', 'x:']) assert.throws(() => checkOllamaName(bad), /name/i, JSON.stringify(bad))
  assert.equal(checkOllamaBase('llama3.2:3b'), 'llama3.2:3b')
  assert.throws(() => checkOllamaBase('llama3\nADAPTER /etc'), /base/i)
})

test('ssh config hosts: explicit aliases only, no wildcards or negations', () => {
  const config = [
    'Host gpu-box',
    '  HostName 10.0.0.5',
    'Host *.internal other !nope',
    'host lower trainer',
    '# Host commented',
    'Match host foo',
    'Host bad;name',
    'Host gpu-box'
  ].join('\n')
  assert.deepEqual(parseSshHosts(config), ['gpu-box', 'other', 'lower', 'trainer'])
  assert.deepEqual(parseSshHosts(''), [])
})

test('local training runs the axolotl CLI, or accelerate with the axolotl module', () => {
  assert.deepEqual(localTrainCommand({ axolotlCli: true }, '/d/jobs/j/config.yml'), { file: 'axolotl', args: ['train', '/d/jobs/j/config.yml'] })
  assert.deepEqual(localTrainCommand({ axolotlCli: false }, '/d/c.yml'), { file: 'accelerate', args: ['launch', '-m', 'axolotl.cli.train', '/d/c.yml'] })
  assert.throws(() => localTrainCommand({ axolotlCli: true }, 'relative.yml'), /absolute/)
})

test('remote commands are argument arrays with -- before the host and only validated tokens', () => {
  const cmds = remoteCommands({ host: 'gpu-box', remoteDir: 'void-finetune', jobId: 'job-20260101-abc123' })
  const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '--', 'gpu-box']
  assert.deepEqual(cmds.mkdir, { file: 'ssh', args: [...ssh, 'mkdir', '-p', 'void-finetune/job-20260101-abc123'] })
  assert.deepEqual(cmds.train, { file: 'ssh', args: [...ssh, 'axolotl', 'train', 'void-finetune/job-20260101-abc123/config.yml'] })
  assert.deepEqual(cmds.cancel, { file: 'ssh', args: [...ssh, 'pkill', '-TERM', '-f', 'void-finetune/job-20260101-abc123/config.yml'] })
  assert.deepEqual(cmds.copy(['/data/ds/train.jsonl', '/data/jobs/j/config.yml']), {
    file: 'scp',
    args: ['-B', '-q', '-o', 'ConnectTimeout=15', '--', '/data/ds/train.jsonl', '/data/jobs/j/config.yml', 'gpu-box:void-finetune/job-20260101-abc123/']
  })
  assert.equal(cmds.remoteDir, 'void-finetune/job-20260101-abc123')
  assert.throws(() => cmds.copy(['relative.jsonl']), /absolute/)
  assert.throws(() => cmds.copy(['/data/a\nb']), /path/)
  for (const host of INJECTIONS) assert.throws(() => remoteCommands({ host, remoteDir: 'x', jobId: 'job-1' }), /host/i)
  assert.throws(() => remoteCommands({ host: 'h', remoteDir: 'x;id', jobId: 'job-1' }), /remote/i)
  assert.throws(() => remoteCommands({ host: 'h', remoteDir: 'x', jobId: '../j' }), /job/i)
})

test('ollama create is an argument array', () => {
  assert.deepEqual(ollamaCreateCommand('fern:v1', '/d/jobs/j/Modelfile'), { file: 'ollama', args: ['create', 'fern:v1', '-f', '/d/jobs/j/Modelfile'] })
  assert.throws(() => ollamaCreateCommand('bad name', '/d/M'), /name/i)
})

const fakeRun = (answers) => {
  const calls = []
  const run = async (file, args) => {
    calls.push([file, ...args])
    const answer = answers[file]
    if (typeof answer === 'function') return answer(args)
    return answer || { ok: false, code: 'ENOENT', stdout: '', stderr: '', error: new Error('missing') }
  }
  run.calls = calls
  return run
}

const torchProbe = (obj) => ({ ok: true, code: 0, stdout: `${JSON.stringify(obj)}\n`, stderr: '', error: null })

test('environment detection on a CUDA machine with the axolotl CLI is ready', async () => {
  const run = fakeRun({
    python3: torchProbe({ python: '3.11.9', torch: '2.4.0', cuda: true, cuda_version: '12.1', devices: ['NVIDIA A10G'], axolotl: '0.8.0', accelerate: '1.0.0' })
  })
  const which = (cmd) => ['axolotl', 'accelerate', 'ssh', 'scp', 'ollama'].includes(cmd)
  const env = await detectEnvironment({ run, which, platform: 'linux' })
  assert.equal(env.local.ready, true)
  assert.equal(env.local.axolotlCli, true)
  assert.equal(env.python.version, '3.11.9')
  assert.equal(env.torch.cuda, true)
  assert.deepEqual(env.torch.devices, ['NVIDIA A10G'])
  assert.equal(env.ssh.available, true)
  assert.equal(env.ollama.cli, true)
  assert.ok(run.calls.every(([file]) => typeof file === 'string'))
  assert.equal(run.calls[0][1], '-c', 'the probe is a fixed script passed as an argument')
})

test('macOS without CUDA says so plainly and offers export only', async () => {
  const run = fakeRun({ python3: torchProbe({ python: '3.12.1', torch: '2.5.0', cuda: false, cuda_version: null, devices: [], axolotl: null, accelerate: null }) })
  const env = await detectEnvironment({ run, which: () => false, platform: 'darwin' })
  assert.equal(env.local.ready, false)
  assert.match(env.local.reason, /no CUDA/i)
  assert.match(env.local.reason, /Mac/)
  assert.match(env.local.reason, /export/i)
})

test('missing python, missing torch and missing axolotl each give a reason', async () => {
  const none = await detectEnvironment({ run: fakeRun({}), which: () => false, platform: 'linux' })
  assert.equal(none.python.found, false)
  assert.match(none.local.reason, /Python/)
  const noTorch = await detectEnvironment({ run: fakeRun({ python3: torchProbe({ python: '3.11.0', torch: null, cuda: false, devices: [], axolotl: null, accelerate: null }) }), which: () => false, platform: 'linux' })
  assert.match(noTorch.local.reason, /PyTorch/)
  const noAxolotl = await detectEnvironment({ run: fakeRun({ python3: torchProbe({ python: '3.11.0', torch: '2.4.0', cuda: true, devices: ['GPU'], axolotl: null, accelerate: null }) }), which: () => false, platform: 'linux' })
  assert.match(noAxolotl.local.reason, /Axolotl/)
  assert.equal(noAxolotl.ssh.available, false)
})

test('the fake trainer seam reports a ready local target without probing', async () => {
  const run = fakeRun({})
  const env = await detectEnvironment({ run, which: () => false, platform: 'darwin', fakeTrainer: '/plugin/support/fake-axolotl.js' })
  assert.equal(env.local.ready, true)
  assert.equal(env.local.fake, true)
})
