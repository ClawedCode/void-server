// Tailscale HTTPS (server/services/tailscale-service.js): CLI lookup, status states, the serve syntax
// picked from `tailscale serve --help`, and enable/disable, all through an injected command runner.
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  createTailscaleService,
  findTailscaleCli,
  pickServeSyntax,
  serveArgs,
  proxyPort,
  readServeState,
  MAC_APP_CLI
} = require('../../server/services/tailscale-service')

const CLI = '/usr/local/bin/tailscale'
const PORT = 4455
const DNS = 'void-box.tail1234.ts.net'

// Recorded help texts, trimmed: the current CLI (background mode, --https flag) and the older
// positional "https:<port> <mount-point> <source>" form.
const HELP_CURRENT = `USAGE
  tailscale serve <target>
  tailscale serve status [--json]
  tailscale serve reset

Tailscale Serve enables you to share a local server securely within your tailnet.

EXAMPLES
  - Expose an HTTP server running at 127.0.0.1:3000 in the foreground:
    $ tailscale serve 3000

  - Expose an HTTP server running at 127.0.0.1:3000 in the background:
    $ tailscale serve --bg 3000

SUBCOMMANDS
  status  View current serve configuration
  reset   Reset current serve config

FLAGS
  --bg, --bg=false
    	Run the command as a background process (default false)
  --http uint
    	Expose an HTTP server at the specified port
  --https uint
    	Expose an HTTPS server at the specified port (default mode)
  --set-path string
    	Appends the specified path to the base URL for accessing the underlying service
  --tcp uint
    	Expose a TCP forwarder to forward raw TCP packets at the specified port
`
const HELP_LEGACY = `USAGE
  serve https:<port> <mount-point> <source> [off]
  serve tcp:<port> tcp://localhost:<local-port> [off]
  serve tls-terminated-tcp:<port> tcp://localhost:<local-port> [off]
  serve status [--json]
  serve reset

*** BETA; all of this is subject to change ***

The 'tailscale serve' set of commands allows you to serve
content and local servers from your Tailscale node to
your tailnet.
`
const HELP_UNKNOWN = 'USAGE\n  tailscale serve something-new\n'

const statusJson = ({ backend = 'Running', certDomains = [DNS] } = {}) => JSON.stringify({
  Version: '1.106.4',
  BackendState: backend,
  Self: { DNSName: `${DNS}.`, HostName: 'void-box', TailscaleIPs: ['100.101.102.103'], PublicKey: 'nodekey:abc' },
  CurrentTailnet: { Name: 'someone@example.com', MagicDNSSuffix: 'tail1234.ts.net', MagicDNSEnabled: true },
  MagicDNSSuffix: 'tail1234.ts.net',
  ...(certDomains && { CertDomains: certDomains })
})

const serveJson = (target, { funnel = false } = {}) => JSON.stringify(target === null ? {} : {
  TCP: { 443: { HTTPS: true } },
  Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: target } } } },
  ...(funnel && { AllowFunnel: { [`${DNS}:443`]: true } })
})

const ok = (stdout, stderr = '') => ({ code: 0, stdout, stderr, timedOut: false, missing: false })
const failed = (stderr, code = 1) => ({ code, stdout: '', stderr, timedOut: false, missing: false })
const TIMED_OUT = { code: null, stdout: '', stderr: '', timedOut: true, missing: false }

// A runner that answers by argument string and records every call. serve changes the served state.
const fakeRunner = (overrides = {}, { serving = null, help = HELP_CURRENT, onServe } = {}) => {
  const state = { serving }
  const calls = []
  const answers = {
    version: () => ok('1.106.4\n  tailscale commit: abc\n'),
    'status --json': () => ok(statusJson()),
    'serve status --json': () => ok(state.serving ? serveJson(state.serving) : '{}\n'),
    'serve --help': () => ok('', help),
    ...overrides
  }
  const run = async (file, args, opts) => {
    calls.push({ file, args, timeoutMs: opts?.timeoutMs })
    const key = args.join(' ')
    if (answers[key]) return answers[key]()
    if (args[0] === 'serve') {
      const result = onServe ? onServe(args, state) : null
      if (result) return result
      state.serving = args.includes('off') ? null : `http://127.0.0.1:${PORT}`
      return ok('')
    }
    throw new Error(`unexpected command: ${key}`)
  }
  return { run, calls, state }
}

const service = (runner, extra = {}) => createTailscaleService({
  run: runner.run,
  findCli: () => CLI,
  port: () => PORT,
  ...extra
})

