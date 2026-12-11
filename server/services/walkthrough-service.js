// Walkthrough storage and session state machine.
// User scenarios: <dataRoot>/walkthroughs/scenarios/<id>.json (editable).
// Plugin scenarios: <plugin walkthroughsDir>/*.json (read-only, source = plugin name).
// Sessions: <dataRoot>/walkthroughs/sessions/<id>.json.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { HttpError } = require('../lib/http-error')
const { isSafeId, assertSafeId, resolveInside } = require('../lib/safe-path')
const { validateScenario, SCENARIO_ID } = require('../lib/walkthrough-schema')
const { writeJsonAtomicSync } = require('../lib/atomic-json')

const TERMINAL = ['completed', 'failed', 'stopped']
const TRANSITIONS = {
  created: ['booting'],
  booting: ['running', 'failed', 'stopped'],
  running: ['paused', 'completed', 'failed', 'stopped'],
  paused: ['running', 'stopped'],
  completed: [],
  failed: [],
  stopped: []
}

const transition = (session, to) => {
  if (!(TRANSITIONS[session.status] || []).includes(to)) {
    throw new HttpError(409, `Illegal transition ${session.status} -> ${to}`)
  }
  return { ...session, status: to, updatedAt: new Date().toISOString() }
}

// Reset is the only way out of a terminal state.
const reset = (session) => {
  if (!TERMINAL.includes(session.status)) throw new HttpError(409, `Cannot reset a ${session.status} session`)
  const { error, ...rest } = session
  return { ...rest, status: 'created', currentPhase: 0, currentStep: 0, completedSteps: 0, run: 1, updatedAt: new Date().toISOString() }
}

const MAX_LOOP_PAUSE_SEC = 600

// Loop sessions restart the scenario after each completed run, waiting loopPauseSec in between.
const loopOptions = ({ loop, loopPauseSec } = {}) => {
  if (loop !== undefined && typeof loop !== 'boolean') throw new HttpError(400, 'loop must be a boolean')
  if (loopPauseSec === undefined) return loop ? { loop: true, loopPauseSec: 0 } : {}
  if (!loop) throw new HttpError(400, 'loopPauseSec needs loop: true')
  if (!Number.isInteger(loopPauseSec) || loopPauseSec < 0 || loopPauseSec > MAX_LOOP_PAUSE_SEC) {
    throw new HttpError(400, `loopPauseSec must be an integer 0..${MAX_LOOP_PAUSE_SEC}`)
  }
  return { loop: true, loopPauseSec }
}

const newSessionId = () => `wt-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`

const assertScenarioId = (id) => {
  if (typeof id !== 'string' || !SCENARIO_ID.test(id)) throw new HttpError(400, 'Invalid scenario id')
  return id
}

const assertValid = (obj) => {
  const result = validateScenario(obj)
  if (!result.ok) throw new HttpError(400, `Invalid scenario: ${result.errors.join('; ')}`)
  return result.scenario
}

// Missing or corrupt files read as null so one bad file cannot break listing; corruption is logged once.
const warnedFiles = new Set()
const readJson = (file) => {
  if (!fs.existsSync(file)) return null
  const raw = fs.readFileSync(file, 'utf8')
  const parsed = (() => { try { return JSON.parse(raw) } catch { return null } })()
  if (parsed === null && !warnedFiles.has(file)) {
    warnedFiles.add(file)
    // Only the last two path segments: logs reach unauthenticated sockets
    console.log(`⚠️ Skipping unreadable walkthrough file ${path.basename(path.dirname(file))}/${path.basename(file)}`)
  }
  return parsed
}

const writeJsonAtomic = writeJsonAtomicSync

const totalSteps = (scenario) => scenario.phases.reduce((n, p) => n + p.steps.length, 0)

// Steps before (phase, step) in flat order.
const stepIndex = (scenario, phase, step) =>
  scenario.phases.slice(0, phase).reduce((n, p) => n + p.steps.length, 0) + step

