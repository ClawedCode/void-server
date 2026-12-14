/* global document, window, atob, Response, OfflineAudioContext */
// Code that runs inside the Strudel render page. The harness serializes these functions with
// Function.prototype.toString, so each may only use its own arguments and browser globals.

// Before Strudel loads: fetch answers only from the inline sample map (the sample files the code names
// from data/audio/samples, base64 by name) and for data: and blob: URLs; anything else is refused at once,
// as the CSP and the aborted requests would refuse it anyway, but with a message that names the URL.
function installSampleFetch (win, samples) {
  const realFetch = win.fetch.bind(win)
  const bytesOf = (base64) => {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  }
  win.fetch = (input, init) => {
    const url = String(typeof input === 'string' ? input : (input && input.url) || '').replace(/^\.\//, '')
    if (Object.prototype.hasOwnProperty.call(samples, url)) return Promise.resolve(new Response(bytesOf(samples[url])))
    if (/^(?:data|blob):/i.test(url)) return realFetch(input, init)
    return Promise.reject(new TypeError(`The network is off here: ${url.slice(0, 120)}`))
  }
}

// Evaluates the Strudel code the way the Strudel REPL does (transpiler, `$:` blocks, setcps, .play())
// and exposes window.__audioHarness with the same protocol as the Tone.js page: render() schedules every
// event of the first durationSec seconds on an OfflineAudioContext through superdough and resolves
// { ok, length, sampleRate, channels, pageErrors } or { ok: false, error }; progress() is 0..1;
// chunk(channel, start, count) is base64 of that slice's Float32 bytes. Resolves { ok: true } once the
// code has been evaluated to a pattern, or { ok: false, error }.
function runStrudelHarness (config, code, S) {
  const { durationSec, sampleRate, channels, maxEvents } = config
  const pageErrors = []
  const seen = new Set()
  const note = (message) => {
    const text = String(message).slice(0, 300)
    if (seen.has(text) || pageErrors.length >= 20) return
    seen.add(text)
    pageErrors.push({ message: text, line: null, column: null })
  }
  const describe = (err) => ({
    message: err && err.message ? `${err.name && err.name !== 'Error' ? `${err.name}: ` : ''}${err.message}` : String(err),
    line: null,
    column: null
  })
  const fail = (err) => ({ ok: false, error: describe(err) })
  window.addEventListener('error', (event) => note(event.message || 'Script error'))
  window.addEventListener('unhandledrejection', (event) => note(describe(event.reason).message))

  if (!S || typeof S.superdough !== 'function' || typeof S.repl !== 'function') {
    return Promise.resolve({ ok: false, error: { message: 'Strudel could not be loaded', line: null, column: null } })
  }

  // Sounds Strudel cannot play ("sound bd not found") are reported through its loggers, not thrown
  const fromLog = (message, type) => {
    if (type === 'error' || /\berror\b|not found|could not/i.test(String(message))) note(String(message).replace(/^\[[\w ]+\]\s*(?:error:\s*)?/, ''))
  }
  S.setLogger(fromLog)
  document.addEventListener('strudel.log', (event) => fromLog(event.detail && event.detail.message, event.detail && event.detail.type))

  const length = Math.round(durationSec * sampleRate)
  const context = new OfflineAudioContext(channels, length, sampleRate)
  S.setAudioContext(context)
  S.setSuperdoughAudioController(null)

  let evalError = null
  const repl = S.repl({ getTime: () => 0, onSchedule: () => {}, transpiler: S.transpiler, onEvalError: (err) => { evalError = err } })
  // .play() marks a pattern to be heard, as a `$:` block does
  S.Pattern.prototype.play = function () { return this.p('$') }

  let pattern = null
  let scheduled = 0
  let started = false
  let rendered = null

  const ready = (async () => {
    await S.evalScope(S)
    await S.registerSynthSounds()
    S.miniAllStrings()
    await S.initAudio({})
    pattern = await repl.evaluate(code, false)
    if (!pattern) return fail(evalError || new Error('The code could not be evaluated'))
    if (pattern === S.silence) return fail(new Error('The code does not produce a pattern: end it with one, mark patterns with $:, or call .play()'))
    return { ok: true }
  })().catch(fail)

  window.__audioHarness = {
    render: async () => {
      const cps = repl.scheduler.cps
      const haps = pattern.queryArc(0, durationSec * cps, { _cps: cps })
        .filter(hap => hap.hasOnset() && hap.whole.begin.valueOf() / cps < durationSec)
        .sort((a, b) => a.whole.begin.valueOf() - b.whole.begin.valueOf())
      if (haps.length > maxEvents) return fail(new Error(`The pattern has ${haps.length} events in ${durationSec} s; at most ${maxEvents} can be rendered`))
      for (let i = 0; i < haps.length; i++) {
        const hap = haps[i]
        const time = hap.whole.begin.valueOf() / cps
        await Promise.resolve()
          .then(() => { hap.ensureObjectValue(); return S.superdough(hap.value, time, hap.duration / cps, cps, time) })
          .catch((err) => note(describe(err).message))
        scheduled = (i + 1) / haps.length
      }
      scheduled = 1
      started = true
      const buffer = await context.startRendering()
      rendered = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c))
      return { ok: true, length: buffer.length, sampleRate: buffer.sampleRate, channels: rendered.length, pageErrors: pageErrors.slice() }
    },

    progress: () => (scheduled + (started ? Math.min(1, context.currentTime / durationSec) : 0)) / 2,

    chunk: (channel, start, count) => {
      const part = rendered[channel].subarray(start, start + count)
      const bytes = new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
      let binary = ''
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
      return window.btoa(binary)
    }
  }
  const render = window.__audioHarness.render
  window.__audioHarness.render = () => render().catch(fail)
  return ready
}

module.exports = { installSampleFetch, runStrudelHarness }