test('findTailscaleCli prefers the macOS app bundle, then PATH, then known install directories', () => {
  const has = (...files) => (file) => files.includes(file)
  assert.equal(findTailscaleCli({ platform: 'darwin', pathEnv: '/usr/bin:/usr/local/bin', exists: has(MAC_APP_CLI, '/usr/local/bin/tailscale') }), MAC_APP_CLI)
  assert.equal(findTailscaleCli({ platform: 'darwin', pathEnv: '/usr/bin:/opt/tools', exists: has('/opt/tools/tailscale') }), '/opt/tools/tailscale')
  assert.equal(findTailscaleCli({ platform: 'darwin', pathEnv: '', exists: has('/opt/homebrew/bin/tailscale') }), '/opt/homebrew/bin/tailscale')
  assert.equal(findTailscaleCli({ platform: 'linux', pathEnv: '/usr/bin', exists: has(MAC_APP_CLI, '/usr/bin/tailscale') }), '/usr/bin/tailscale')
  assert.equal(findTailscaleCli({ platform: 'linux', pathEnv: '/usr/bin:/bin', exists: has() }), null)
  // Relative PATH entries are never searched (a working-directory binary must not be picked up)
  assert.equal(findTailscaleCli({ platform: 'linux', pathEnv: '.:bin', exists: (file) => !file.startsWith('/') }), null)
})

test('pickServeSyntax reads the recorded help texts', () => {
  assert.equal(pickServeSyntax(HELP_CURRENT), 'current')
  assert.equal(pickServeSyntax(HELP_LEGACY), 'legacy')
  assert.equal(pickServeSyntax(HELP_UNKNOWN), null)
  assert.equal(pickServeSyntax(''), null)
})

test('serveArgs builds argument arrays for both syntaxes, HTTPS on 443 only, never funnel', () => {
  assert.deepEqual(serveArgs('current', 'enable', 4401), ['serve', '--bg', '--https=443', 'http://127.0.0.1:4401'])
  assert.deepEqual(serveArgs('current', 'disable', 4401), ['serve', '--https=443', 'off'])
  assert.deepEqual(serveArgs('legacy', 'enable', 4401), ['serve', 'https:443', '/', 'http://127.0.0.1:4401'])
  assert.deepEqual(serveArgs('legacy', 'disable', 4401), ['serve', 'https:443', '/', 'http://127.0.0.1:4401', 'off'])
  assert.throws(() => serveArgs('current', 'enable', 'x'), /port/)
  assert.throws(() => serveArgs('nope', 'enable', 4401), /syntax/)
  for (const syntax of ['current', 'legacy']) {
    for (const action of ['enable', 'disable']) assert.ok(!serveArgs(syntax, action, 1).some(a => /funnel/i.test(a)))
  }
})

test('proxyPort recognizes loopback proxy targets only', () => {
  assert.equal(proxyPort('http://127.0.0.1:4401'), 4401)
  assert.equal(proxyPort('http://localhost:4401/'), 4401)
  assert.equal(proxyPort('https+insecure://localhost:8443'), 8443)
  assert.equal(proxyPort('127.0.0.1:4401'), 4401)
  assert.equal(proxyPort('http://[::1]:4401'), 4401)
  assert.equal(proxyPort('http://192.168.1.5:4401'), null)
  assert.equal(proxyPort(undefined), null)
})

test('readServeState finds our handler, another handler, and funnel', () => {
  assert.deepEqual(readServeState({}, DNS, PORT), { serving: false, otherTarget: null, funnel: false })
  assert.deepEqual(readServeState(JSON.parse(serveJson(`http://127.0.0.1:${PORT}`)), DNS, PORT), { serving: true, otherTarget: null, funnel: false })
  assert.deepEqual(readServeState(JSON.parse(serveJson(`http://localhost:${PORT}`, { funnel: true })), DNS, PORT), { serving: true, otherTarget: null, funnel: true })
  assert.deepEqual(readServeState(JSON.parse(serveJson('http://127.0.0.1:3000')), DNS, PORT), { serving: false, otherTarget: 'http://127.0.0.1:3000', funnel: false })
  // A foreground session counts too
  const foreground = { Foreground: { abc: JSON.parse(serveJson(`http://127.0.0.1:${PORT}`)) } }
  assert.equal(readServeState(foreground, DNS, PORT).serving, true)
  // Static file and text handlers are someone else's
  const files = { Web: { [`${DNS}:443`]: { Handlers: { '/': { Path: '/srv/www' } } } } }
  assert.equal(readServeState(files, DNS, PORT).otherTarget, 'files at /srv/www')
})

test('status: the CLI is missing', async () => {
  const s = await createTailscaleService({ run: () => assert.fail('nothing runs'), findCli: () => null, port: () => PORT }).status()
  assert.equal(s.state, 'missing')
  assert.match(s.message, /not installed/)
  assert.match(s.nextStep, /tailscale\.com\/download/)
  assert.match(s.nextStep, /does not install/)
})