const createWalkthroughService = ({ dataRoot, getPlugins = () => [], broadcast = () => {} }) => {
  const base = path.join(dataRoot, 'walkthroughs')
  const scenarioFile = (id) => resolveInside(path.join(base, 'scenarios'), `${assertScenarioId(id)}.json`)
  const sessionFile = (id) => resolveInside(path.join(base, 'sessions'), `${assertSafeId(id, 'session id')}.json`)

  // Per-session write queue so concurrent progress posts do not clobber each other.
  const queues = new Map()
  const serialize = (id, fn) => {
    const run = (queues.get(id) || Promise.resolve()).then(fn)
    const tail = run.then(() => {}, () => {})
    queues.set(id, tail)
    tail.then(() => { if (queues.get(id) === tail) queues.delete(id) })
    return run
  }

  const warned = new Set()
  const pluginScenarios = () => {
    const found = new Map()
    for (const plugin of getPlugins()) {
      if (!plugin.walkthroughsDir || !fs.existsSync(plugin.walkthroughsDir)) continue
      for (const file of fs.readdirSync(plugin.walkthroughsDir).filter(f => f.endsWith('.json')).sort()) {
        const parsed = readJson(path.join(plugin.walkthroughsDir, file))
        if (parsed === null) continue
        const result = validateScenario(parsed)
        if (!result.ok) {
          const key = `${plugin.name}/${file}`
          if (!warned.has(key)) console.log(`⚠️ Skipping invalid walkthrough ${key}: ${result.errors[0]}`)
          warned.add(key)
          continue
        }
        if (!found.has(result.scenario.id)) found.set(result.scenario.id, { ...result.scenario, source: plugin.name })
      }
    }
    return found
  }

  const userScenario = (id) => {
    const scenario = readJson(scenarioFile(id))
    return scenario && { ...scenario, source: 'user' }
  }

  const getScenario = (id) => {
    assertScenarioId(id)
    const scenario = pluginScenarios().get(id) || userScenario(id)
    if (!scenario) throw new HttpError(404, 'Scenario not found')
    return scenario
  }

  const listScenarios = () => {
    const userDir = path.join(base, 'scenarios')
    const users = fs.existsSync(userDir)
      ? fs.readdirSync(userDir).filter(f => f.endsWith('.json') && SCENARIO_ID.test(f.slice(0, -5))).map(f => userScenario(f.slice(0, -5))).filter(Boolean)
      : []
    const plugin = pluginScenarios()
    return [...plugin.values(), ...users.filter(s => !plugin.has(s.id))]
      .map(s => ({ id: s.id, name: s.name, description: s.description, target: s.target, phases: s.phases, source: s.source, readOnly: s.source !== 'user' }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  const assertWritableId = (id) => {
    if (pluginScenarios().has(id)) throw new HttpError(409, 'Scenario id belongs to a plugin (read-only)')
  }

  const saveUserScenario = (scenario) => {
    const { source, ...clean } = scenario
    writeJsonAtomic(scenarioFile(clean.id), clean)
    return { ...clean, source: 'user' }
  }

  const createScenario = (body) => {
    const scenario = assertValid(body)
    assertWritableId(scenario.id)
    if (userScenario(scenario.id)) throw new HttpError(409, 'Scenario already exists')
    return saveUserScenario(scenario)
  }

  const updateScenario = (id, body) => {
    assertScenarioId(id)
    assertWritableId(id)
    if (body?.id !== undefined && body.id !== id) throw new HttpError(400, 'Scenario id cannot change')
    const scenario = assertValid({ ...body, id })
    if (!userScenario(id)) throw new HttpError(404, 'Scenario not found')
    return saveUserScenario(scenario)
  }

  const deleteScenario = (id) => {
    assertScenarioId(id)
    assertWritableId(id)
    if (!userScenario(id)) throw new HttpError(404, 'Scenario not found')
    fs.unlinkSync(scenarioFile(id))
  }

  const duplicateScenario = (id, newId) => {
    const source = getScenario(id)
    assertScenarioId(newId)
    return createScenario({ ...source, id: newId, name: source.name })
  }

  // Sessions
  const loadSession = (id) => {
    const session = readJson(sessionFile(id))
    if (!session) throw new HttpError(404, 'Session not found')
    return session
  }

  const saveSession = (session) => {
    writeJsonAtomic(sessionFile(session.id), session)
    broadcast('walkthrough:session', session)
    return session
  }

  const listSessions = () => {
    const dir = path.join(base, 'sessions')
    if (!fs.existsSync(dir)) return []
    return fs.readdirSync(dir).filter(f => f.endsWith('.json') && isSafeId(f.slice(0, -5)))
      .map(f => readJson(path.join(dir, f))).filter(s => s && typeof s.createdAt === 'string')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  const createSession = (scenarioId, opts) => {
    getScenario(scenarioId)
    const loop = loopOptions(opts)
    const now = new Date().toISOString()
    return saveSession({
      id: newSessionId(), scenarioId, status: 'created', ...loop,
      currentPhase: 0, currentStep: 0, completedSteps: 0, run: 1, createdAt: now, updatedAt: now
    })
  }

  const mutate = (id, fn) => serialize(assertSafeId(id, 'session id'), () => saveSession(fn(loadSession(id))))

  // Lifecycle actions map to state-machine moves; `start` boots-then-runs or resumes.
  const actions = {
    boot: (s) => transition(s, 'booting'),
    start: (s) => transition(s, 'running'),
    pause: (s) => transition(s, 'paused'),
    stop: (s) => transition(s, 'stopped'),
    reset
  }
  const act = (id, action) => mutate(id, actions[action])

  const progress = (id, body) => mutate(id, (session) => {
    const { phase, step, status, error } = body || {}
    if (!Number.isInteger(phase) || !Number.isInteger(step) || phase < 0 || step < 0) {
      throw new HttpError(400, 'phase and step must be non-negative integers')
    }
    if (session.status !== 'running') throw new HttpError(409, `Cannot record progress while ${session.status}`)
    const scenario = getScenario(session.scenarioId)
    if (phase >= scenario.phases.length || step > scenario.phases[phase].steps.length) {
      throw new HttpError(400, 'phase/step out of range')
    }
    let next = {
      ...session, currentPhase: phase, currentStep: step,
      completedSteps: Math.max(session.completedSteps, stepIndex(scenario, phase, step)),
      updatedAt: new Date().toISOString()
    }
    if (status === 'completed' && session.loop) {
      // The run is over but the session is not: count it and start again from the top.
      return { ...next, currentPhase: 0, currentStep: 0, completedSteps: 0, run: (session.run || 1) + 1 }
    }
    if (status !== undefined) {
      if (!['completed', 'failed', 'stopped'].includes(status)) throw new HttpError(400, 'status must be completed, failed or stopped')
      next = transition(next, status)
      if (status === 'completed') next.completedSteps = totalSteps(scenario)
    }
    if (error !== undefined) next.error = String(error).slice(0, 2000)
    return next
  })

  const deleteSession = (id) => {
    loadSession(id)
    fs.unlinkSync(sessionFile(id))
    broadcast('walkthrough:session', { id, deleted: true })
  }

  return {
    listScenarios, getScenario, createScenario, updateScenario, deleteScenario, duplicateScenario,
    listSessions, getSession: loadSession, createSession, act, progress, deleteSession
  }
}

module.exports = { createWalkthroughService, transition, reset, TERMINAL }
