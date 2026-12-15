/**
 * Plugin bus (the `bus` capability): typed request/response and events between plugins.
 *
 * What a plugin may do is fixed by its manifest's "bus" section (server/lib/plugin-bus-manifest.js): it handles
 * only the methods it `provides`, emits only the events it `emits`, calls only the methods it lists in `requests`
 * and hears only the events it lists in `subscribes`. Both ends must declare a link for it to work, so every
 * connection between two plugins is visible in their manifests and on the Plugins page.
 *
 * Only data crosses: every request, response and event payload is copied through JSON (at most 64 KiB) and
 * checked against the provider's schema, so no function, object reference or prototype of one plugin ever
 * reaches another, and a plugin's ctx services never leave it. The bus binds each endpoint to the plugin it was
 * made for; a handler learns who called it from the bus (`from`), which the caller cannot set.
 *
 * Bounds: a request times out after 5 s by default (the caller may ask for 100 ms to 30 s); each plugin may have
 * 8 requests in flight and send 120 requests and 120 events a minute; an event listener may have 32 deliveries
 * waiting. Errors reach the caller as HttpErrors with a `code`:
 *
 *   not-loaded 403, undeclared 403, unknown-method 404, unavailable 503, rate-limited 429, too-large 413,
 *   invalid-input 400, invalid-payload 400, timeout 504, rejected (the handler's own 4xx), handler-error 502,
 *   invalid-output 502
 *
 * A handler's 4xx HttpError reaches the caller with its message (cut to 200 characters); any other failure is
 * reported as "<ref> failed" and logged by code only. port() hands out a MessagePort speaking the same API to a
 * worker thread (bus-client.js is the thread's side), with the same checks on this side of the port.
 */
const path = require('path')
const { MessageChannel } = require('worker_threads')
const { HttpError } = require('../../lib/http-error')
const { validate } = require('../../lib/json-shape')
const { parseRef, shortName: shortOf } = require('../../lib/plugin-bus-manifest')

const LIMITS = Object.freeze({
  maxPayloadBytes: 64 * 1024,
  defaultTimeoutMs: 5000,
  minTimeoutMs: 100,
  maxTimeoutMs: 30_000,
  requestsPerMinute: 120,
  eventsPerMinute: 120,
  maxInFlight: 8,
  maxQueuedDeliveries: 32
})
const WINDOW_MS = 60_000
const CLIENT_PATH = path.join(__dirname, 'bus-client.js')

const busError = (status, code, message) => Object.assign(new HttpError(status, message), { code })
const errorCode = (err) => (typeof err?.code === 'string' && /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(err.code) ? err.code : err?.name || 'error')

// A deep copy through JSON, bounded in size: only plain data survives
function copyOf (value, what, maxBytes) {
  let json
  try {
    json = JSON.stringify(value)
  } catch {
    throw busError(400, `invalid-${what}`, `${what} must be plain JSON data`)
  }
  if (json === undefined) throw busError(400, `invalid-${what}`, `${what} must be plain JSON data`)
  if (Buffer.byteLength(json) > maxBytes) throw busError(413, 'too-large', `${what} is larger than ${maxBytes} bytes`)
  return { json, value: JSON.parse(json) }
}