test('status: tailscaled is not running', async () => {
  const runner = fakeRunner({ 'status --json': () => failed('failed to connect to local tailscaled; it doesn\'t appear to be running\n') })
  const s = await service(runner).status()
  assert.equal(s.state, 'stopped')
  assert.match(s.message, /not running/)
  assert.match(s.detail, /failed to connect to local tailscaled/)
})

test('status: logged out, stopped and waiting for approval', async () => {
  const cases = [['NeedsLogin', 'logged-out', /logged out/i], ['Stopped', 'turned-off', /turned off/i], ['NeedsMachineAuth', 'needs-approval', /approv/i]]
  for (const [backend, state, pattern] of cases) {
    const s = await service(fakeRunner({ 'status --json': () => ok(statusJson({ backend })) })).status()
    assert.equal(s.state, state, backend)
    assert.match(s.message, pattern)
    assert.ok(s.nextStep)
    assert.equal(s.url, null)
  }
})

test('status: HTTPS certificates are not enabled for the tailnet', async () => {
  for (const certDomains of [null, []]) {
    const s = await service(fakeRunner({ 'status --json': () => ok(statusJson({ certDomains })) })).status()
    assert.equal(s.state, 'needs-https')
    assert.match(s.message, /HTTPS certificates are not enabled/)
    assert.match(s.nextStep, /admin console/)
    assert.equal(s.hostname, DNS)
  }
})

test('status: serve off, then on, with the https URL and the tailnet suffix (never the account name)', async () => {
  const off = await service(fakeRunner()).status()
  assert.equal(off.state, 'off')
  assert.equal(off.url, null)
  assert.equal(off.hostname, DNS)
  assert.equal(off.tailnet, 'tail1234.ts.net')
  assert.equal(off.version, '1.106.4')
  assert.equal(off.port, PORT)

  const on = await service(fakeRunner({}, { serving: `http://127.0.0.1:${PORT}` })).status()
  assert.equal(on.state, 'on')
  assert.equal(on.url, `https://${DNS}`)
  assert.equal(on.funnel, false)
  const text = JSON.stringify(on)
  assert.doesNotMatch(text, /someone@example\.com|nodekey|100\.101\.102\.103/)
})

test('status: another target already uses HTTPS 443', async () => {
  const s = await service(fakeRunner({}, { serving: 'http://127.0.0.1:3000' })).status()
  assert.equal(s.state, 'conflict')
  assert.match(s.message, /http:\/\/127\.0\.0\.1:3000/)
})

test('status: funnel on is reported', async () => {
  const runner = fakeRunner({ 'serve status --json': () => ok(serveJson(`http://127.0.0.1:${PORT}`, { funnel: true })) })
  const s = await service(runner).status()
  assert.equal(s.state, 'on')
  assert.equal(s.funnel, true)
})

test('status: a command timeout says so', async () => {
  const s1 = await service(fakeRunner({ 'status --json': () => TIMED_OUT })).status()
  assert.equal(s1.state, 'timeout')
  assert.match(s1.message, /did not answer/)
  const s2 = await service(fakeRunner({ 'serve status --json': () => TIMED_OUT })).status()
  assert.equal(s2.state, 'timeout')
})

test('status: every command has a timeout and runs the found CLI', async () => {
  const runner = fakeRunner()
  await service(runner).status()
  assert.ok(runner.calls.length >= 2)
  for (const call of runner.calls) {
    assert.equal(call.file, CLI)
    assert.ok(call.timeoutMs > 0 && call.timeoutMs <= 30000)
  }
})

test('status: unparseable output is an error, not a crash', async () => {
  const s = await service(fakeRunner({ 'status --json': () => ok('not json') })).status()
  assert.equal(s.state, 'error')
  const s2 = await service(fakeRunner({ 'serve status --json': () => ok('{oops') })).status()
  assert.equal(s2.state, 'error')
})

test('enable runs the current syntax and returns the on state', async () => {
  const runner = fakeRunner()
  const s = await service(runner).enable()
  assert.equal(s.state, 'on')
  assert.equal(s.url, `https://${DNS}`)
  const serveCall = runner.calls.find(c => c.args.includes('--bg'))
  assert.deepEqual(serveCall.args, ['serve', '--bg', '--https=443', `http://127.0.0.1:${PORT}`])
})

test('enable uses the legacy syntax when the help text says so', async () => {
  const runner = fakeRunner({}, { help: HELP_LEGACY })
  assert.equal((await service(runner).enable()).state, 'on')
  assert.ok(runner.calls.some(c => c.args.join(' ') === `serve https:443 / http://127.0.0.1:${PORT}`))
})

