/**
 * Scheduler
 *
 * One place for every recurring job in the server, core and plugin alike. A job is
 *   { id, name, owner ('core' or a plugin name), schedule, enabled, run(ctx) }
 * plus optional maxRuntimeMs, conflictsWith (job ids it must not overlap) and ownsSettings.
 *
 * - Triggers and filters come from lib/schedule.js (cron, interval, daily random window, manual;
 *   day-of-week and quiet hours).
 * - State (enabled/schedule edits, last run, result, error, next run) persists in
 *   data/scheduler/state.json; runs hold a file lock in data/scheduler/locks/ so a restart
 *   mid-run never overlaps two runs, and the next boot reports the interrupted one.
 * - Jobs that came due while the server was down run once after a boot grace delay, staggered.
 * - Timers longer than setTimeout's 2^31-1 ms limit are chained.
 * - stop() stops new runs and waits, bounded, for running jobs.
 * - With options.incidents, a failed run reports an incident (source = job id) and a successful
 *   run resolves that job's incidents (services/incident-service.js), so jobs need no code for it.
 * - With options.features (the feature registry: isEnabled(id), subscribe(fn)), a job tagged with
 *   `feature` is suspended while that feature is off: it stays listed, arms no timer and refuses
 *   Run now. It is re-armed (from now) as soon as the feature is back on, without a restart. The
 *   owner's own toggle, schedule edits and run history are left as they are.
 *
 * Clock, timers, randomness, pid checks and the data dir are injectable for tests.
 */
const path = require('path');
const { dataPath } = require('../utils/data-dir');
const { readJson, writeJsonAtomic } = require('../lib/atomic-json');
const { HttpError } = require('../lib/http-error');
const { createRunLocks, isPidAlive: realIsPidAlive } = require('../lib/run-lock');
const { normalizeSchedule, formatTrigger, scheduleKey, nextRunTime, inQuietHours, quietHoursEnd } = require('../lib/schedule');
const { getIncidents } = require('./incident-service');
const { getFeatureRegistry } = require('./feature-registry');
const { broadcastToOwner } = require('../utils/broadcast');

const MAX_TIMER_MS = 2 ** 31 - 1;
const JOB_ID_RE = /^[A-Za-z0-9_-]{1,80}(?::[A-Za-z0-9_-]{1,80})?$/;
const FEATURE_ID_RE = /^[a-z][a-z0-9-]{0,40}$/;
const MAX_NAME_LENGTH = 120;
const PATCH_KEYS = ['enabled', 'schedule'];
const STATE_VERSION = 1;

const DEFAULTS = {
  bootGraceMs: 60_000,
  staggerMs: 15_000,
  lockRetryMs: 60_000,
  drainTimeoutMs: 8_000,
  maxRuntimeMs: 60 * 60_000
};

const isJobId = (id) => typeof id === 'string' && JOB_ID_RE.test(id);
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
const bad = (message) => new HttpError(400, message);
const errorMessage = (err) => (err instanceof Error ? err.message : String(err));

const formatDuration = (ms) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);

