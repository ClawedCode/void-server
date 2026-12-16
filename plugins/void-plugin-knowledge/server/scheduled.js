// Scheduled refresh, opt-in per source. The owner may ask for a source to be checked daily, weekly or monthly; it is
// off until they do. One scheduler job (`void-plugin-knowledge:refresh`, listed under Settings › Jobs, where it can be
// paused) wakes every hour and refreshes the sources that are due, one at a time, with a pause between them. Each
// refresh is the same append-only refresh as the button (ingest.refresh: same cleaning, same untrusted handling),
// audited the same way and marked `scheduled`.
//
// Bounds:
// - Only the intervals in INTERVALS, none shorter than a day. A source's next check is its last check plus the
//   interval plus a random delay of up to a tenth of the interval, so sources set at the same moment drift apart.
// - At most PER_RUN sources a run, PAUSE_MS apart, oldest due first: a run stays well inside the web capability's
//   60 fetches a minute; a rate-limited fetch (429) or a disconnected memory graph (503) ends the run without
//   counting against any source, which stays due for the next run.
// - A source whose scheduled refresh fails is tried again after twice the interval, then four times, and so on (at
//   most MAX_BACKOFF), and shows its last error; a successful refresh, manual or scheduled, clears both.
// - Archived sources are not checked. Refreshes run through the ingest lock, so no two refreshes ever overlap, and
//   the job itself never overlaps itself. When the plugin is disabled the job is removed (its run is signalled and
//   stops after the source in hand).
//
// The setting lives on the source in the ledger: refresh: { every, nextAt, failures?, lastError? }.
const { setTimeout: sleep } = require('timers/promises')

const DAY = 86_400_000
const INTERVALS = { daily: DAY, weekly: 7 * DAY, monthly: 30 * DAY }
const EVERY = Object.keys(INTERVALS)
const JITTER = 0.1
const MAX_BACKOFF = 60 * DAY
const PER_RUN = 20
const PAUSE_MS = 3_000
const MAX_ERROR = 300
const JOB = { id: 'refresh', name: 'Knowledge: refresh scheduled sources', schedule: 'every 1h', maxRuntimeMs: 30 * 60_000 }

const iso = (ms) => new Date(ms).toISOString()
const changesOf = (source, changed) => (changed ? source.revisions.at(-1).changes : {})

function createScheduledRefresh ({
  store,
  ingest,
  memoryScope,
  audit,
  lib,
  log = () => {},
  now = Date.now,
  random = Math.random,
  pause = (ms, signal) => sleep(ms, undefined, { signal })
}) {
  const { HttpError } = lib

  /** When a source checked at `fromMs` is next due, after `failures` failed scheduled refreshes in a row */
  const nextAt = (every, fromMs, failures = 0) => {
    const interval = INTERVALS[every]
    return iso(fromMs + Math.min(interval * 2 ** failures, Math.max(MAX_BACKOFF, interval)) + Math.floor(random() * interval * JITTER))
  }

  /**
   * The owner's setting for a source: one of EVERY, or null for off. Setting an interval (again) starts afresh: the
   * next check is one interval after the last, or soon when that has passed; failures and the last error are cleared.
   */
  const setEvery = async (id, every) => {
    if (every !== null && !EVERY.includes(every)) throw new HttpError(400, `refreshEvery must be ${EVERY.join(', ')} or null`)
    return store.updateRefresh(id, (current, source) => {
      if (!every) return null
      const lastChecked = Date.parse(source.lastCheckedAt)
      const from = Math.max(Number.isNaN(lastChecked) ? 0 : lastChecked, now() - INTERVALS[every])
      return { every, nextAt: nextAt(every, from) }
    })
  }

  const isDue = (source, t) => Boolean(source?.refresh) && !source.archived && Date.parse(source.refresh.nextAt) <= t

  /**
   * Refresh a source now (the button, or a scheduled run) and reschedule it from this check. Audited as
   * source.refresh, with `scheduled: true` for a scheduled run (req is null then: the actor is the system).
   */
  const refresh = async (id, { req = null, scheduled = false } = {}) => {
    // A scheduled refresh checks again, under the ingest lock, that the source is still due
    const done = await ingest.refresh(id, scheduled ? { shouldRun: (current) => isDue(current, now()) } : {})
    if (done.skipped) return done
    const { source, changed } = done
    const updated = await store.updateRefresh(id, (current) => current && { every: current.every, nextAt: nextAt(current.every, Date.parse(source.lastCheckedAt)) })
    audit(req, 'source.refresh', id, { kind: source.kind, changed, revision: source.revisions.length, ...(scheduled && { scheduled: true }), ...changesOf(source, changed) })
    return { source: updated || source, changed }
  }

  const recordFailure = (id, err) => store.updateRefresh(id, (current) => {
    if (!current) return null
    const failures = (current.failures || 0) + 1
    const message = err?.status ? String(err.message).slice(0, MAX_ERROR) : 'Unexpected error: see the server log'
    return { every: current.every, nextAt: nextAt(current.every, now(), failures), failures, lastError: { message, status: err?.status || null, at: iso(now()) } }
  })

  /** The scheduler job's run: refresh the sources that are due. Resolves { due, checked, changed, failed }. */
  const runDue = async ({ signal, log: jobLog = log } = {}) => {
    const outcome = { due: 0, checked: 0, changed: 0, failed: 0 }
    const t = now()
    const due = (await store.list())
      .filter(s => isDue(s, t))
      .sort((a, b) => Date.parse(a.refresh.nextAt) - Date.parse(b.refresh.nextAt))
    outcome.due = due.length
    if (!due.length) return outcome
    if (!await memoryScope.available()) {
      jobLog(`${due.length} due, waiting: the memory graph is not connected`)
      return outcome
    }
    for (const [i, { id }] of due.slice(0, PER_RUN).entries()) {
      if (signal?.aborted) break
      if (i > 0 && !await pause(PAUSE_MS, signal).then(() => true, () => false)) break
      const result = await refresh(id, { scheduled: true }).catch(err => ({ err }))
      // The owner switched it off, archived or refreshed it meanwhile
      if (result.skipped) continue
      if (!result.err) {
        outcome.checked++
        if (result.changed) outcome.changed++
        continue
      }
      const { err } = result
      // Not the source's fault (the graph is down, or the web capability or the site itself asks us to slow down):
      // it stays due for the next run
      if (err.status === 503 || err.status === 429) {
        jobLog(`stopped early (${err.code || err.status}); the rest stay due`)
        break
      }
      const source = await store.get(id)
      if (!source) continue
      await recordFailure(id, err)
      audit(null, 'source.refresh', id, { kind: source.kind, scheduled: true, failed: true, status: err.status || null })
      log(`⚠️ Scheduled refresh of ${id} failed: ${err.code || err.status || err.name}`)
      outcome.failed++
    }
    jobLog(`${outcome.checked} checked (${outcome.changed} changed), ${outcome.failed} failed, ${outcome.due - outcome.checked - outcome.failed} left due`)
    return outcome
  }

  return { setEvery, refresh, runDue, nextAt }
}

module.exports = { createScheduledRefresh, EVERY, JOB, PER_RUN, MAX_BACKOFF }