function createPluginBus ({ now = Date.now, log = (line) => console.log(line), limits: overrides = {} } = {}) {
  const limits = { ...LIMITS, ...overrides }
  // plugin name -> { decl, handlers: Map, listeners: Map, inFlight, sent: { requests: [], events: [] }, waiting: Map }
  const plugins = new Map()
  // link key -> { calls, errors, dropped, lastAt, lastError }
  const stats = new Map()

  const linkKey = (kind, source, target, name) => `${kind}:${source}>${target}:${name}`
  const count = (kind, source, target, name, outcome) => {
    const key = linkKey(kind, source, target, name)
    const entry = stats.get(key) || { calls: 0, errors: 0, dropped: 0, lastAt: null, lastError: null }
    if (outcome === 'dropped') entry.dropped += 1
    else entry.calls += 1
    if (outcome !== 'ok' && outcome !== 'dropped') {
      entry.errors += 1
      entry.lastError = outcome
    }
    entry.lastAt = new Date(now()).toISOString()
    stats.set(key, entry)
  }

  // True when this call fits in the plugin's one-minute window (and records it)
  const allow = (entry, kind, perMinute) => {
    const t = now()
    entry.sent[kind] = entry.sent[kind].filter(at => t - at < WINDOW_MS)
    if (entry.sent[kind].length >= perMinute) return false
    entry.sent[kind].push(t)
    return true
  }

  /** Called by the loader before a plugin's server entry runs: its normalized manifest "bus" section. */
  function register (pluginName, decl) {
    plugins.set(pluginName, {
      decl,
      handlers: new Map(),
      listeners: new Map(),
      inFlight: 0,
      sent: { requests: [], events: [] },
      waiting: new Map()
    })
  }

  /** A disabled, uninstalled or failed plugin leaves the bus at once: its handlers and listeners go with it. */
  const unregister = (pluginName) => plugins.delete(pluginName)

  const clear = () => {
    plugins.clear()
    stats.clear()
  }

  // The live entry of a plugin calling the bus. An endpoint is bound to the entry of the load it was made for
  // (`bound`), so once the plugin is unloaded or reloaded, code of the old load is refused even though it still runs.
  const caller = (pluginName, bound) => {
    const entry = plugins.get(pluginName)
    if (!entry || (bound && entry !== bound)) throw busError(403, 'not-loaded', `${pluginName} is not loaded`)
    return entry
  }

  async function request (from, bound, ref, input, { timeoutMs } = {}) {
    const self = caller(from, bound)
    if (!self.decl.requests.includes(ref)) {
      throw busError(403, 'undeclared', `${shortOf(from)} does not list "${String(ref).slice(0, 80)}" in bus.requests`)
    }
    const { plugin: target, name: method } = parseRef(ref)
    const fail = (err) => {
      count('request', from, target, method, err.code || 'error')
      throw err
    }
    const provider = plugins.get(target)
    if (!provider) return fail(busError(503, 'unavailable', `${shortOf(target)} is not loaded`))
    const spec = provider.decl.provides[method]
    if (!spec) return fail(busError(404, 'unknown-method', `${shortOf(target)} does not provide "${method}"`))
    const handler = provider.handlers.get(method)
    if (!handler) return fail(busError(503, 'unavailable', `${ref} has no handler yet`))
    if (self.inFlight >= limits.maxInFlight) return fail(busError(429, 'rate-limited', `${shortOf(from)} has ${limits.maxInFlight} requests in flight`))
    if (!allow(self, 'requests', limits.requestsPerMinute)) {
      return fail(busError(429, 'rate-limited', `${shortOf(from)} passed ${limits.requestsPerMinute} bus requests a minute`))
    }
    const wait = timeoutMs === undefined
      ? limits.defaultTimeoutMs
      : Math.min(limits.maxTimeoutMs, Math.max(limits.minTimeoutMs, Number(timeoutMs) || limits.defaultTimeoutMs))

    let payload
    try {
      payload = copyOf(input, 'input', limits.maxPayloadBytes).value
    } catch (err) {
      return fail(err)
    }
    const inputProblem = validate(spec.input, payload, 'input')
    if (inputProblem) return fail(busError(400, 'invalid-input', inputProblem))

    self.inFlight += 1
    const controller = new AbortController()
    let timer = null
    const timedOut = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(busError(504, 'timeout', `${ref} did not answer within ${wait} ms`))
      }, wait)
    })
    const answered = Promise.resolve().then(() => handler(payload, { from: shortOf(from), signal: controller.signal }))
    answered.catch(() => {}) // a late rejection after the timeout is not an unhandled rejection
    const outcome = await Promise.race([answered, timedOut]).then(
      (output) => ({ output }),
      (err) => ({ err })
    )
    clearTimeout(timer)
    self.inFlight -= 1

    if (outcome.err) {
      const err = outcome.err
      if (err.code === 'timeout' && err.status === 504) return fail(err)
      if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 500) {
        return fail(busError(err.status, 'rejected', String(err.message || 'rejected').slice(0, 200)))
      }
      log(`⚠️ Bus: ${ref} failed for ${shortOf(from)} (${errorCode(err)})`)
      return fail(busError(502, 'handler-error', `${ref} failed`))
    }
    let output
    let outputProblem
    try {
      output = copyOf(outcome.output, 'output', limits.maxPayloadBytes).value
      outputProblem = validate(spec.output, output, 'output')
    } catch (err) {
      outputProblem = err.message
    }
    if (outputProblem) {
      log(`⚠️ Bus: ${ref} answered ${shortOf(from)} with output that does not match its schema`)
      return fail(busError(502, 'invalid-output', `${ref} answered with invalid output: ${outputProblem}`))
    }
    count('request', from, target, method, 'ok')
    return output
  }

  function handle (pluginName, bound, method, handler) {
    const self = caller(pluginName, bound)
    if (!Object.hasOwn(self.decl.provides, method)) {
      throw busError(403, 'undeclared', `${shortOf(pluginName)} does not list "${String(method).slice(0, 48)}" in bus.provides`)
    }
    if (handler === null) return self.handlers.delete(method)
    if (typeof handler !== 'function') throw new HttpError(400, 'bus.handle needs a handler function')
    self.handlers.set(method, handler)
  }

  function emit (pluginName, bound, event, payload) {
    const self = caller(pluginName, bound)
    const spec = self.decl.emits[event]
    if (!spec) throw busError(403, 'undeclared', `${shortOf(pluginName)} does not list "${String(event).slice(0, 48)}" in bus.emits`)
    if (!allow(self, 'events', limits.eventsPerMinute)) {
      throw busError(429, 'rate-limited', `${shortOf(pluginName)} passed ${limits.eventsPerMinute} bus events a minute`)
    }
    const { json, value } = copyOf(payload, 'payload', limits.maxPayloadBytes)
    const problem = validate(spec.payload, value, 'payload')
    if (problem) throw busError(400, 'invalid-payload', problem)

    const ref = `${shortOf(pluginName)}.${event}`
    let queued = 0
    for (const [name, entry] of plugins) {
      const listener = entry.decl.subscribes.includes(ref) && entry.listeners.get(ref)
      if (!listener) continue
      const waiting = entry.waiting.get(ref) || 0
      if (waiting >= limits.maxQueuedDeliveries) {
        count('event', pluginName, name, event, 'dropped')
        continue
      }
      entry.waiting.set(ref, waiting + 1)
      queued += 1
      const data = JSON.parse(json) // each listener gets its own copy
      setImmediate(() => {
        // A listener whose plugin left the bus (or that was replaced) before delivery hears nothing
        if (plugins.get(name) !== entry || entry.listeners.get(ref) !== listener) {
          entry.waiting.set(ref, (entry.waiting.get(ref) || 1) - 1)
          return count('event', pluginName, name, event, 'dropped')
        }
        Promise.resolve()
          .then(() => listener(data, { from: shortOf(pluginName), event }))
          .then(
            () => count('event', pluginName, name, event, 'ok'),
            (err) => {
              log(`⚠️ Bus: ${shortOf(name)} failed on ${ref} (${errorCode(err)})`)
              count('event', pluginName, name, event, 'listener-error')
            }
          )
          .finally(() => entry.waiting.set(ref, (entry.waiting.get(ref) || 1) - 1))
      })
    }
    return queued
  }

  function on (pluginName, bound, ref, listener) {
    const self = caller(pluginName, bound)
    if (!self.decl.subscribes.includes(ref)) {
      throw busError(403, 'undeclared', `${shortOf(pluginName)} does not list "${String(ref).slice(0, 80)}" in bus.subscribes`)
    }
    if (typeof listener !== 'function') throw new HttpError(400, 'bus.on needs a listener function')
    self.listeners.set(ref, listener)
    return () => {
      if (self.listeners.get(ref) === listener) self.listeners.delete(ref)
    }
  }

  // A MessagePort for a worker thread of the plugin: the thread's messages run through the same checks, bound to
  // the plugin load the port was made for (a port of an earlier load is refused like the load's own code). Closing
  // the port removes only the handlers and listeners registered through it, never ones a later port or load set.
  function port (pluginName, bound) {
    const entry = caller(pluginName, bound)
    const { port1, port2 } = new MessageChannel()
    const calls = new Map()
    const owned = { handlers: new Map(), offs: [] } // method -> the handler this port registered
    let next = 0
    const post = (msg) => port1.postMessage(msg)
    const toWire = (err) => ({ status: err?.status || 500, code: err?.code || 'error', message: String(err?.message || 'failed').slice(0, 200) })
    const reply = (id, promise) => Promise.resolve().then(promise).then(
      (value) => post({ t: 'reply', id, ok: true, value }),
      (err) => post({ t: 'reply', id, ok: false, error: toWire(err) })
    )
    const callThread = (method, input, { from, signal }) => new Promise((resolve, reject) => {
      const id = ++next
      calls.set(id, { resolve, reject })
      signal.addEventListener('abort', () => calls.delete(id))
      post({ t: 'call', id, method, input, from })
    })

    port1.on('message', (msg) => {
      if (!msg || typeof msg !== 'object') return
      const { t, id } = msg
      if (t === 'request') return reply(id, () => request(pluginName, entry, msg.ref, msg.input, { timeoutMs: msg.timeoutMs }))
      if (t === 'emit') return reply(id, () => emit(pluginName, entry, msg.event, msg.payload))
      if (t === 'handle') {
        return reply(id, () => {
          const handler = (input, meta) => callThread(msg.method, input, meta)
          handle(pluginName, entry, msg.method, handler)
          owned.handlers.set(msg.method, handler)
          return true
        })
      }
      if (t === 'on') {
        return reply(id, () => {
          owned.offs.push(on(pluginName, entry, msg.ref, (payload, meta) => post({ t: 'event', ref: msg.ref, payload, from: meta.from })))
          return true
        })
      }
      if (t === 'result' && calls.has(id)) {
        const { resolve, reject } = calls.get(id)
        calls.delete(id)
        if (msg.ok) resolve(msg.value)
        else reject(Object.assign(new HttpError(msg.error?.status || 500, msg.error?.message || 'failed'), { code: msg.error?.code }))
      }
    })
    port1.on('close', () => {
      for (const [method, handler] of owned.handlers) {
        if (entry.handlers.get(method) === handler) entry.handlers.delete(method)
      }
      owned.offs.forEach(off => off())
      for (const { reject } of calls.values()) reject(busError(503, 'unavailable', 'the worker thread closed its bus port'))
      calls.clear()
    })
    port1.unref()
    return port2
  }

  /**
   * The bus API for one plugin load (ctx.services.bus), made right after register(): its identity is fixed here,
   * never taken from arguments, and it stops working once that load is unregistered or replaced by a reload.
   */
  const forPlugin = (pluginName) => {
    // Not registered: an entry no load has, so every call is refused as not-loaded
    const bound = plugins.get(pluginName) || {}
    return {
      request: (ref, input, options) => request(pluginName, bound, ref, input, options),
      handle: (method, handler) => handle(pluginName, bound, method, handler),
      emit: (event, payload) => emit(pluginName, bound, event, payload),
      on: (ref, listener) => on(pluginName, bound, ref, listener),
      port: () => port(pluginName, bound),
      clientPath: CLIENT_PATH
    }
  }

  /** Declarations, handlers and link counters, for the owner's Connections view. */
  function snapshot () {
    const statsOf = (kind, source, target, name) =>
      stats.get(linkKey(kind, source, target, name)) || { calls: 0, errors: 0, dropped: 0, lastAt: null, lastError: null }
    const list = [...plugins.entries()].sort(([a], [b]) => a.localeCompare(b))
    const links = []
    for (const [name, { decl }] of list) {
      for (const ref of decl.requests) {
        const { plugin: target, name: method } = parseRef(ref)
        const provider = plugins.get(target)
        links.push({
          kind: 'request',
          source: name,
          target,
          name: method,
          declared: Boolean(provider?.decl.provides[method]),
          live: Boolean(provider?.handlers.has(method)),
          ...statsOf('request', name, target, method)
        })
      }
      for (const ref of decl.subscribes) {
        const { plugin: source, name: event } = parseRef(ref)
        const emitter = plugins.get(source)
        links.push({
          kind: 'event',
          source,
          target: name,
          name: event,
          declared: Boolean(emitter?.decl.emits[event]),
          live: plugins.get(name).listeners.has(ref),
          ...statsOf('event', source, name, event)
        })
      }
    }
    return {
      limits,
      plugins: list.map(([name, entry]) => ({
        name,
        provides: Object.entries(entry.decl.provides).map(([method, spec]) => ({
          name: method, description: spec.description, live: entry.handlers.has(method), input: spec.input, output: spec.output
        })),
        emits: Object.entries(entry.decl.emits).map(([event, spec]) => ({ name: event, description: spec.description, payload: spec.payload })),
        requests: entry.decl.requests,
        subscribes: entry.decl.subscribes
      })),
      links
    }
  }

  return { register, unregister, clear, forPlugin, snapshot }
}

let shared = null
/** The server's one plugin bus */
const getPluginBus = () => (shared ??= createPluginBus())

module.exports = { createPluginBus, getPluginBus, CLIENT_PATH }