// Validated, normalized copy of a job definition; throws HttpError(400).
function normalizeDefinition(def) {
  if (!isPlainObject(def)) throw bad('Job definition must be an object');
  if (!isJobId(def.id)) throw bad(`Invalid job id: ${JSON.stringify(def.id)}`);
  if (typeof def.run !== 'function') throw bad(`Job ${def.id} needs a run function`);
  const name = def.name === undefined ? def.id : def.name;
  if (typeof name !== 'string' || !name.trim() || name.length > MAX_NAME_LENGTH) throw bad(`Job ${def.id} has an invalid name`);
  const owner = def.owner === undefined ? 'core' : def.owner;
  if (typeof owner !== 'string' || !owner) throw bad(`Job ${def.id} has an invalid owner`);
  if (def.enabled !== undefined && typeof def.enabled !== 'boolean') throw bad(`Job ${def.id}: enabled must be a boolean`);
  const maxRuntimeMs = def.maxRuntimeMs === undefined ? DEFAULTS.maxRuntimeMs : def.maxRuntimeMs;
  if (!Number.isInteger(maxRuntimeMs) || maxRuntimeMs <= 0) throw bad(`Job ${def.id}: maxRuntimeMs must be a positive integer`);
  const conflictsWith = def.conflictsWith === undefined ? [] : def.conflictsWith;
  if (!Array.isArray(conflictsWith) || !conflictsWith.every(isJobId)) throw bad(`Job ${def.id}: conflictsWith must be a list of job ids`);
  if (def.onUpdate !== undefined && typeof def.onUpdate !== 'function') throw bad(`Job ${def.id}: onUpdate must be a function`);
  if (def.feature !== undefined && !(typeof def.feature === 'string' && FEATURE_ID_RE.test(def.feature))) throw bad(`Job ${def.id}: feature must be a feature id`);

  return {
    id: def.id,
    name: name.trim(),
    owner,
    schedule: normalizeSchedule(def.schedule),
    enabled: def.enabled !== false,
    run: def.run,
    maxRuntimeMs,
    conflictsWith: [...new Set(conflictsWith)].filter(id => id !== def.id),
    ownsSettings: def.ownsSettings === true,
    onUpdate: def.onUpdate,
    feature: def.feature || null
  };
}

