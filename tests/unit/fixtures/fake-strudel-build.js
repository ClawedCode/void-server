/* global window, OscillatorNode, GainNode, AudioBufferSourceNode */
// A stand-in for the Strudel browser build (window.strudel) with only the surface the render page uses, so
// the harness can be tested in a real browser without Strudel itself (which is AGPL and never in this
// repository). Its "patterns" are one event per cycle; superdough plays a sine at value.freq, or a sample
// registered with samples({ name: url }) fetched through the page's fetch. Math.random sets each event's
// level, so a seeded page renders the same audio every time.
function fakeStrudel () {
  let context = null
  let log = () => {}
  const sampleUrls = {}

  class Pattern {
    constructor (value) { this.value = value }
    queryArc (begin, end) {
      const haps = []
      for (let cycle = Math.ceil(begin); cycle < end; cycle++) {
        const value = { ...this.value }
        haps.push({ value, duration: 0.5, whole: { begin: { valueOf: () => cycle } }, hasOnset: () => true, ensureObjectValue () {} })
      }
      return haps
    }
  }
  const silence = new Pattern({})
  silence.queryArc = () => []

  const superdough = async (value, time, duration) => {
    const gain = new GainNode(context, { gain: 0.2 + 0.2 * Math.random() })
    gain.connect(context.destination)
    if (value.s) {
      if (!sampleUrls[value.s]) { log(`[superdough] error: sound ${value.s} not found! Is it loaded?`, 'error'); return }
      const bytes = await (await window.fetch(sampleUrls[value.s])).arrayBuffer()
      const source = new AudioBufferSourceNode(context, { buffer: await context.decodeAudioData(bytes) })
      source.connect(gain)
      source.start(time)
      return
    }
    const osc = new OscillatorNode(context, { frequency: value.freq || 440 })
    osc.connect(gain)
    osc.start(time)
    osc.stop(time + duration)
  }

  const repl = ({ onEvalError }) => {
    const scheduler = { cps: 1 }
    return {
      scheduler,
      evaluate: async (code) => {
        const marked = []
        Pattern.prototype.p = function () { marked.push(this); return this }
        const scope = {
          note: (freq) => new Pattern({ freq }),
          sound: (s) => new Pattern({ s }),
          samples: (map) => Object.assign(sampleUrls, map),
          setcps: (cps) => { scheduler.cps = cps }
        }
        try {
          // eslint-disable-next-line no-new-func
          const run = new Function(...Object.keys(scope), `return (async () => { ${code} })()`)
          const result = await run(...Object.values(scope))
          if (marked.length) return marked[marked.length - 1]
          return result instanceof Pattern ? result : silence
        } catch (err) {
          onEvalError(err)
          return undefined
        }
      }
    }
  }

  window.strudel = {
    Pattern,
    silence,
    repl,
    superdough,
    transpiler: (code) => ({ output: code }),
    setAudioContext: (ctx) => { context = ctx },
    setSuperdoughAudioController: () => {},
    setLogger: (fn) => { log = fn },
    evalScope: async () => {},
    registerSynthSounds: async () => {},
    miniAllStrings: () => {},
    initAudio: async () => {}
  }
}

module.exports = { FAKE_STRUDEL_SOURCE: `(${fakeStrudel.toString()})()\n` }
