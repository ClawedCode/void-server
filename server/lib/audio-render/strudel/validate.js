// Static checks of Strudel code before an offline render or a live preview. The code is a Strudel program
// as the Strudel REPL runs it (JavaScript with mini-notation strings, `$:` blocks, setcps); see
// docs/MEDIA.md "Strudel" for the contract. Like the Tone.js checks these explain up front what cannot
// work without the network; the sandbox (CSP, aborted requests, the page's fetch that only answers from
// the inline sample map) is what keeps the page off the network.
const {
  scanSource, syntaxErrors, matchAll, assertCodeInput, stringProblem, byPosition, NETWORK_RULES, REMOTE_URL, SAMPLE_FILE
} = require('../validate')

// Sample files from the data directory: 'samples/<file>' names data/audio/samples/<file>
const LOCAL_SAMPLE = /^samples\/([A-Za-z0-9][A-Za-z0-9._-]{0,126})$/
// Strudel's shortcuts that load sample banks or sounds from the network
const REMOTE_PREFIX = /^\s*(?:github|shabda):/i
const INLINE_AUDIO = /^data:audio\//i

const DENYLIST = [
  ...NETWORK_RULES,
  [/\bsamples\s*\(\s*(?!\{)/g, 'sample-bank', 'samples() takes an inline map here: samples({ name: \'data:audio/wav;base64,...\' or \'samples/<file>\' }); banks loaded by URL or github: are refused'],
  [/\b(?:fetchSampleMap|registerSamplesPrefix|registerSampleSource|loadBuffer|tables)\s*\(/g, 'sample-bank', 'Loading sounds or wavetables by URL is not available: put sample files in data/audio/samples or inline them'],
  [/\b(?:registerWorklet|loadWorklets|worklet)\s*\(/g, 'worklet', 'Custom AudioWorklets cannot be loaded during an offline render'],
  [/\b(?:loadCsound|loadOrc|loadcsound)\b|\.\s*csound\s*\(/g, 'csound', 'Csound is not part of the Strudel build installed here'],
  [/\.\s*(?:midi|osc|mqtt|serial)\s*\(/g, 'output', 'MIDI, OSC, MQTT and serial outputs do not reach the rendered audio: use sounds (synths or samples)'],
  [/\bspeak\s*\(|\.\s*speak\b/g, 'speech', 'Speech synthesis cannot be rendered offline'],
  [/\bgetAudioDevices\s*\(/g, 'input-device', 'Audio devices are not available during an offline render']
]
const WARNINGS = [
  [/\bset(?:Timeout|Interval)\s*\(/g, 'wall-clock-timer', 'setTimeout/setInterval run on the wall clock, not the render clock: shape time with patterns instead'],
  [/\b(?:mouse[xXyY]|keyDown|whenKey)\b/g, 'interactive', 'Mouse and keyboard input stay at their resting value in a render']
]

/**
 * Static checks of Strudel code. sampleExists(file) says whether data/audio/samples/<file> is there.
 * -> { ok, errors, warnings, samples: [file names used from data/audio/samples] }, each problem
 * { line, column, code, message }.
 */
const checkStrudelCode = async (code, { sampleExists = async () => false } = {}) => {
  assertCodeInput(code)
  const syntax = syntaxErrors(code)
  if (syntax.length) return { ok: false, errors: syntax, warnings: [], samples: [] }

  const { masked, strings } = scanSource(code)
  const errors = matchAll(masked, code, DENYLIST)
  const samples = new Set()
  for (const s of strings) {
    const local = LOCAL_SAMPLE.exec(s.value)
    const sampleLike = (local && SAMPLE_FILE.test(s.value)) || INLINE_AUDIO.test(s.value)
    if (sampleLike && s.quote !== "'") {
      errors.push(stringProblem(s, 'sample-quotes', 'Write sample files in single quotes: Strudel reads double-quoted and backtick strings as mini-notation'))
    } else if (REMOTE_URL.test(s.value) || REMOTE_PREFIX.test(s.value)) {
      errors.push(stringProblem(s, 'remote-url', 'Remote URLs and sample banks cannot be loaded: the render has no network'))
    } else if (local && SAMPLE_FILE.test(s.value)) {
      if (await sampleExists(local[1])) samples.add(local[1])
      else errors.push(stringProblem(s, 'sample-missing', 'No such file in data/audio/samples: upload it in Audio › Samples'))
    } else if (SAMPLE_FILE.test(s.value)) {
      errors.push(stringProblem(s, 'sample-file', 'Sample files must be inline data: URLs or files in data/audio/samples written as \'samples/<file>\''))
    } else if (/\bgm_[a-z]/i.test(s.value)) {
      // General MIDI soundfonts are not part of the build
      errors.push(stringProblem(s, 'soundfont', 'General MIDI soundfonts are not installed here: use a synth (sine, sawtooth, square, triangle, supersaw) or samples'))
    }
  }
  errors.sort(byPosition)
  return { ok: errors.length === 0, errors, warnings: matchAll(masked, code, WARNINGS).sort(byPosition), samples: [...samples] }
}

// Where a piece of code refers to data/audio/samples files as 'samples/<file>', read with the scanner the
// checks and the renderer use (so escapes are read as JavaScript reads them, and comments are not code), in
// any quotes, so a file is counted even where the checks would refuse the quoting -> [{ name, start, end }],
// start and end being the string's text in the code (between its quotes)
const sampleRefsIn = (code) => scanSource(code).strings.flatMap(s => {
  const local = LOCAL_SAMPLE.exec(s.value)
  return local && SAMPLE_FILE.test(s.value) ? [{ name: local[1], start: s.start, end: s.end }] : []
})

// The file names of sampleRefsIn
const sampleNamesIn = (code) => new Set(sampleRefsIn(code).map(ref => ref.name))

module.exports = { checkStrudelCode, sampleNamesIn, sampleRefsIn, LOCAL_SAMPLE }
