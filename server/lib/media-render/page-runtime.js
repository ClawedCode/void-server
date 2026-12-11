/* global document, window */
// Code that runs inside the render page. The harness serializes these functions with
// Function.prototype.toString and declares them as page globals, so each one may only use its own
// arguments, browser globals and the other functions in this file (by name).

// Seeded PRNG (mulberry32): returns a function giving floats in [0, 1)
function createRandom (seed) {
  let state = seed >>> 0
  return function random () {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Virtual time. performance.now, Date, requestAnimationFrame and the timer functions read a clock
// that moves only when the harness calls __virtualTime.advanceTo(ms): due timers fire in time order,
// then the pending animation-frame callbacks run once with the new time. Math.random is seeded.
function installVirtualTime (win, seed) {
  const EPOCH = 946684800000 // 2000-01-01T00:00:00Z, so Date.now() is the same in every run
  const MAX_TIMER_CALLS = 100000
  let now = 0
  let nextId = 1
  const timers = new Map()
  const frames = new Map()

  win.Math.random = createRandom(seed)
  Object.defineProperty(win.performance, 'now', { value: () => now, configurable: true, writable: true })

  const RealDate = win.Date
  function VirtualDate (...args) {
    if (!new.target) return new RealDate(EPOCH + now).toString()
    return args.length ? new RealDate(...args) : new RealDate(EPOCH + now)
  }
  VirtualDate.prototype = RealDate.prototype
  VirtualDate.now = () => EPOCH + Math.floor(now)
  VirtualDate.parse = RealDate.parse
  VirtualDate.UTC = RealDate.UTC
  win.Date = VirtualDate

  const addTimer = (fn, delay, args, repeat) => {
    if (typeof fn !== 'function') return 0
    const id = nextId++
    const ms = Math.max(0, Number(delay) || 0)
    timers.set(id, { fn, args, at: now + ms, every: repeat ? Math.max(1, ms) : 0 })
    return id
  }
  const clear = (id) => { timers.delete(id) }
  win.setTimeout = (fn, delay, ...args) => addTimer(fn, delay, args, false)
  win.setInterval = (fn, delay, ...args) => addTimer(fn, delay, args, true)
  win.clearTimeout = clear
  win.clearInterval = clear
  win.requestAnimationFrame = (fn) => {
    const id = nextId++
    frames.set(id, fn)
    return id
  }
  win.cancelAnimationFrame = (id) => { frames.delete(id) }

  // Earliest timer due by `target` (ties by creation order), or null
  const nextDue = (target) => {
    let best = null
    for (const [id, timer] of timers) {
      if (timer.at > target) continue
      if (!best || timer.at < best.timer.at || (timer.at === best.timer.at && id < best.id)) best = { id, timer }
    }
    return best
  }

  const advanceTo = (target) => {
    if (target < now) throw new Error('Virtual time cannot go backwards')
    let calls = 0
    for (let due = nextDue(target); due; due = nextDue(target)) {
      if (++calls > MAX_TIMER_CALLS) throw new Error('Timers kept rescheduling themselves without letting time pass')
      const { id, timer } = due
      now = Math.max(now, timer.at)
      if (timer.every) timer.at += timer.every
      else timers.delete(id)
      timer.fn.apply(win, timer.args)
    }
    now = target
    const callbacks = [...frames.values()]
    frames.clear()
    for (const fn of callbacks) fn(now)
  }

  win.__virtualTime = { advanceTo, now: () => now }
}

// The harness. Loads the user code for config.kind, then exposes window.__harness.frame(n, t),
// which steps virtual time to t seconds, draws frame n and resolves to { ok, png } (a data: URL)
// or { ok: false, error }. Resolves to { ok: true } once ready or { ok: false, error } when the
// code cannot start. Errors carry { message, line, column } with lines counted in the user code.
function runHarness (config, payload, THREE) {
  const canvas = document.getElementById('stage')
  const { width, height, fps, seed } = config
  const scriptErrors = []
  const USER_FILE = 'user-code.js'

  // Line and column of the innermost user-code frame in a stack trace
  const locate = (stack) => {
    const match = new RegExp(`${USER_FILE}:(\\d+):(\\d+)`).exec(String(stack || ''))
    return match ? { line: Number(match[1]), column: Number(match[2]) } : { line: null, column: null }
  }
  const describe = (err) => ({
    message: err && err.message ? `${err.name && err.name !== 'Error' ? `${err.name}: ` : ''}${err.message}` : String(err),
    ...locate(err && err.stack)
  })

  // A syntax error has no sourceURL yet, but while the user script is being inserted every error is its own
  let insertingUserScript = false
  window.addEventListener('error', (event) => {
    const fromUser = insertingUserScript || String(event.filename || '').endsWith(USER_FILE)
    scriptErrors.push({
      // Chrome words a syntax error in an inserted script as "Failed to execute 'appendChild' ..."
      message: String(event.message || 'Script error').replace(/^Uncaught (Error: )?/, '').replace(/Failed to execute '\w+' on '\w+': /, ''),
      line: fromUser ? event.lineno : null,
      column: fromUser ? event.colno : null
    })
  })

  // Runs code as a classic script named user-code.js; returns the first error it raised, if any
  const runUserScript = (code, exportName) => {
    const before = scriptErrors.length
    const script = document.createElement('script')
    script.textContent = `${code}\n//# sourceURL=${USER_FILE}`
    insertingUserScript = true
    document.head.appendChild(script)
    insertingUserScript = false
    if (scriptErrors.length > before) return { error: scriptErrors[before] }
    const exported = document.createElement('script')
    exported.textContent = `window.__userExport = typeof ${exportName} === 'function' ? ${exportName} : undefined`
    document.head.appendChild(exported)
    if (typeof window.__userExport !== 'function') {
      return { error: { message: `Define a function named ${exportName}`, line: null, column: null } }
    }
    return { fn: window.__userExport }
  }

  const png = () => canvas.toDataURL('image/png')

  const startCanvas = () => {
    const ctx = canvas.getContext('2d')
    const { fn, error } = runUserScript(payload, 'render')
    if (error) return { error }
    return {
      draw: async (t, frame) => {
        ctx.save()
        await fn(ctx, { width, height, t, frame, fps, seed, random: createRandom(seed) })
        ctx.restore()
      }
    }
  }

  const startGlsl = () => {
    const gl = payload.version === '300'
      ? canvas.getContext('webgl2', { preserveDrawingBuffer: true, alpha: false, antialias: false })
      : canvas.getContext('webgl', { preserveDrawingBuffer: true, alpha: false, antialias: false }) ||
        canvas.getContext('webgl2', { preserveDrawingBuffer: true, alpha: false, antialias: false })
    if (!gl) return { error: { message: 'WebGL is not available in the renderer', line: null, column: null } }
    const vertexSource = payload.version === '300'
      ? '#version 300 es\nin vec2 p;\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }'
      : 'attribute vec2 p;\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }'
    const compile = (type, source) => {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      return { shader, log: gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? null : gl.getShaderInfoLog(shader) || 'Compile failed' }
    }
    const vertex = compile(gl.VERTEX_SHADER, vertexSource)
    if (vertex.log) return { error: { message: `Vertex shader: ${vertex.log}`, line: null, column: null } }
    const fragment = compile(gl.FRAGMENT_SHADER, payload.source)
    if (fragment.log) return { error: { message: 'Shader compile failed', shaderLog: fragment.log, line: null, column: null } }
    const program = gl.createProgram()
    gl.attachShader(program, vertex.shader)
    gl.attachShader(program, fragment.shader)
    gl.bindAttribLocation(program, 0, 'p')
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      return { error: { message: `Shader link failed: ${gl.getProgramInfoLog(program)}`, line: null, column: null } }
    }
    gl.useProgram(program)
    // One triangle covering the viewport
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.viewport(0, 0, width, height)

    // Set each active uniform we know by its declared type (a float iFrame works as well as an int)
    const sizes = { [gl.FLOAT]: 1, [gl.FLOAT_VEC2]: 2, [gl.FLOAT_VEC3]: 3, [gl.FLOAT_VEC4]: 4, [gl.INT]: -1 }
    const uniforms = []
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const info = gl.getActiveUniform(program, i)
      if (sizes[info.type]) uniforms.push({ name: info.name, size: sizes[info.type], location: gl.getUniformLocation(program, info.name) })
    }
    const values = (t, frame) => ({
      iResolution: [width, height, 1],
      iTime: [t],
      iTimeDelta: [1 / fps],
      iFrame: [frame],
      iFrameRate: [fps],
      iMouse: [0, 0, 0, 0],
      u_resolution: [width, height],
      u_time: [t]
    })
    return {
      draw: (t, frame) => {
        const current = values(t, frame)
        for (const u of uniforms) {
          const value = current[u.name]
          if (!value) continue
          if (u.size === -1) gl.uniform1i(u.location, Math.round(value[0]))
          else gl[`uniform${u.size}fv`](u.location, Array.from({ length: u.size }, (_, i) => value[i] || 0))
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
    }
  }

  const startThree = async () => {
    window.THREE = THREE
    const { fn, error } = runUserScript(payload, 'setup')
    if (error) return { error }
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(1)
    renderer.setSize(width, height, false)
    const result = await fn({ THREE, renderer, canvas, width, height, fps, seed, random: createRandom(seed) })
    if (!result || !result.scene || !result.camera) {
      return { error: { message: 'setup() must return { scene, camera } (and optionally update(t, frame))', line: null, column: null } }
    }
    return {
      draw: async (t, frame) => {
        if (typeof result.update === 'function') await result.update(t, frame)
        renderer.render(result.scene, result.camera)
      }
    }
  }

  const starters = { canvas: startCanvas, glsl: startGlsl, three: startThree }

  const ready = Promise.resolve()
    .then(() => starters[config.kind]())
    .then((started) => {
      if (started.error) return { ok: false, error: started.error }
      window.__harness = {
        // Timer and animation-frame callbacks run inside advanceTo, so their errors land here too
        frame: (n, t) => Promise.resolve()
          .then(() => { window.__virtualTime.advanceTo(t * 1000) })
          .then(() => started.draw(t, n))
          .then(() => ({ ok: true, png: png() }), (err) => ({ ok: false, error: describe(err) }))
      }
      return { ok: true }
    }, (err) => ({ ok: false, error: describe(err) }))
  return ready
}

module.exports = { createRandom, installVirtualTime, runHarness }
