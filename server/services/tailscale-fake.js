// Testing seam for browser checks of the Tailscale UI: with VOID_TAILSCALE_FAKE=<scenario> the server
// talks to this simulated CLI instead of the real one, so no network configuration is ever touched.
// Unset (the default), nothing here is used. The simulated answers follow the real CLI's JSON shapes,
// so the real parsing in tailscale-service.js is what gets exercised.
const SCENARIOS = ['missing', 'stopped', 'logged-out', 'needs-https', 'off', 'on', 'conflict', 'timeout']

const CLI = '/fake/tailscale'
const DNS = 'void-test.example-tailnet.ts.net'
const HELP = 'USAGE\n  tailscale serve <target>\n\nFLAGS\n  --bg, --bg=false\n  --https uint\n'

const ok = (stdout, stderr = '') => ({ code: 0, stdout, stderr, timedOut: false, missing: false })

const createFakeTailscale = (scenario, port = () => 4401) => {
  if (!SCENARIOS.includes(scenario)) throw new Error(`VOID_TAILSCALE_FAKE must be one of ${SCENARIOS.join(', ')}`)
  let served = scenario === 'on' ? 'self' : scenario === 'conflict' ? 'http://127.0.0.1:3000' : null

  const statusJson = () => JSON.stringify({
    BackendState: scenario === 'logged-out' ? 'NeedsLogin' : 'Running',
    Self: { DNSName: `${DNS}.` },
    CurrentTailnet: { MagicDNSSuffix: 'example-tailnet.ts.net' },
    CertDomains: scenario === 'needs-https' ? [] : [DNS]
  })

  const serveJson = () => {
    if (!served) return '{}'
    const target = served === 'self' ? `http://127.0.0.1:${port()}` : served
    return JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: target } } } } })
  }

  const run = async (file, args) => {
    const key = args.join(' ')
    if (scenario === 'timeout' && key === 'status --json') return { code: null, stdout: '', stderr: '', timedOut: true, missing: false }
    if (scenario === 'stopped' && key === 'status --json') return { code: 1, stdout: '', stderr: 'failed to connect to local tailscaled; it doesn\'t appear to be running\n', timedOut: false, missing: false }
    if (key === 'version') return ok('1.0.0-fake\n')
    if (key === 'status --json') return ok(statusJson())
    if (key === 'serve status --json') return ok(serveJson())
    if (key === 'serve --help') return ok('', HELP)
    if (args[0] === 'serve') {
      served = args.includes('off') ? null : 'self'
      return ok('')
    }
    return { code: 1, stdout: '', stderr: `unknown command: ${key}`, timedOut: false, missing: false }
  }

  return { run, findCli: () => (scenario === 'missing' ? null : CLI) }
}

// The overrides for createTailscaleService: {} unless VOID_TAILSCALE_FAKE names a scenario.
const tailscaleTestSeam = (port, env = process.env) => {
  if (!env.VOID_TAILSCALE_FAKE) return {}
  console.log(`⚠️ VOID_TAILSCALE_FAKE=${env.VOID_TAILSCALE_FAKE}: Tailscale is simulated (testing only)`)
  return createFakeTailscale(env.VOID_TAILSCALE_FAKE, port)
}

module.exports = { createFakeTailscale, tailscaleTestSeam, SCENARIOS }
