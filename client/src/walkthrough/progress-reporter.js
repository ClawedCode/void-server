// Maps runner progress events to ordered `POST /sessions/:id/progress` bodies.
// `post(body)` returns a promise that rejects with an Error carrying the server message.
const NOT_RUNNING = /Cannot record progress while (?!paused)|Illegal transition/
const PAUSED = /Cannot record progress while paused/

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// Position that follows a finished step, or null when it was the last one.
export const nextPosition = (scenario, phase, step) => {
  if (step + 1 < scenario.phases[phase].steps.length) return { phase, step: step + 1 }
  if (phase + 1 < scenario.phases.length) return { phase: phase + 1, step: 0 }
  return null
}

export const createProgressReporter = ({
  scenario,
  post,
  onError = () => {},
  sleep = defaultSleep,
  retryDelays = [500, 1000, 2000],
  pausedRetryMs = 1000,
  pausedRetryMax = 600
}) => {
  let queue = Promise.resolve()
  let position = { phase: 0, step: 0 }
  let failure = null

  // Posts one body: waits out pauses, retries transient failures, drops posts the server can no longer accept.
  const deliver = async (body) => {
    let transient = 0
    let paused = 0
    for (;;) {
      const err = await post(body).then(() => null, e => e || new Error('Progress post failed'))
      if (!err) return
      const message = err.message || ''
      if (NOT_RUNNING.test(message)) return
      if (PAUSED.test(message) && paused++ < pausedRetryMax) {
        await sleep(pausedRetryMs)
      } else if (!PAUSED.test(message) && transient < retryDelays.length) {
        await sleep(retryDelays[transient++])
      } else {
        onError(err)
        return
      }
    }
  }

  // Posts are chained so they reach the server in order.
  const enqueue = (body) => {
    queue = queue.then(() => deliver(body))
    return queue
  }

  const onProgress = ({ phase, step, status, error }) => {
    if (status === 'running') position = { phase, step }
    else if (status === 'done') {
      const next = nextPosition(scenario, phase, step)
      if (next) enqueue(next)
    } else if (status === 'failed') failure = error
  }

  // result: runner outcome; thrown: an unexpected exception from the run, if any.
  const finish = (result, thrown) => {
    if (result === 'completed') {
      const last = scenario.phases.length - 1
      return enqueue({ phase: last, step: scenario.phases[last].steps.length, status: 'completed' })
    }
    if (result === 'stopped') return enqueue({ ...position, status: 'stopped' })
    const error = thrown?.message || failure || 'Walkthrough failed'
    return enqueue({ ...position, status: 'failed', error })
  }

  const reset = (to = { phase: 0, step: 0 }) => {
    position = to
    failure = null
  }

  return { onProgress, finish, reset, position: () => position }
}
