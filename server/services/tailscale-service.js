// Tailscale HTTPS for this server: read the CLI's state and switch `tailscale serve` (HTTPS on port 443 of
// this machine's tailnet name, proxied to the server's port) on and off. Funnel (public internet) is never
// offered. Nothing here installs Tailscale or changes anything until enable() or disable() is called.
//
// Every command runs through `run(file, args, { timeoutMs })`: execFile with an argument array, no shell,
// and a timeout. The runner never rejects; it resolves { code, stdout, stderr, timedOut, missing }.
// Tests (and VOID_TAILSCALE_FAKE, see tailscale-fake.js) inject their own runner and CLI lookup.
const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const { HttpError } = require('../lib/http-error')
const { scrub } = require('../lib/scrub')
const { withLock } = require('../lib/atomic-json')
const { coalesce } = require('../lib/coalesce')
const { parseJson: httpParseJson } = require('../lib/http-client')

const MAC_APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
// Checked after PATH: a server started by PM2 or launchd may run with a short PATH
const FALLBACK_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/usr/sbin']
const READ_TIMEOUT_MS = 5000
const SERVE_TIMEOUT_MS = 20000
const MAX_OUTPUT = 4 * 1024 * 1024
const HTTPS_PORT = 443
const DNS_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i

const defaultRun = (file, args, { timeoutMs }) => new Promise(resolve => {
  execFile(file, args, { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: MAX_OUTPUT, windowsHide: true, shell: false }, (error, stdout, stderr) => {
    resolve({
      code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
      stdout: String(stdout ?? ''),
      stderr: String(stderr ?? ''),
      timedOut: Boolean(error?.killed),
      missing: error?.code === 'ENOENT'
    })
  })
})

const isExecutableFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true

// The CLI path: the macOS app bundle (its binary is the CLI too), then PATH, then the usual install
// directories. Relative PATH entries are skipped so a binary in the working directory is never run.
const findTailscaleCli = ({ platform = process.platform, pathEnv = process.env.PATH, exists = isExecutableFile } = {}) => {
  const name = platform === 'win32' ? 'tailscale.exe' : 'tailscale'
  const dirs = String(pathEnv || '').split(path.delimiter).filter(dir => path.isAbsolute(dir))
  const candidates = [
    ...(platform === 'darwin' ? [MAC_APP_CLI] : []),
    ...dirs.map(dir => path.join(dir, name)),
    ...(platform === 'win32' ? [] : FALLBACK_DIRS.map(dir => path.join(dir, name)))
  ]
  return candidates.find(file => exists(file)) || null
}

// Which `tailscale serve` syntax this CLI speaks, from its help text:
//   current: `tailscale serve --bg --https=443 <target>` (flags, background mode)
//   legacy:  `tailscale serve https:443 <mount-point> <source> [off]` (positional)
// null when neither is recognized, so an unknown CLI is never sent a guessed command.
const pickServeSyntax = (helpText) => {
  const text = String(helpText || '')
  if (/(^|\s)--bg\b/.test(text) && /(^|\s)--https\b/.test(text)) return 'current'
  if (/serve https:<port> <mount-point> <source>/.test(text)) return 'legacy'
  return null
}

const serveArgs = (syntax, action, port) => {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid port: ${port}`)
  const target = `http://127.0.0.1:${port}`
  const off = action === 'disable'
  if (syntax === 'current') return off ? ['serve', `--https=${HTTPS_PORT}`, 'off'] : ['serve', '--bg', `--https=${HTTPS_PORT}`, target]
  if (syntax === 'legacy') return ['serve', `https:${HTTPS_PORT}`, '/', target, ...(off ? ['off'] : [])]
  throw new Error(`Unknown serve syntax: ${syntax}`)
}

// The local port a serve proxy target points at, or null when it is not a loopback target.
const proxyPort = (target) => {
  const match = /^(?:[a-z+]+:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})\/?$/i.exec(String(target ?? ''))
  return match ? Number(match[1]) : null
}

const describeHandler = (handler) => {
  if (handler.Proxy) return String(handler.Proxy)
  if (handler.Path) return `files at ${handler.Path}`
  return 'a text response'
}

