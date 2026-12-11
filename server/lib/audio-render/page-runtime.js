/* global document, window */
// Code that runs inside the audio render page. The harness serializes these functions with
// Function.prototype.toString, so each may only use its own arguments, browser globals and the other
// page functions the harness declares (createRandom from ../media-render/page-runtime.js).

// Before Tone.js loads: Math.random is seeded (Tone's noise and the user's randomness repeat run to run)
// and animation frames never fire, since nothing is drawn (Tone.Draw callbacks and visuals stay idle).
function installAudioSandbox (win, seed) {
  win.Math.random = createRandom(seed) // eslint-disable-line no-undef
  let nextFrame = 1
  win.requestAnimationFrame = () => nextFrame++
  win.cancelAnimationFrame = () => {}
}

// Inserts the user code (as an async function, wrapped like validate.js does) and exposes
// window.__audioHarness: render() runs it inside Tone.Offline and resolves to { ok, length, sampleRate,
// channels, pageErrors } or { ok: false, error }; progress() is 0..1; chunk(channel, start, count) is
// base64 of that slice's Float32 bytes. Resolves to { ok: true } once the code is in place, or
// { ok: false, error }. Errors carry { message, line, column } counted in the user code.
function runAudioHarness (config, code, RealTone) {
  const { userFile, wrapPrefix, durationSec, sampleRate, channels } = config
  const pageErrors = []

  const locate = (stack) => {
    const match = new RegExp(`${userFile}:(\\d+):(\\d+)`).exec(String(stack || ''))
    if (!match) return { line: null, column: null }
    const line = Number(match[1])
    return { line, column: Number(match[2]) - (line === 1 ? wrapPrefix.length : 0) }
  }
  const describe = (err) => ({
    message: err && err.message ? `${err.name && err.name !== 'Error' ? `${err.name}: ` : ''}${err.message}` : String(err),
    ...locate(err && err.stack)
  })

  // While the user script is being inserted every error is its own (a syntax error has no file name yet)
  let inserting = false
  window.addEventListener('error', (event) => {
    const fromUser = inserting || String(event.filename || '').endsWith(userFile)
    pageErrors.push({
      message: String(event.message || 'Script error').replace(/^Uncaught (Error: )?/, ''),
      line: fromUser ? event.lineno : null,
      column: fromUser ? event.colno : null
    })
  })
  window.addEventListener('unhandledrejection', (event) => { pageErrors.push(describe(event.reason)) })

  if (!RealTone || typeof RealTone.Offline !== 'function') {
    return Promise.resolve({ ok: false, error: { message: 'Tone.js could not be loaded', line: null, column: null } })
  }

  // Tone's deprecated globals (Tone.Transport, Tone.Destination, ...) are fixed to the context Tone
  // started with; the code sees a Tone whose globals follow the current one, so inside the render they
  // are the offline context's. Tone.start() resolves at once: an offline render needs no user gesture.
  const current = { Transport: 'getTransport', Destination: 'getDestination', Master: 'getDestination', Listener: 'getListener', Draw: 'getDraw', context: 'getContext' }
  window.Tone = new Proxy(RealTone, {
    get (target, name) {
      if (Object.prototype.hasOwnProperty.call(current, name)) return target[current[name]]()
      if (name === 'start') return () => Promise.resolve()
      return target[name]
    }
  })

  const before = pageErrors.length
  const script = document.createElement('script')
  script.textContent = `window.__audioMain = ${wrapPrefix}${code}\n})\n//# sourceURL=${userFile}`
  inserting = true
  document.head.appendChild(script)
  inserting = false
  if (pageErrors.length > before) return Promise.resolve({ ok: false, error: pageErrors.splice(before)[0] })
  const main = window.__audioMain

  let offline = null
  let rendered = null
  window.__audioHarness = {
    render: () => RealTone.Offline(async (context) => {
      offline = context
      await main()
      // Library tracks set up their instruments in initToneJsEngine and leave starting the Transport to the player
      if (typeof window.initToneJsEngine === 'function') await window.initToneJsEngine()
      if (context.transport.state !== 'started') context.transport.start(0)
    }, durationSec, channels, sampleRate).then((buffer) => {
      rendered = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c))
      return { ok: true, length: buffer.length, sampleRate: buffer.sampleRate, channels: rendered.length, pageErrors: pageErrors.slice() }
    }, (err) => ({ ok: false, error: describe(err) })),

    // Tone's clock first schedules every event (its currentTime), then the browser renders (the raw context's)
    progress: () => {
      if (!offline) return 0
      const scheduled = Math.min(1, offline.currentTime / durationSec)
      const audio = Math.min(1, offline.rawContext.currentTime / durationSec)
      return (scheduled + audio) / 2
    },

    chunk: (channel, start, count) => {
      const part = rendered[channel].subarray(start, start + count)
      const bytes = new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
      let binary = ''
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
      return window.btoa(binary)
    }
  }
  return Promise.resolve({ ok: true })
}

module.exports = { installAudioSandbox, runAudioHarness }
