// Aggregate health report (GET /api/system/health). Every subsystem probe runs concurrently with
// its own timeout, so one slow or hung service cannot hold up the rest. A probe resolves
// { status: 'ok' | 'warn' | 'fail', message, hint?, details? }; a throw or timeout becomes 'fail'.
// Warnings are keyed by the probe id. A dismissal stores that id with a hash of the warning's
// message, so it stops applying as soon as the message changes. A probe tagged with a `feature`
// the owner turned off (Settings › Features) is not run: its row reports 'disabled', which never
// counts against the overall status.
const crypto = require('crypto')
const { readJson, updateJson } = require('../lib/atomic-json')
const { HttpError } = require('../lib/http-error')
const { coalesce } = require('../lib/coalesce')

const STATUSES = ['ok', 'warn', 'fail']
const RANK = { ok: 0, disabled: 0, warn: 1, fail: 2 }
const DEFAULT_TIMEOUT_MS = 3000
// Probe ids are short slugs; this also keeps names like __proto__ out of the dismissals map.
const ID_PATTERN = /^[a-z0-9][a-z0-9:.-]{0,63}$/

const messageHash = (message) => crypto.createHash('sha256').update(String(message)).digest('hex').slice(0, 16)

const failed = (message, hint) => ({ status: 'fail', message, hint })

const normalize = (result) => {
  if (!result || !STATUSES.includes(result.status)) {
    return failed(`Probe returned an invalid result: ${JSON.stringify(result?.status ?? result)}`, 'This is a bug in the probe; include it in an issue')
  }
  return result
}

const disabledRow = (probe) => ({
  id: probe.id,
  label: probe.label,
  status: 'disabled',
  message: `${probe.label} is turned off in Settings › Features`,
  hint: null,
  details: null,
  durationMs: 0
})

// Resolves the probe's result, or a fail when it throws or exceeds its timeout.
const runProbe = (probe, timeoutMs) => {
  const limit = probe.timeoutMs || timeoutMs
  const started = Date.now()
  let timer
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(failed(`No answer within ${limit} ms`, probe.timeoutHint || 'The service may be hung or overloaded; check its logs')), limit)
  })
  const result = Promise.resolve()
    .then(() => probe.run())
    .then(normalize, err => failed(err?.message || String(err), probe.errorHint || 'See the server log (npm run logs)'))
  return Promise.race([result, timeout]).then(outcome => {
    clearTimeout(timer)
    return {
      id: probe.id,
      label: probe.label,
      status: outcome.status,
      message: String(outcome.message ?? ''),
      hint: outcome.hint || null,
      details: outcome.details ?? null,
      durationMs: Date.now() - started
    }
  })
}

const isDismissed = (subsystem, dismissals) => {
  if (subsystem.status !== 'warn') return false
  const entry = dismissals[subsystem.id]
  return !!entry && entry.hash === messageHash(subsystem.message)
}

const overallStatus = (subsystems) => subsystems
  .filter(s => !s.dismissed)
  .reduce((worst, s) => (RANK[s.status] > RANK[worst] ? s.status : worst), 'ok')

const assertId = (id) => {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new HttpError(400, 'Invalid warning id')
  return id
}

/**
 * @param {object} options
 * @param {Array<{id, label, run, timeoutMs?, timeoutHint?, errorHint?}>} options.probes
 * @param {string} options.dismissedFile data/health/dismissed.json
 * @param {Function} options.getVersion () => { version, commit, shortCommit, branch }
 * @param {Array|Function} [options.publicRoutes] public (non-owner) API routes, for display (a function is read per report)
 * @param {number} [options.timeoutMs] default per-probe timeout
 * @param {{ isEnabled: Function }} [options.features] feature registry; probes may name a `feature`
 */
const createHealthService = ({ probes, dismissedFile, getVersion, publicRoutes = [], timeoutMs = DEFAULT_TIMEOUT_MS, features = null }) => {
  const isOff = (probe) => Boolean(probe.feature && features && !features.isEnabled(probe.feature))

  let lastRun = null // { checkedAt, durationMs, results } from the latest check

  // Dismissals, or an error the report shows (a corrupt file is left on disk for the owner).
  const loadDismissals = () => readJson(dismissedFile, {}).then(
    value => ({ value: value && typeof value === 'object' ? value : {} }),
    err => ({ value: {}, error: `Could not read data/health/dismissed.json: ${err.message}` })
  )

  const buildReport = (run, dismissals) => {
    const subsystems = run.results.map(r => ({ ...r, dismissed: isDismissed(r, dismissals.value) }))
    return {
      status: overallStatus(subsystems),
      checkedAt: run.checkedAt,
      durationMs: run.durationMs,
      version: getVersion(),
      subsystems,
      publicRoutes: typeof publicRoutes === 'function' ? publicRoutes() : publicRoutes,
      ...(dismissals.error && { dismissalsError: dismissals.error })
    }
  }

  // Concurrent checks (several open tabs, a dismiss before the first check) share one probe run.
  const runProbes = coalesce(() => 'probes', async () => {
    const started = Date.now()
    const results = await Promise.all(probes.map(probe => (isOff(probe) ? disabledRow(probe) : runProbe(probe, timeoutMs))))
    lastRun = { checkedAt: new Date(started).toISOString(), durationMs: Date.now() - started, results }
    return lastRun
  })

  const check = async () => {
    const [run, dismissals] = await Promise.all([runProbes(), loadDismissals()])
    return buildReport(run, dismissals)
  }

  // Report from the latest results with the current dismissals (no probes re-run).
  const reportFromLast = async () => buildReport(lastRun, await loadDismissals())

  // Dismisses the warning the owner last saw; runs a check first when there is none.
  const dismiss = async (rawId) => {
    const id = assertId(rawId)
    if (!lastRun) await check()
    const warning = lastRun.results.find(r => r.id === id && r.status === 'warn')
    if (!warning) throw new HttpError(404, `No active warning with id ${id}`)
    await updateJson(dismissedFile, {}, current => ({
      ...current,
      [id]: { hash: messageHash(warning.message), dismissedAt: new Date().toISOString() }
    }))
    console.log(`🔕 Health warning dismissed: ${id}`)
    return reportFromLast()
  }

  const restore = async (rawId) => {
    const id = assertId(rawId)
    await updateJson(dismissedFile, {}, ({ [id]: _removed, ...rest }) => rest)
    console.log(`🔔 Health warning restored: ${id}`)
    return lastRun ? reportFromLast() : check()
  }

  return { check, dismiss, restore }
}

module.exports = { createHealthService, messageHash, DEFAULT_TIMEOUT_MS }
