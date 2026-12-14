// Reading what a SuperCollider render printed and streamed: build-score.scd's VOID-EVENT lines, sclang's
// parse errors (with the line in the user's code), scsynth's failures, and the raw float audio.
const MAX_SERVER_ERRORS = 10

// Log text -> { syntax, error, warnings: [{ code, message }], scored, marker }. The last error wins (the
// code can print anything, but it only ever fools its own render). marker: the last audio marker, which
// render.sh prints after every process the code started is gone.
const parseEvents = (log) => {
  const result = { syntax: false, error: null, warnings: [], scored: false, marker: null }
  for (const line of log.split(/\r?\n/)) {
    if (!line.startsWith('VOID-EVENT|')) continue
    const [, kind, ...fields] = line.split('|')
    if (kind === 'syntax') result.syntax = true
    else if (kind === 'error') result.error = fields.join('|').trim() || 'The code failed'
    else if (kind === 'warning' && fields.length >= 2) result.warnings.push({ code: fields[0], message: fields.slice(1).join('|').trim() })
    else if (kind === 'score') result.scored = true
    else if (kind === 'audio' && /^[0-9a-f]{32}$/.test(fields[0] || '')) result.marker = fields[0]
  }
  return result
}

/**
 * sclang's parse error report -> { message, line, column } (line and column are 1-based, in the user's
 * code: build-score.scd compiles the code on its own as "interpreted text"). sclang prints, e.g.:
 *   ERROR: syntax error, unexpected BADTOKEN, expecting ']'
 *     in interpreted text
 *     line 4 char 8:
 * and sometimes a more specific report, which is preferred:
 *   opening bracket was a '[', but found a ')'
 *     in interpreted text line 4 char 8
 */
const parseSyntaxError = (log) => {
  const lines = log.split(/\r?\n/)
  let line = null
  let column = null
  let message = null
  let detail = null
  lines.forEach((text, i) => {
    const at = /^\s*(?:in interpreted text )?line (\d+) char (\d+)/.exec(text)
    if (at && line === null) {
      line = Number(at[1])
      column = Number(at[2])
    }
    const error = /^ERROR: (.+)$/.exec(text)
    if (error && message === null && !/^(?:Parse error|Command line parse failed)$/i.test(error[1].trim())) message = error[1].trim()
    if (detail === null && i > 0 && /^\s*in interpreted text line \d+ char \d+/.test(text) && lines[i - 1].trim()) detail = lines[i - 1].trim()
  })
  return { message: detail || message || 'The code does not parse', line, column }
}

// scsynth's failures while it rendered (a missing SynthDef, a bad command): kept with the result, like the
// errors a Tone.js render reports without stopping
const parseServerErrors = (log) => {
  const seen = new Set()
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.trim()
    if (/^(?:FAILURE IN SERVER|\*\*\* ERROR|exception in )/i.test(line)) seen.add(line.slice(0, 200))
    if (seen.size >= MAX_SERVER_ERRORS) break
  }
  return [...seen].map(message => ({ message, line: null }))
}

/**
 * Interleaved little-endian float32 samples -> one Float32Array per channel of exactly `frames` samples.
 * scsynth renders whole 64-sample blocks, so the tail past `frames` is dropped; a short stream is padded
 * with silence.
 */
const deinterleave = (audio, channels, frames) => {
  const channelData = Array.from({ length: channels }, () => new Float32Array(frames))
  const available = Math.min(frames, Math.floor(audio.length / (4 * channels)))
  for (let i = 0; i < available; i++) {
    for (let c = 0; c < channels; c++) channelData[c][i] = audio.readFloatLE((i * channels + c) * 4)
  }
  return { channelData, framesReceived: available }
}

module.exports = { parseEvents, parseSyntaxError, parseServerErrors, deinterleave }