// What `tailscale serve status --json` says about https://<dnsName>/ (background and foreground configs).
const readServeState = (config, dnsName, port) => {
  const key = `${dnsName}:${HTTPS_PORT}`
  const configs = [config, ...Object.values(config?.Foreground || {})]
  const handler = configs.map(c => c?.Web?.[key]?.Handlers?.['/']).find(Boolean)
  const serving = Boolean(handler) && proxyPort(handler.Proxy) === port
  return {
    serving,
    otherTarget: handler && !serving ? scrub(describeHandler(handler)).slice(0, 200) : null,
    funnel: serving && configs.some(c => c?.AllowFunnel?.[key] === true)
  }
}

const parseJson = (text) => {
  const trimmed = String(text || '').trim()
  if (!trimmed) return {}
  return httpParseJson(trimmed)?.value ?? null
}

const firstLine = (text) => scrub(String(text || '').trim().split('\n')[0] || '').slice(0, 200)

const STEP_RETRY = 'Check the Tailscale app, then refresh.'

// The answer for each state that stops before serve is read. Messages say what is wrong; nextStep what to do.
const STATES = {
  missing: {
    message: 'Tailscale is not installed on this machine.',
    nextStep: 'Install it from https://tailscale.com/download, sign in, then refresh. void-server does not install it for you.'
  },
  stopped: {
    message: 'Tailscale is installed but not running.',
    nextStep: 'Open the Tailscale app (or start tailscaled) and connect, then refresh.'
  },
  'turned-off': {
    message: 'Tailscale is turned off on this machine.',
    nextStep: 'Connect in the Tailscale app, or run `tailscale up`, then refresh.'
  },
  'logged-out': {
    message: 'Tailscale is logged out on this machine.',
    nextStep: 'Sign in from the Tailscale app, or run `tailscale up`, then refresh.'
  },
  'needs-approval': {
    message: 'This machine is waiting for approval in the Tailscale admin console.',
    nextStep: 'Approve it under Machines in the admin console (https://login.tailscale.com/admin/machines), then refresh.'
  },
  'needs-https': {
    message: 'HTTPS certificates are not enabled for this tailnet.',
    nextStep: 'In the Tailscale admin console open DNS (https://login.tailscale.com/admin/dns), turn on MagicDNS and HTTPS Certificates, then refresh.'
  },
  timeout: {
    message: 'The Tailscale CLI did not answer in time.',
    nextStep: STEP_RETRY
  },
  error: {
    message: 'The Tailscale CLI gave an answer void-server could not read.',
    nextStep: STEP_RETRY
  }
}

const BACKEND_STATES = { Stopped: 'turned-off', NeedsLogin: 'logged-out', NeedsMachineAuth: 'needs-approval' }

