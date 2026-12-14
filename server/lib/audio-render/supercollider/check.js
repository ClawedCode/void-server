// Static checks of SuperCollider (sclang) code before a render, the SuperCollider counterpart of
// ../validate.js. The code contract is in docs/MEDIA.md (SuperCollider). These checks explain early
// what cannot work in a non-real-time render; they are not the security boundary: sclang can build any
// call at run time, and the Docker sandbox (./docker.js) is what contains the code.
const { HttpError } = require('../../http-error')
const { RenderCodeError } = require('../../media-render/runner')
const { LIMITS } = require('../validate')

const OPENERS = { '(': ')', '[': ']', '{': '}' }
const CLOSERS = { ')': '(', ']': '[', '}': '{' }

// [pattern on the code with comments, strings and symbols blanked, code, message]
const DENYLIST = [
  [/\b(?:unixCmd|unixCmdGetStdOut|unixCmdGetStdOutLines|unixCmdInferPID|systemCmd|runInTerminal|setenv|unsetenv)\b|\bPipe\b/g,
    'shell', 'Shell commands cannot run during a render'],
  [/\b(?:File|PathName|SoundFile|CSVFileReader|TabFileReader)\b|\b(?:loadPaths|loadRelative|executeFile|readArchive|writeArchive|resolveRelative)\b|\.\s*load\b/g,
    'file', 'Files cannot be read or written during a render: put everything the piece needs in its code'],
  [/\bBuffer\s*\.\s*(?:read|readChannel|readNoUpdate|cueSoundFile)\b|\bb_(?:allocRead|allocReadChannel|read|readChannel|write)\b|\bDiskIn\b|\bDiskOut\b|\bVDiskIn\b/g,
    'sample-file', 'Sound files cannot be loaded or written during a render: synthesise the sound, or fill a Buffer from the Score ([\\b_alloc, ...] with [\\b_setn, ...] or [\\b_gen, ...])'],
  [/\b(?:NetAddr|OSCFunc|OSCdef|OSCresponder\w*|HTTP\w*)\b|\.\s*(?:sendMsg|sendBundle|sendRaw)\b/g,
    'network', 'The render has no network and no running server to send messages to: put the messages in the Score'],
  [/\b(?:MIDIIn|MIDIOut|MIDIClient|MIDIFunc|MIDIdef|HID\w*|SerialPort)\b|\bSoundIn\b/g,
    'input-device', 'A render has no MIDI, HID, serial or audio input devices'],
  [/\.\s*(?:boot|reboot|waitForBoot|bootSync|quit)\b|\bServer\s*\.\s*(?:killAll|quitAll)\b/g,
    'realtime', 'A render does not boot a server: build the piece as a Score or a Pattern and end the code with it'],
  [/\.\s*play\b/g,
    'realtime', '.play needs a running server: end the code with the Pattern or a Score instead of playing it'],
  [/\.\s*sync\b/g,
    'realtime', 'There is no running server to sync with: the score is built before scsynth starts'],
  [/\bSynth\s*\(|\bSynth\s*\.\s*(?:new|head|tail|before|after|replace|grain)\s*\(/g,
    'realtime', 'Synth(...) starts a synth on a running server: add [\\s_new, ...] entries (or Synth.basicNew(...).newMsg) to the Score']
]
const WARNINGS = [
  [/\bfork\b|\.\s*wait\b|\bwait\s*\(|\b(?:TempoClock|SystemClock|AppClock)\s*\.\s*(?:sched|play)\b/g,
    'wall-clock', 'Routines, waits and clocks run on the wall clock while the score is built, not on the render timeline: put timed events in the Score (or a Pattern)'],
  [/\b(?:Window|ScopeView|FreqScope|Stethoscope|ServerMeter)\b|\.\s*(?:plot|scope|gui|makeWindow|meter|front)\b/g,
    'gui', 'Windows, plots and scopes are not shown during a render']
]
const REMOTE_URL = /^\s*(?:(?:https?|wss?|ftp):)?\/\/[^/\s]/i
const SAMPLE_FILE = /\.(?:mp3|wav|wave|aif|aiff|ogg|oga|flac|m4a|aac|opus|webm|caf|w64)(?:[?#].*)?\s*$/i

const bad = (message) => new HttpError(400, message)

/**
 * Blanks comments (nested block comments included), strings, quoted symbols and character literals
 * ($a, $\n), keeping newlines so offsets and lines stay put. -> { masked, strings, problems }:
 * strings are [{ value, line, column }], problems are unterminated strings and comments.
 */
const scanSclang = (code) => {
  const out = code.split('')
  const strings = []
  const problems = []
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ' }
  let i = 0
  while (i < code.length) {
    const ch = code[i]
    const next = code[i + 1]
    if (ch === '/' && next === '/') {
      const end = code.indexOf('\n', i)
      const stop = end === -1 ? code.length : end
      blank(i, stop)
      i = stop
      continue
    }
    if (ch === '/' && next === '*') {
      let depth = 1
      let k = i + 2
      while (k < code.length && depth > 0) {
        if (code[k] === '/' && code[k + 1] === '*') { depth++; k += 2 } else if (code[k] === '*' && code[k + 1] === '/') { depth--; k += 2 } else k++
      }
      if (depth > 0) problems.push({ offset: i, code: 'syntax', message: 'This /* comment is never closed' })
      blank(i, k)
      i = k
      continue
    }
    if (ch === '$') {
      // A character literal: $a, or an escape such as $\n or $\\
      const width = next === '\\' ? 3 : 2
      blank(i, Math.min(code.length, i + width))
      i += width
      continue
    }
    if (ch === '"' || ch === "'") {
      let k = i + 1
      let value = ''
      while (k < code.length && code[k] !== ch) {
        if (code[k] === '\\') { value += code[k + 1] ?? ''; k += 2; continue }
        value += code[k]
        k++
      }
      if (k >= code.length) problems.push({ offset: i, code: 'syntax', message: `This ${ch === '"' ? 'string' : 'symbol'} is never closed` })
      if (ch === '"' && value) strings.push({ value, offset: i + 1 })
      blank(i + 1, k)
      i = k + 1
      continue
    }
    i++
  }
  return { masked: out.join(''), strings, problems }
}

// 1-based line and column of an offset in the code
const positionOf = (code, offset) => {
  const before = code.slice(0, offset)
  const line = before.split('\n').length
  return { line, column: offset - before.lastIndexOf('\n') }
}

// Unbalanced or mismatched (), [] and {}: what sclang would reject as a parse error
const bracketProblems = (masked) => {
  const stack = []
  const problems = []
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i]
    if (OPENERS[ch]) stack.push({ ch, offset: i })
    else if (CLOSERS[ch]) {
      const open = stack.pop()
      if (!open) problems.push({ offset: i, code: 'syntax', message: `This '${ch}' has no matching '${CLOSERS[ch]}'` })
      else if (open.ch !== CLOSERS[ch]) {
        problems.push({ offset: i, code: 'syntax', message: `Expected '${OPENERS[open.ch]}' to close the '${open.ch}' opened on line ${masked.slice(0, open.offset).split('\n').length}, found '${ch}'` })
        break
      }
    }
  }
  for (const open of stack) problems.push({ offset: open.offset, code: 'syntax', message: `This '${open.ch}' is never closed` })
  return problems
}

const byPosition = (a, b) => (a.line ?? Infinity) - (b.line ?? Infinity) || (a.column ?? 0) - (b.column ?? 0)

/**
 * SuperCollider code -> { ok, errors: [{ line, column, code, message }], warnings: [...] }. A wrong type
 * or a size over the limit is a 400.
 */
const checkCode = (code) => {
  if (typeof code !== 'string') throw bad('code must be a string')
  if (Buffer.byteLength(code) > LIMITS.maxCodeBytes) throw bad(`code is larger than ${LIMITS.maxCodeBytes / 1024} KB`)
  const located = (list) => list.map(({ offset, code: ruleCode, message }) => ({ ...positionOf(code, offset), code: ruleCode, message }))
  const { masked, strings, problems } = scanSclang(code)
  if (!masked.trim() && !problems.length) {
    return { ok: false, errors: [{ line: null, column: null, code: 'empty', message: 'There is no code: end it with a Score, an Array of timed OSC messages or a Pattern' }], warnings: [] }
  }
  const rules = (list) => list.flatMap(([pattern, ruleCode, message]) =>
    [...masked.matchAll(pattern)].map(m => ({ offset: m.index, code: ruleCode, message })))
  const errors = located([
    ...problems,
    ...(problems.length ? [] : bracketProblems(masked)),
    ...rules(DENYLIST),
    ...strings.flatMap(({ value, offset }) => {
      if (REMOTE_URL.test(value)) return [{ offset, code: 'remote-url', message: `Remote URLs cannot be loaded during a render: ${value.slice(0, 80)}` }]
      if (SAMPLE_FILE.test(value)) return [{ offset, code: 'sample-file', message: `Sound files cannot be loaded during a render: ${value.slice(0, 80)}` }]
      return []
    })
  ]).sort(byPosition)
  return { ok: errors.length === 0, errors, warnings: located(rules(WARNINGS)).sort(byPosition) }
}

// checkCode, throwing a RenderCodeError (422) with the first located line when the code cannot render
const assertRenderableCode = (code) => {
  const result = checkCode(code)
  if (result.ok) return result
  const first = result.errors.find(e => e.line) || result.errors[0]
  const where = first.line ? ` (line ${first.line})` : ''
  const more = result.errors.length > 1 ? ` and ${result.errors.length - 1} more problem(s)` : ''
  throw new RenderCodeError(`${first.message}${where}${more}`, { line: first.line, column: first.column, errors: result.errors })
}

module.exports = { checkCode, assertRenderableCode, scanSclang }