function createScheduler(options = {}) {
  const dir = options.dir || dataPath('scheduler');
  const stateFile = options.stateFile || path.join(dir, 'state.json');
  const locksDir = options.locksDir || path.join(dir, 'locks');
  const now = options.now || Date.now;
  const setTimer = options.setTimer || setTimeout;
  const clearTimer = options.clearTimer || clearTimeout;
  const random = options.random || Math.random;
  const pid = options.pid ?? process.pid;
  const isPidAlive = options.isPidAlive || realIsPidAlive;
  const log = options.log || ((line) => console.log(line));
  // Announces runs starting and finishing (open Settings › Jobs views refresh on it)
  const notify = options.notify || (() => {});
  const incidents = options.incidents || null;
  const features = options.features || null;
  const { bootGraceMs, staggerMs, lockRetryMs, drainTimeoutMs } = { ...DEFAULTS, ...options };

  const locks = createRunLocks({ dir: locksDir, pid, now, isPidAlive });
  const jobs = new Map(); // id -> { id, def, schedule, enabled, timer, nextRun, running, deferred }
  const state = new Map(); // id -> persisted entry (kept for unregistered ids too)
  const runs = new Map(); // id -> in-flight run body promise (survives unregister, for the drain)
  const ops = new Set(); // bookkeeping promises (lock work, finishing, writes) awaited by idle()

  let startPromise = null;
  let ready = false;
  let stopping = false;
  let bootAt = 0;
  let lastCatchUpAt = -Infinity;
  let writing = null;
  let dirty = false;

  const track = (promise) => {
    ops.add(promise);
    promise.finally(() => ops.delete(promise)).catch(() => {});
    return promise;
  };

  const entryFor = (id) => {
    if (!state.has(id)) state.set(id, {});
    return state.get(id);
  };

  // ---- persistence -------------------------------------------------------

  const persist = () => {
    if (!ready) return;
    if (writing) { dirty = true; return; }
    const snapshot = { version: STATE_VERSION, jobs: Object.fromEntries(state) };
    writing = track(writeJsonAtomic(stateFile, snapshot)
      .catch(err => log(`❌ Scheduler state write failed: ${err.message}`))
      .finally(() => {
        writing = null;
        if (dirty) { dirty = false; persist(); }
      }));
  };

  const flush = async () => { while (writing) await writing; };

  // Resolves once no lock work, run bookkeeping or state write is in flight (job bodies excluded).
  // Each round yields a macrotask so a run body that just settled can queue its bookkeeping.
  const idle = async () => {
    do {
      await Promise.allSettled([...ops]);
      await new Promise(resolve => setImmediate(resolve));
    } while (ops.size);
  };

  // Why the job may not run right now (its feature is off), or null.
  const suspendedReason = (job) => {
    const { feature } = job.def;
    return feature && features && !features.isEnabled(feature) ? `Feature disabled: ${feature}` : null;
  };

  // ---- status ------------------------------------------------------------

  const status = (job) => {
    const entry = state.get(job.id) || {};
    const { def } = job;
    return {
      id: job.id,
      name: def.name,
      owner: def.owner,
      schedule: job.schedule,
      trigger: formatTrigger(job.schedule),
      enabled: job.enabled,
      feature: def.feature,
      suspended: suspendedReason(job),
      scheduleEditable: !def.ownsSettings,
      conflictsWith: def.conflictsWith,
      running: Boolean(job.running),
      runningSince: job.running ? iso(job.running.startedAt) : null,
      deferred: job.deferred,
      lastRun: entry.lastRun ?? null,
      lastDurationMs: entry.lastDurationMs ?? null,
      lastResult: entry.lastResult ?? null,
      lastError: entry.lastError ?? null,
      nextRun: iso(job.nextRun)
    };
  };

  const ownerRank = (owner) => (owner === 'core' ? 0 : 1);
  const list = () => [...jobs.values()]
    .map(status)
    .sort((a, b) => ownerRank(a.owner) - ownerRank(b.owner) || a.owner.localeCompare(b.owner) || a.name.localeCompare(b.name));

  const get = (id) => (jobs.has(id) ? status(jobs.get(id)) : null);

  // ---- timers ------------------------------------------------------------

  const clearJobTimer = (job) => {
    if (job.timer !== null) clearTimer(job.timer);
    job.timer = null;
  };

  // Fires at `at`; delays over the setTimeout limit hop in MAX_TIMER_MS steps.
  const armTimer = (job, at) => {
    const delay = at - now();
    job.timer = delay > MAX_TIMER_MS
      ? setTimer(() => armTimer(job, at), MAX_TIMER_MS)
      : setTimer(() => { job.timer = null; fire(job); }, Math.max(0, delay));
    job.timer?.unref?.();
  };

  const setNext = (job, at) => {
    clearJobTimer(job);
    job.nextRun = at;
    entryFor(job.id).nextRun = iso(at);
    if (at !== null && ready && !stopping) armTimer(job, at);
    persist();
  };

  // Stored edits were validated when saved; one that no longer validates (e.g. edited by hand)
  // is ignored in favour of the job's own schedule.
  const storedSchedule = (job, stored) => {
    // normalizeSchedule reports bad input by throwing an HttpError
    try {
      return normalizeSchedule(stored);
    } catch (err) {
      log(`⚠️ Job ${job.id}: ignoring invalid stored schedule: ${err.message}`);
      return null;
    }
  };

  const effectiveSettings = (job) => {
    const { def } = job;
    const entry = entryFor(job.id);
    if (def.ownsSettings) return { schedule: def.schedule, enabled: def.enabled };
    const stored = entry.schedule !== undefined ? storedSchedule(job, entry.schedule) : null;
    return {
      schedule: stored || def.schedule,
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : def.enabled
    };
  };

  // Due again `period` after the previous run started, or after it ended if it overran.
  const nextAfterRun = (job, startedAt) => {
    const t = now();
    if (job.schedule.type === 'interval') {
      const fromStart = nextRunTime(job.schedule, { from: startedAt });
      return fromStart > t ? fromStart : nextRunTime(job.schedule, { from: t });
    }
    return nextRunTime(job.schedule, { from: t, lastRun: startedAt, random });
  };

  const catchUp = (job, missedAt) => {
    const at = Math.max(now(), bootAt + bootGraceMs, lastCatchUpAt + staggerMs);
    lastCatchUpAt = at;
    log(`⏰ Job ${job.id} missed its run at ${iso(missedAt)}; catching up at ${iso(at)}`);
    setNext(job, at);
  };

  // (Re)computes a job's effective settings and arms its next run. `fresh` ignores the stored
  // next run (after a toggle or schedule edit).
  const activate = (job, { fresh = false } = {}) => {
    clearJobTimer(job);
    const settings = effectiveSettings(job);
    job.schedule = settings.schedule;
    job.enabled = settings.enabled;
    if (!ready || stopping) return;
    if (!job.enabled || suspendedReason(job)) { job.deferred = null; setNext(job, null); return; }
    if (job.running) return; // finish() arms the next run

    const entry = entryFor(job.id);
    const key = scheduleKey(job.schedule);
    const t = now();
    let at = !fresh && entry.scheduleKey === key && entry.nextRun ? Date.parse(entry.nextRun) : null;
    entry.scheduleKey = key;
    if (at === null || Number.isNaN(at)) {
      const lastRun = entry.lastRun ? Date.parse(entry.lastRun) : null;
      const from = job.schedule.type === 'interval' && !fresh && lastRun !== null ? lastRun : t;
      at = nextRunTime(job.schedule, { from, lastRun, random });
    }
    if (at === null) { setNext(job, null); return; }
    if (at <= t) { catchUp(job, at); return; }
    setNext(job, at);
  };

  // ---- running -----------------------------------------------------------

  const runningConflicts = (job) => job.def.conflictsWith.filter(id => jobs.get(id)?.running);

  const wakeDeferred = () => {
    for (const job of jobs.values()) {
      if (job.deferred && !job.running) fire(job);
    }
  };

  const fire = (job) => {
    if (stopping || jobs.get(job.id) !== job || !job.enabled || suspendedReason(job)) return;
    if (job.running) { job.deferred = 'still running'; return; }
    const quiet = job.schedule.quietHours;
    if (quiet && inQuietHours(quiet, now())) {
      const end = quietHoursEnd(quiet, now());
      log(`⏳ Job ${job.id} deferred to ${iso(end)}: quiet hours`);
      job.deferred = null;
      setNext(job, end);
      return;
    }
    const blocking = runningConflicts(job);
    if (blocking.length) {
      if (!job.deferred) log(`⏳ Job ${job.id} deferred: waiting for ${blocking.join(', ')}`);
      job.deferred = `waiting for ${blocking.join(', ')}`;
      return;
    }
    job.deferred = null;
    startRun(job, 'schedule');
  };

  // Failure -> incident report, success -> resolve. Bookkeeping only: it never affects the run.
  const noteIncident = (id, error) => {
    if (!incidents) return;
    track(Promise.resolve()
      .then(() => (error ? incidents.report(id, error) : incidents.resolve(id)))
      .catch(err => log(`⚠️ Job ${id}: incident ${error ? 'report' : 'resolve'} failed: ${errorMessage(err)}`)));
  };

  const finish = async (job, startedAt, error) => {
    const duration = now() - startedAt;
    Object.assign(entryFor(job.id), {
      lastRun: iso(startedAt),
      lastDurationMs: duration,
      lastResult: error ? 'error' : 'ok',
      lastError: error ? errorMessage(error) : null
    });
    if (error) log(`❌ Job ${job.id} failed after ${formatDuration(duration)}: ${errorMessage(error)}`);
    else log(`✅ Job ${job.id} finished in ${formatDuration(duration)}`);
    noteIncident(job.id, error);

    await locks.release(job.id).catch(err => log(`❌ Job ${job.id}: lock release failed: ${err.message}`));
    runs.delete(job.id);
    job.running = null;
    notify('jobs:changed', { id: job.id, running: false });
    if (jobs.get(job.id) === job && !stopping) {
      job.deferred = null;
      setNext(job, job.enabled && !suspendedReason(job) ? nextAfterRun(job, startedAt) : null);
    } else {
      persist();
    }
    wakeDeferred();
  };

  // Takes the run lock and starts the job body. Resolves { started, done } or { started: false, holder }.
  const startRun = (job, reason) => {
    const controller = new AbortController();
    job.running = { startedAt: now(), controller };
    return track((async () => {
      const lock = await locks.acquire(job.id, { maxRuntimeMs: job.def.maxRuntimeMs })
        .catch(err => ({ ok: false, error: err }));
      if (!lock.ok || stopping) {
        job.running = null;
        if (lock.error) log(`❌ Job ${job.id}: could not take its run lock: ${lock.error.message}`);
        else if (lock.ok) await locks.release(job.id);
        else log(`⚠️ Job ${job.id} not started: still running in another process (pid ${lock.holder?.pid})`);
        if (reason === 'schedule' && !stopping && jobs.get(job.id) === job && job.enabled && !suspendedReason(job)) setNext(job, now() + lockRetryMs);
        wakeDeferred();
        return { started: false, holder: lock.holder || null };
      }
      if (lock.takenOver) {
        const prev = lock.takenOver;
        log(`⚠️ Job ${job.id}: took over a stale run lock (pid ${prev.pid}, started ${prev.startedAt}, ${prev.reason})`);
      }

      const startedAt = now();
      job.running.startedAt = startedAt;
      log(`⏰ Job ${job.id} started (${reason})`);
      notify('jobs:changed', { id: job.id, running: true });
      const ctx = {
        id: job.id,
        name: job.def.name,
        reason,
        startedAt: new Date(startedAt),
        signal: controller.signal,
        log: (message) => log(`⏰ [${job.id}] ${message}`)
      };
      const body = Promise.resolve().then(() => job.def.run(ctx)).then(() => null, err => err ?? new Error('Job failed'));
      const done = body.then(error => track(finish(job, startedAt, error)
        .catch(err => log(`❌ Job ${job.id}: recording the run failed: ${err.message}`))));
      runs.set(job.id, { controller, done });
      return { started: true, done };
    })());
  };

  // A feature switched on or off: suspend or re-arm its jobs now (from now, not from the stored next run).
  features?.subscribe?.(({ id, enabled }) => {
    const affected = [...jobs.values()].filter(job => job.def.feature === id);
    affected.forEach(job => activate(job, { fresh: true }));
    if (affected.length) log(`⏰ Feature ${id} ${enabled ? 'on' : 'off'}: ${affected.length} job(s) ${enabled ? 'resumed' : 'suspended'}`);
  });

  // ---- public API --------------------------------------------------------

  const register = (def) => {
    const normalized = normalizeDefinition(def);
    let job = jobs.get(normalized.id);
    if (job) {
      job.def = normalized;
    } else {
      job = { id: normalized.id, def: normalized, schedule: normalized.schedule, enabled: normalized.enabled, timer: null, nextRun: null, running: null, deferred: null };
      jobs.set(job.id, job);
    }
    activate(job);
    return status(job);
  };

  const unregister = (id) => {
    const job = jobs.get(id);
    if (!job) return false;
    clearJobTimer(job);
    job.running?.controller.abort();
    jobs.delete(id);
    return true;
  };

  const unregisterOwner = (owner) =>
    [...jobs.values()].filter(job => job.def.owner === owner).map(job => unregister(job.id)).length;

  const requireJob = (id) => {
    if (!jobs.has(id)) throw new HttpError(404, 'Job not found');
    return jobs.get(id);
  };

  // Applies { enabled, schedule } at once: toggles start/stop the job, an edit reschedules it.
  const update = async (id, patch) => {
    const job = requireJob(id);
    if (!isPlainObject(patch)) throw bad('Body must be an object');
    const keys = Object.keys(patch);
    if (!keys.length || keys.some(k => !PATCH_KEYS.includes(k))) throw bad('Provide enabled and/or schedule');
    if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') throw bad('enabled must be a boolean');
    const schedule = patch.schedule !== undefined ? normalizeSchedule(patch.schedule) : undefined;
    if (schedule && job.def.ownsSettings) throw bad(`${job.def.name} is scheduled from its own settings`);

    const change = {};
    if (patch.enabled !== undefined) change.enabled = patch.enabled;
    if (schedule) change.schedule = schedule;
    if (job.def.onUpdate) await job.def.onUpdate(change);

    const entry = entryFor(id);
    if (change.enabled !== undefined) {
      entry.enabled = change.enabled;
      if (job.def.ownsSettings) job.def.enabled = change.enabled;
    }
    if (schedule) entry.schedule = schedule;
    activate(job, { fresh: true });
    persist();
    const parts = Object.entries(change).map(([k, v]) => `${k}=${k === 'schedule' ? formatTrigger(v) : v}`);
    log(`✏️ Job ${id} updated: ${parts.join(' ')}`);
    return status(job);
  };

  const runNow = async (id) => {
    const job = requireJob(id);
    if (!ready || stopping) throw new HttpError(503, stopping ? 'Scheduler is shutting down' : 'Scheduler is not running');
    if (job.running) throw new HttpError(409, 'Job is already running');
    const suspended = suspendedReason(job);
    if (suspended) throw new HttpError(409, `${suspended}; turn it on in Settings › Features`);
    const blocking = runningConflicts(job);
    if (blocking.length) throw new HttpError(409, `Job conflicts with running job: ${blocking.join(', ')}`);
    const result = await startRun(job, 'manual');
    if (!result.started) throw new HttpError(409, 'Job is running in another process');
    return { job: status(job), done: result.done };
  };

  // Loads state, records runs a previous process left unfinished, then arms every registered job.
  const start = () => {
    if (startPromise) return startPromise;
    bootAt = now();
    startPromise = track((async () => {
      const saved = await readJson(stateFile, { version: STATE_VERSION, jobs: {} }).catch((err) => {
        log(`⚠️ Scheduler state unreadable, starting fresh: ${err.message}`);
        return null;
      });
      if (isPlainObject(saved?.jobs)) {
        for (const [id, entry] of Object.entries(saved.jobs)) {
          if (isJobId(id) && isPlainObject(entry)) state.set(id, entry);
        }
      }

      const leftover = await locks.list().catch(() => []);
      for (const lock of leftover) {
        if (lock.pid && lock.pid !== pid && isPidAlive(lock.pid)) {
          log(`⏰ Job ${lock.id} is running in another process (pid ${lock.pid})`);
          continue;
        }
        if (isJobId(lock.id)) {
          Object.assign(entryFor(lock.id), {
            lastRun: lock.startedAt,
            lastDurationMs: null,
            lastResult: 'interrupted',
            lastError: 'Interrupted: the server stopped before the run finished'
          });
        }
        log(`⚠️ Job ${lock.id} was interrupted: the run started ${lock.startedAt} by pid ${lock.pid} never finished`);
        await locks.remove(lock.id);
      }

      ready = true;
      for (const job of jobs.values()) activate(job);
      persist();
      log(`⏰ Scheduler started with ${jobs.size} job(s)`);
    })());
    return startPromise;
  };

  // Stops new runs, signals running jobs to wrap up and waits for them (at most timeoutMs).
  const stop = async ({ timeoutMs = drainTimeoutMs } = {}) => {
    stopping = true;
    for (const job of jobs.values()) clearJobTimer(job);
    const inFlight = [...runs.values()];
    inFlight.forEach(run => run.controller.abort());

    let timer = null;
    const timedOut = new Promise(resolve => { timer = setTimer(() => resolve(false), timeoutMs); timer?.unref?.(); });
    const drained = await Promise.race([Promise.allSettled(inFlight.map(run => run.done)).then(() => true), timedOut]);
    clearTimer(timer);
    const pending = [...runs.keys()];
    await flush();
    if (drained) log(`⏰ Scheduler stopped (${inFlight.length} running job(s) drained)`);
    else log(`⚠️ Scheduler stopped with job(s) still running: ${pending.join(', ')}`);
    return { drained, pending };
  };

  return { start, stop, register, unregister, unregisterOwner, update, runNow, get, list, idle, flush };
}

// Shared scheduler for the server process (data/scheduler/). Created on first use; services may
// register jobs before index.js starts it.
let instance = null;
const getScheduler = () => {
  if (!instance) instance = createScheduler({ incidents: getIncidents(), features: getFeatureRegistry(), notify: broadcastToOwner });
  return instance;
};

// Shutdown hook: drains the shared scheduler without creating it.
const stop = (options) => (instance ? instance.stop(options) : Promise.resolve({ drained: true, pending: [] }));

module.exports = { createScheduler, getScheduler, stop, isJobId, normalizeDefinition, MAX_TIMER_MS };
