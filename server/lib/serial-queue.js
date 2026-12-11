/**
 * Serial job queue: one job runs at a time, the rest wait in order.
 *
 * The queue owns the jobs Map (key -> job) a service reads for status, the waiting list and the
 * running job. A service adds a job, announces it, then calls pump(); its run(job) does the work and
 * reports status itself. When a job settles, settled jobs past the newest `keep.max` matching
 * `keep.when` are dropped from the Map (a service deletes a job it no longer wants listed, such as a
 * finished render read from disk, with jobs.delete). Used by audio render, media render and image
 * generation.
 */

/**
 * @param {object} options
 * @param {(job) => Promise} options.run does one job; a rejection goes to onError
 * @param {(job) => string} [options.key] the job's id in the jobs Map
 * @param {number} options.maxPending isFull() is true at this many jobs
 * @param {boolean} [options.countRunning] whether the running job counts toward maxPending
 * @param {{ when: (job) => boolean, max: number }} [options.keep] which settled jobs stay listed, and how many
 * @param {(job, err) => void} [options.onError] a rejection from run
 */
const createSerialQueue = ({
  run,
  key = (job) => job.id,
  maxPending,
  countRunning = true,
  keep = null,
  onError = (job, err) => console.log(`❌ Job ${key(job)} failed: ${err.message}`)
}) => {
  const jobs = new Map()
  const waiting = []
  let running = null
  let settled = Promise.resolve()
  let idleWaiters = []

  const pendingCount = () => waiting.length + (countRunning && running ? 1 : 0)
  const isFull = () => pendingCount() >= maxPending

  // Records the job and puts it at the back of the line; call pump() to start it
  const add = (job) => {
    jobs.set(key(job), job)
    waiting.push(job)
  }

  const prune = () => {
    if (!keep) return
    const kept = [...jobs.values()].filter(keep.when)
    kept.slice(0, Math.max(0, kept.length - keep.max)).forEach(j => jobs.delete(key(j)))
  }

  const pump = () => {
    if (running) return
    const job = waiting.shift()
    if (!job) {
      const resolvers = idleWaiters
      idleWaiters = []
      resolvers.forEach(resolve => resolve())
      return
    }
    running = job
    // run starts synchronously, so its first status change lands before pump() returns
    settled = new Promise(resolve => resolve(run(job)))
      .catch(err => onError(job, err))
      .finally(() => {
        running = null
        prune()
        pump()
      })
  }

  // Takes a waiting job out of the line (it stays in the jobs Map). False when it was not waiting.
  const dequeue = (job) => {
    const at = waiting.indexOf(job)
    if (at < 0) return false
    waiting.splice(at, 1)
    return true
  }

  // 1-based place of a waiting job, 0 when it is not waiting
  const position = (job) => waiting.indexOf(job) + 1

  // Resolves once nothing is waiting or running
  const idle = () => (running || waiting.length ? new Promise(resolve => idleWaiters.push(resolve)) : Promise.resolve())

  return {
    jobs,
    add,
    pump,
    dequeue,
    position,
    isFull,
    idle,
    waiting: () => [...waiting],
    running: () => running,
    // Resolves once the running job (if any) has settled
    settled: () => settled
  }
}

/**
 * Status and progress for queued jobs, sent through emit(publicJob(job)). A status change is always
 * sent; progress alone is sent at most once per intervalMs.
 */
const createStatusReporter = ({ emit, publicJob, intervalMs = 250, now = Date.now }) => {
  let lastEmit = 0
  const setStatus = (job, status, progress = job.progress) => {
    Object.assign(job, { status, progress })
    lastEmit = now()
    emit(publicJob(job))
  }
  const setProgress = (job, progress) => {
    job.progress = progress
    if (now() - lastEmit >= intervalMs) setStatus(job, job.status)
  }
  return { setStatus, setProgress }
}

module.exports = { createSerialQueue, createStatusReporter }
