// Walkthrough scenario validation. Returns { ok, scenario } or { ok: false, errors }.
const SCENARIO_ID = /^[a-z0-9-]{1,64}$/
const ACTION = /^[a-z0-9]+\.[A-Za-z0-9]+$/
// One leading slash, not followed by another slash or a backslash ("//host" and "/\host" leave the origin)
const SAME_ORIGIN_ROUTE = /^\/(?![/\\])/

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const inRange = (v, min, max) => Number.isInteger(v) && v >= min && v <= max

const validateWait = (wait, at, errors) => {
  if (!isObject(wait)) return errors.push(`${at}.wait must be an object`)
  const hasState = typeof wait.state === 'string' && wait.state !== ''
  const hasEvent = typeof wait.event === 'string' && wait.event !== ''
  if (!hasState && !hasEvent) return errors.push(`${at}.wait needs a state or event`)
  if (hasState) {
    const conds = ['equals', 'exists', 'in'].filter(k => k in wait)
    if (conds.length > 1) errors.push(`${at}.wait must use only one of equals, exists, in`)
    if ('in' in wait && !Array.isArray(wait.in)) errors.push(`${at}.wait.in must be an array`)
    if ('exists' in wait && typeof wait.exists !== 'boolean') errors.push(`${at}.wait.exists must be a boolean`)
  }
}

const validateStep = (step, at, frames, errors) => {
  if (!isObject(step)) return errors.push(`${at} must be an object`)
  if (step.action === undefined && step.wait === undefined) errors.push(`${at} needs an action or wait`)
  if (step.frame !== undefined && !inRange(step.frame, 1, 4)) errors.push(`${at}.frame must be an integer 1..4`)
  else if (Number.isInteger(frames) && (step.frame ?? 1) > frames) errors.push(`${at}.frame exceeds target.frames`)
  if (step.action !== undefined && !(typeof step.action === 'string' && ACTION.test(step.action))) {
    errors.push(`${at}.action must look like "namespace.name"`)
  }
  if (step.args !== undefined && !isObject(step.args)) errors.push(`${at}.args must be an object`)
  if (step.delay !== undefined && !inRange(step.delay, 0, 600000)) errors.push(`${at}.delay must be an integer 0..600000`)
  if (step.timeout !== undefined && !inRange(step.timeout, 100, 3600000)) errors.push(`${at}.timeout must be an integer 100..3600000`)
  if (step.description !== undefined && typeof step.description !== 'string') errors.push(`${at}.description must be a string`)
  if (step.wait !== undefined) validateWait(step.wait, at, errors)
}

const validateScenario = (obj) => {
  const errors = []
  if (!isObject(obj)) return { ok: false, errors: ['scenario must be an object'] }
  if (typeof obj.id !== 'string' || !SCENARIO_ID.test(obj.id)) errors.push('id must match ^[a-z0-9-]{1,64}$')
  if (typeof obj.name !== 'string' || obj.name.trim() === '') errors.push('name is required')
  if (obj.description !== undefined && typeof obj.description !== 'string') errors.push('description must be a string')

  let frames
  if (!isObject(obj.target)) errors.push('target is required')
  else {
    if (typeof obj.target.route !== 'string' || !SAME_ORIGIN_ROUTE.test(obj.target.route)) {
      errors.push('target.route must be a same-origin path starting with a single "/"')
    }
    if (!inRange(obj.target.frames, 1, 4)) errors.push('target.frames must be an integer 1..4')
    else frames = obj.target.frames
  }

  if (obj.boot !== undefined) {
    if (!isObject(obj.boot) || !Array.isArray(obj.boot.lines) || !obj.boot.lines.every(l => typeof l === 'string')) {
      errors.push('boot.lines must be an array of strings')
    }
  }

  if (!Array.isArray(obj.phases) || obj.phases.length === 0) errors.push('phases must be a non-empty array')
  else obj.phases.forEach((phase, i) => {
    const at = `phases[${i}]`
    if (!isObject(phase)) return errors.push(`${at} must be an object`)
    if (typeof phase.name !== 'string' || phase.name === '') errors.push(`${at}.name is required`)
    if (phase.description !== undefined && typeof phase.description !== 'string') errors.push(`${at}.description must be a string`)
    if (!Array.isArray(phase.steps)) return errors.push(`${at}.steps must be an array`)
    phase.steps.forEach((step, j) => validateStep(step, `${at}.steps[${j}]`, frames, errors))
  })

  return errors.length ? { ok: false, errors } : { ok: true, scenario: obj }
}

module.exports = { validateScenario, SCENARIO_ID }