test('enable refuses an unknown serve syntax without running serve', async () => {
  const runner = fakeRunner({}, { help: HELP_UNKNOWN })
  await assert.rejects(service(runner).enable(), (err) => err.status === 409 && /update Tailscale/i.test(err.message))
  assert.ok(!runner.calls.some(c => c.args[0] === 'serve' && !['status', '--help'].includes(c.args[1])))
})

test('enable refuses when HTTPS is not enabled, logged out, missing or another target is served', async () => {
  const refuse = async (runner, pattern, extra) => {
    await assert.rejects(service(runner, extra).enable(), (err) => err.status === 409 && pattern.test(err.message))
    assert.ok(!runner.calls.some(c => c.args.includes('--bg')), 'serve never ran')
  }
  await refuse(fakeRunner({ 'status --json': () => ok(statusJson({ certDomains: [] })) }), /HTTPS certificates/)
  await refuse(fakeRunner({ 'status --json': () => ok(statusJson({ backend: 'NeedsLogin' })) }), /logged out/)
  await refuse(fakeRunner({}, { serving: 'http://127.0.0.1:3000' }), /already/)
  await refuse(fakeRunner(), /not installed/, { findCli: () => null })
})

test('enable is a no-op when already on', async () => {
  const runner = fakeRunner({}, { serving: `http://127.0.0.1:${PORT}` })
  const s = await service(runner).enable()
  assert.equal(s.state, 'on')
  assert.equal(s.changed, false)
  assert.ok(!runner.calls.some(c => c.args.includes('--bg')))
})

test('enable reports a serve timeout with the HTTPS hint', async () => {
  const runner = fakeRunner({}, { onServe: () => TIMED_OUT })
  await assert.rejects(service(runner).enable(), (err) => err.status === 504 && /did not finish/.test(err.message) && /HTTPS/.test(err.message))
})

test('enable reports a failing serve command with its first error line, scrubbed', async () => {
  const runner = fakeRunner({}, { onServe: () => failed('error: Access denied: serve config denied\nmore\n') })
  await assert.rejects(service(runner).enable(), (err) => err.status === 502 && /Access denied: serve config denied/.test(err.message) && !/more/.test(err.message))
})

test('enable that exits 0 but leaves serve off is an error', async () => {
  const runner = fakeRunner({}, { onServe: () => ok('') })
  await assert.rejects(service(runner).enable(), (err) => err.status === 502 && /still off/.test(err.message))
})

test('disable turns our handler off and leaves other targets alone', async () => {
  const runner = fakeRunner({}, { serving: `http://127.0.0.1:${PORT}` })
  const s = await service(runner).disable()
  assert.equal(s.state, 'off')
  assert.ok(runner.calls.some(c => c.args.join(' ') === 'serve --https=443 off'))

  const other = fakeRunner({}, { serving: 'http://127.0.0.1:3000' })
  await assert.rejects(service(other).disable(), (err) => err.status === 409)
  assert.equal(other.state.serving, 'http://127.0.0.1:3000')

  const already = fakeRunner()
  const same = await service(already).disable()
  assert.equal(same.state, 'off')
  assert.equal(same.changed, false)
})

test('enable and disable never run at the same time', async () => {
  let active = 0
  let maxActive = 0
  const runner = fakeRunner({}, {
    onServe: (args, state) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      state.serving = args.includes('off') ? null : `http://127.0.0.1:${PORT}`
      return new Promise(resolve => setImmediate(() => { active -= 1; resolve(ok('')) }))
    }
  })
  const svc = service(runner)
  await Promise.all([svc.enable(), svc.disable(), svc.enable()])
  assert.equal(maxActive, 1)
})

test('VOID_TAILSCALE_FAKE seam: off unless set, and each scenario drives the real service', async () => {
  const { tailscaleTestSeam, createFakeTailscale, SCENARIOS } = require('../../server/services/tailscale-fake')
  assert.deepEqual(tailscaleTestSeam(() => PORT, {}), {})
  assert.throws(() => createFakeTailscale('bogus'), /VOID_TAILSCALE_FAKE/)
  const expected = { missing: 'missing', stopped: 'stopped', 'logged-out': 'logged-out', 'needs-https': 'needs-https', off: 'off', on: 'on', conflict: 'conflict', timeout: 'timeout' }
  assert.deepEqual(SCENARIOS, Object.keys(expected))
  for (const scenario of SCENARIOS) {
    const svc = createTailscaleService({ ...createFakeTailscale(scenario, () => PORT), port: () => PORT })
    assert.equal((await svc.status()).state, expected[scenario], scenario)
  }
  const svc = createTailscaleService({ ...createFakeTailscale('off', () => PORT), port: () => PORT })
  assert.equal((await svc.enable()).state, 'on')
  assert.equal((await svc.disable()).state, 'off')
})
