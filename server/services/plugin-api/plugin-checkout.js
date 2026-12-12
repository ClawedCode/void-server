// The "checkout" capability: the directory void-server runs from, and the owner's CLI harness presets run in it.
//
// runAgent runs a preset through the shared harness runner (ai/run-harness.js) with the catalog's own arguments, so
// a harness keeps the restrictions chat gives it (tools off, read-only sandbox or plan mode); only the working
// directory changes. Built-in (HTTP) presets have no CLI and are not offered, and neither is a harness whose
// invocation would carry a permission-bypass flag. The prompt passes the same outbound scrub as every AI call.
const path = require('path')
const { HttpError } = require('../../lib/http-error')
const { isSafeId } = require('../../lib/safe-path')
const { scrubForModel } = require('../../lib/scrub')
const { harnessById } = require('../ai/harnesses')
const { materialize } = require('../ai/materialize')
const { buildInvocation, runHarness: defaultRunHarness } = require('../ai/run-harness')

const MAX_PROMPT = 20000
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
const MIN_TIMEOUT_MS = 10 * 1000
const MAX_TIMEOUT_MS = 60 * 60 * 1000
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024

const BYPASS_REASON = 'This harness can only run unattended with a permission-bypass flag, which is never passed here'
const NO_CLI_REASON = 'Built-in presets call a model API directly; there is no CLI to run in the checkout'

// The install directory, or VOID_TEST_CHECKOUT_DIR (tests only: a temp git repository, so a test server never
// touches the real checkout).
const checkoutRoot = (env = process.env) =>
  env.VOID_TEST_CHECKOUT_DIR ? path.resolve(env.VOID_TEST_CHECKOUT_DIR) : path.resolve(__dirname, '../../..')

// buildInvocation throws on a forbidden argument; that is the answer here, not a failure
const invocationError = (build) => {
  try {
    build()
    return null
  } catch (err) {
    return err
  }
}

function createPluginCheckout ({
  root = checkoutRoot(),
  getConfig = () => require('../ai/config-store').getConfig(),
  getReadiness = (id) => require('../ai-provider').getReadiness(id),
  runHarness = defaultRunHarness,
  harnessLookup = harnessById
} = {}) {
  // Why a stored preset cannot run in the checkout, or null when it can
  const notOffered = (preset, runtimes) => {
    const harness = harnessLookup(preset.harness)
    if (!harness) return `Unknown harness: ${preset.harness}`
    if (!harness.command) return NO_CLI_REASON
    if (preset.enabled === false) return 'The preset is disabled'
    const m = materialize(preset, { runtimes, harnessById: harnessLookup })
    if (!m.ok) return m.code === 'UNSAFE_ARGS' ? BYPASS_REASON : m.error
    const err = invocationError(() => buildInvocation(preset, m.resolved, 'probe', 'medium', { harnessLookup }))
    if (err) return /forbidden argument/.test(err.message) ? BYPASS_REASON : err.message
    return null
  }

  const describe = (id, preset, runtimes) => {
    const reason = notOffered(preset, runtimes)
    const harness = harnessLookup(preset.harness)
    return { id, name: preset.name || id, harness: preset.harness, harnessLabel: harness?.label || String(preset.harness), offered: !reason, reason }
  }

  // Every stored preset, offered ones first. Never the API key or the endpoint.
  const agents = () => {
    const { presets = {}, runtimes = {} } = getConfig()
    return Object.entries(presets)
      .map(([id, preset]) => describe(id, preset, runtimes))
      .sort((a, b) => Number(b.offered) - Number(a.offered))
  }

  // { success, exitCode, errorCode, error, content, durationMs, model }; bad input is a 400, an unknown preset a
  // 404, one that is not offered or not ready a 409. The run itself never throws: its failure is in the result.
  const runAgent = async ({ preset: id, prompt, signal, onOutput, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) => {
    if (!isSafeId(id)) throw new HttpError(400, 'preset must be a preset id')
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT || prompt.includes('\0')) {
      throw new HttpError(400, `prompt must be text of 1 to ${MAX_PROMPT} characters`)
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
      throw new HttpError(400, `timeoutMs must be between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}`)
    }
    const { presets = {}, runtimes = {} } = getConfig()
    if (!Object.hasOwn(presets, id)) throw new HttpError(404, `Preset "${id}" not found`)
    const preset = presets[id]
    const reason = notOffered(preset, runtimes)
    if (reason) throw new HttpError(409, reason)
    const readiness = await getReadiness(id)
    if (!readiness?.ready) throw new HttpError(409, `Preset "${id}" is not ready: ${readiness?.reason || 'unknown reason'}`)

    const result = await runHarness(preset, scrubForModel(prompt), {
      cwd: root, signal, onOutput, timeoutMs, runtimes, maxOutputBytes: MAX_OUTPUT_BYTES
    })
    return {
      success: result.success === true,
      exitCode: Number.isInteger(result.exitCode) ? result.exitCode : null,
      errorCode: result.errorCode || null,
      error: result.error || null,
      content: result.content || '',
      durationMs: result.duration ?? null,
      model: result.model || null
    }
  }

  return { root, isTestCheckout: Boolean(process.env.VOID_TEST_CHECKOUT_DIR), agents, runAgent }
}

module.exports = { createPluginCheckout, checkoutRoot, BYPASS_REASON }