const createTailscaleService = ({
  run = defaultRun,
  findCli = () => findTailscaleCli(),
  port = () => Number(process.env.PORT) || 4401
} = {}) => {
  let syntaxCache = null // { cli, syntax }

  const answer = (state, extra = {}) => ({
    state,
    message: STATES[state]?.message ?? '',
    nextStep: STATES[state]?.nextStep ?? null,
    version: null,
    hostname: null,
    tailnet: null,
    url: null,
    port: port(),
    funnel: false,
    ...extra
  })

  const readStatus = async () => {
    const cli = findCli()
    if (!cli) return answer('missing')
    const [versionOut, statusOut] = await Promise.all([
      run(cli, ['version'], { timeoutMs: READ_TIMEOUT_MS }),
      run(cli, ['status', '--json'], { timeoutMs: READ_TIMEOUT_MS })
    ])
    const version = versionOut.code === 0 ? firstLine(versionOut.stdout) || null : null
    if (statusOut.missing) return answer('missing')
    if (statusOut.timedOut) return answer('timeout', { version })
    const st = parseJson(statusOut.stdout)
    if (statusOut.code !== 0 && !st?.BackendState) return answer('stopped', { version, detail: firstLine(statusOut.stderr || statusOut.stdout) })
    if (!st || typeof st !== 'object') return answer('error', { version })
    if (st.BackendState !== 'Running') {
      return answer(BACKEND_STATES[st.BackendState] || 'stopped', { version, detail: firstLine(st.BackendState) })
    }

    const dns = String(st.Self?.DNSName || '').replace(/\.$/, '').toLowerCase()
    const hostname = DNS_NAME.test(dns) ? dns : null
    const suffix = String(st.CurrentTailnet?.MagicDNSSuffix || st.MagicDNSSuffix || '')
    const base = { version, hostname, tailnet: DNS_NAME.test(suffix) ? suffix : null }
    const certDomains = Array.isArray(st.CertDomains) ? st.CertDomains.map(d => String(d).toLowerCase()) : []
    if (!hostname || !certDomains.includes(hostname)) return answer('needs-https', base)

    const serveOut = await run(cli, ['serve', 'status', '--json'], { timeoutMs: READ_TIMEOUT_MS })
    if (serveOut.timedOut) return answer('timeout', base)
    const config = serveOut.code === 0 ? parseJson(serveOut.stdout) : null
    if (!config || typeof config !== 'object') return answer('error', { ...base, detail: firstLine(serveOut.stderr) })

    const serve = readServeState(config, hostname, port())
    if (serve.otherTarget) {
      return answer('conflict', {
        ...base,
        message: `Tailscale already serves ${serve.otherTarget} at https://${hostname}/.`,
        nextStep: 'Turn that off first (`tailscale serve status` shows it), then refresh. void-server will not replace it.'
      })
    }
    if (serve.serving) {
      return answer('on', {
        ...base,
        url: `https://${hostname}`,
        funnel: serve.funnel,
        message: serve.funnel
          ? `HTTPS is on, and Tailscale Funnel also publishes https://${hostname} on the public internet.`
          : `HTTPS is on: devices on your tailnet can open https://${hostname}.`,
        nextStep: serve.funnel ? 'Turn Funnel off with `tailscale funnel` unless you mean to publish this server.' : null
      })
    }
    return answer('off', {
      ...base,
      message: `HTTPS is off. Turning it on serves this server at https://${hostname} to devices on your tailnet only.`,
      nextStep: null
    })
  }

  // The serve syntax of this CLI, read from its help once per CLI path.
  const serveSyntax = async (cli) => {
    if (syntaxCache?.cli === cli) return syntaxCache.syntax
    const help = await run(cli, ['serve', '--help'], { timeoutMs: READ_TIMEOUT_MS })
    const syntax = pickServeSyntax(`${help.stdout}\n${help.stderr}`)
    if (syntax) syntaxCache = { cli, syntax }
    return syntax
  }

  const refuse = (s) => new HttpError(409, [s.message, s.nextStep].filter(Boolean).join(' '))

  // One change at a time per process: the serve config is machine-wide.
  const change = (action) => withLock('tailscale-serve', async () => {
    const want = action === 'enable' ? 'on' : 'off'
    const before = await readStatus()
    if (before.state === want) return { ...before, changed: false }
    if (!['on', 'off'].includes(before.state)) throw refuse(before)

    const cli = findCli()
    const syntax = await serveSyntax(cli)
    if (!syntax) {
      throw new HttpError(409, 'This Tailscale version uses a `tailscale serve` syntax void-server does not recognize. Update Tailscale, then try again.')
    }
    const result = await run(cli, serveArgs(syntax, action, port()), { timeoutMs: SERVE_TIMEOUT_MS })
    const after = await readStatus()
    if (after.state === want) {
      console.log(`🔒 Tailscale HTTPS ${want}${after.url ? `: ${after.url}` : ''}`)
      return { ...after, changed: true }
    }
    if (result.timedOut) {
      throw new HttpError(504, `tailscale serve did not finish within ${SERVE_TIMEOUT_MS / 1000} s. The CLI waits when HTTPS is not enabled for the tailnet: check the admin console's DNS page, then try again.`)
    }
    if (result.code !== 0) {
      throw new HttpError(502, `tailscale serve failed: ${firstLine(result.stderr || result.stdout) || `exit code ${result.code}`}`)
    }
    throw new HttpError(502, `tailscale serve finished but HTTPS is still ${want === 'on' ? 'off' : 'on'}: ${after.message}`)
  })

  // Concurrent readers (the dashboard widget and the Settings card) share one run of the CLI.
  // enable/disable read fresh: a read already in flight may predate the change.
  const status = coalesce(() => 'status', readStatus)

  return { status, enable: () => change('enable'), disable: () => change('disable') }
}

module.exports = {
  createTailscaleService,
  findTailscaleCli,
  pickServeSyntax,
  serveArgs,
  proxyPort,
  readServeState,
  MAC_APP_CLI
}
