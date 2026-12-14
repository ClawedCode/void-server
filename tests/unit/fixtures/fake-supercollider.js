// Stands in for `docker run <image> ...`, `sclang` and `scsynth` in the SuperCollider engine tests, so
// they need neither Docker nor SuperCollider. Run as: node fake-supercollider.js <command> <args...>.
// What it does depends on a "// FAKE: <behaviour>" comment in the piece:
//   ok (default)  score, then audio: a 0.5 sine on every channel (sample i of the stream is 0.5 sin(i / 10))
//   syntax        sclang's parse error report for line 2, char 5
//   error         a runtime error event
//   warn          an events-after-end warning, and a scsynth failure line, then audio
//   short         only half the audio
//   flood         endless audio (overflow)
//   hang          never finishes (timeout)
//   oom           exits 137, as a container killed for memory
//   forge         (docker) bytes on the audio stream before render.sh's marker
//   nomarker      (docker) audio without the marker
//   crash         (sclang) exits 3 printing its working directory and the home directory
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const [command, ...args] = process.argv.slice(2)
const log = (line) => process.stderr.write(`${line}\n`)

const behaviour = (piecePath) => (/\/\/ FAKE: (\w+)/.exec(fs.readFileSync(piecePath, 'utf8')) || [null, 'ok'])[1]

const sclangOutput = (mode, write = process.stdout) => {
  const out = (line) => write.write(`${line}\n`)
  out('compiling class library...')
  if (mode === 'syntax') {
    out('ERROR: syntax error, unexpected \')\'')
    out('  in interpreted text')
    out('  line 2 char 5:')
    out('VOID-EVENT|syntax')
    return 1
  }
  if (mode === 'error') { out('VOID-EVENT|error|Message \'foo\' not understood.'); return 1 }
  if (mode === 'warn') out('VOID-EVENT|warning|events-after-end|1 score entry starts after the end of the render (1.0 s) and was left out')
  out('VOID-EVENT|score|3')
  return 0
}

const writeAudio = (fd, mode, sampleRate, channels, durationSec, done, prefix = Buffer.alloc(0)) => {
  // A one-block preroll, the piece, then the rest of the last block (or only half the piece)
  const piece = Math.round(durationSec * sampleRate)
  const frames = 64 + (mode === 'short' ? Math.round(piece / 2) : piece + 64)
  const buf = Buffer.alloc(Math.max(0, frames) * channels * 4)
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) buf.writeFloatLE(0.5 * Math.sin(i / 10), (i * channels + c) * 4)
  const stream = fs.createWriteStream(null, { fd })
  if (mode === 'flood') {
    const pump = () => { while (stream.write(buf)) { /* until the pipe is full */ } stream.once('drain', pump) }
    stream.on('error', () => process.exit(1))
    return pump()
  }
  stream.end(Buffer.concat([prefix, buf]), done)
}

const hang = () => setInterval(() => {}, 1000)

if (command === 'docker') {
  // docker run ... --mount type=bind,source=<dir>,target=/work/in,readonly ... <image> <dur> <rate> <ch> <seed> <limit>
  const mount = args[args.indexOf('--mount') + 1]
  const inputDir = /source=([^,]+)/.exec(mount)[1]
  const [durationSec, sampleRate, channels] = args.slice(-5).map(Number)
  const mode = behaviour(path.join(inputDir, 'piece.scd'))
  if (mode === 'hang') hang()
  else if (mode === 'oom') { log('Killed'); process.exit(137) } else {
    const code = sclangOutput(mode, process.stderr)
    if (code) process.exit(code)
    if (mode === 'warn') log('FAILURE IN SERVER /s_new SynthDef not found')
    // As render.sh: a random marker on stderr and at the start of the audio stream
    const marker = crypto.randomBytes(16).toString('hex')
    log(`VOID-EVENT|audio|${marker}`)
    const prefix = mode === 'nomarker' ? Buffer.alloc(0) : Buffer.from(`${mode === 'forge' ? 'forged bytes' : ''}${marker}`)
    writeAudio(1, mode, sampleRate, channels, durationSec, () => process.exit(0), prefix)
  }
} else if (command.endsWith('sclang')) {
  // sclang build-score.scd <piece> <score.osc> <durationSec> <seed> <sampleRate> <channels>
  const [, piece, score] = args
  const mode = behaviour(piece)
  if (mode === 'crash') {
    process.stdout.write(`cannot open ${process.cwd()}/score.osc under ${require('os').homedir()}\n`)
    process.exit(3)
  }
  if (mode === 'hang') hang()
  else {
    const code = sclangOutput(mode)
    if (!code) fs.writeFileSync(score, `${JSON.stringify(args.slice(3))}\n`)
    process.exit(code)
  }
} else if (command.endsWith('scsynth')) {
  // scsynth ... -N <score.osc> _ /dev/fd/3 <sampleRate> raw float
  const score = args[args.indexOf('-N') + 1]
  const [durationSec, , sampleRate, channels] = JSON.parse(fs.readFileSync(score, 'utf8')).map(Number)
  const piece = path.join(path.dirname(score), 'piece.scd')
  writeAudio(3, behaviour(piece), sampleRate, channels, durationSec, () => process.exit(0))
} else {
  log(`fake-supercollider: unknown command ${command}`)
  process.exit(2)
}
