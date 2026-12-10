import { evaluateCondition } from './conditions.js'

const POLL_MS = 500
const DEFAULT_TIMEOUT_MS = 15000

const describeWait = (wait) => {
  if (wait.event) return `event ${wait.event}`
  const op = 'equals' in wait ? `equals ${JSON.stringify(wait.equals)}`
    : 'in' in wait ? `in ${JSON.stringify(wait.in)}` : 'exists'
  return `state ${wait.state} ${op}`
}

export const createRunner = ({ scenario, send, waitForEvent, getState, sleep, onProgress = () => {} }) => {
  let stopped = false
  let paused = false
  let gate = null
  let openGate = null

  const pause = () => {
    if (paused) return
    paused = true
    gate = new Promise(resolve => { openGate = resolve })
  }
  const resume = () => {
    paused = false
    if (openGate) openGate()
    gate = null
    openGate = null
  }
  const stop = () => {
    stopped = true
    resume()
  }

  // Resolves to an error message, or null when the step succeeded.
  const runStep = async (step) => {
    const frame = step.frame || 1
    if (step.delay) await sleep(step.delay)
    if (stopped) return null
    if (step.action) {
      const res = await send(frame, { type: 'walkthrough:command', action: step.action, args: step.args || {} })
      if (!res || res.ok === false) return (res && res.error) || `Action failed: ${step.action}`
    }
    const wait = step.wait
    if (!wait) return null
    const timeout = step.timeout || DEFAULT_TIMEOUT_MS
    const timedOut = `Timed out waiting: ${describeWait(wait)}`
    if (wait.event) {
      const got = await waitForEvent(frame, wait.event, timeout)
      return got ? null : timedOut
    }
    let elapsed = 0
    while (!stopped) {
      if (evaluateCondition(wait, await getState(frame))) return null
      if (elapsed >= timeout) return timedOut
      await sleep(POLL_MS)
      elapsed += POLL_MS
    }
    return null
  }

  const run = async (fromPhase = 0, fromStep = 0) => {
    const phases = scenario.phases || []
    for (let p = fromPhase; p < phases.length; p++) {
      const steps = phases[p].steps || []
      for (let s = p === fromPhase ? fromStep : 0; s < steps.length; s++) {
        if (gate) await gate
        if (stopped) return 'stopped'
        onProgress({ phase: p, step: s, status: 'running' })
        const error = await runStep(steps[s])
        if (stopped) return 'stopped'
        if (error) {
          onProgress({ phase: p, step: s, status: 'failed', error })
          return 'failed'
        }
        onProgress({ phase: p, step: s, status: 'done' })
      }
    }
    return 'completed'
  }

  return { run, pause, resume, stop }
}
