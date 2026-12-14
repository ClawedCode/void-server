// Plays `docker run` of the whisper.cpp image and a native whisper-cli for tests/unit/speech-engine.test.js:
//   node fake-whisper.js <behaviour> <command> ...args
// It finds the recording (the -f path, or the host directory mounted at /work/in) and prints a transcript that
// names its size and the language asked for. behaviour: ok, fail (exit 3), hang, flood (too much output), slow,
// modes (prints the permissions of the job directory, the recording's directory and the recording).
const fs = require('fs')
const path = require('path')

const [behaviour, command, ...args] = process.argv.slice(2)
const valueOf = (flag) => args[args.indexOf(flag) + 1]
const audio = command === 'docker'
  ? path.join(/source=([^,]+),target=\/work\/in,/.exec(args.find(a => a.includes('target=/work/in,')))[1], 'audio.wav')
  : valueOf('-f')
const bytes = fs.statSync(audio).size
const say = () => process.stdout.write(` [BLANK_AUDIO]\n Heard ${bytes} bytes\n in ${valueOf('-l')}.\n`)

const modeOf = (file) => (fs.statSync(file).mode & 0o777).toString(8)

if (behaviour === 'modes') {
  process.stdout.write(`modes ${modeOf(path.dirname(path.dirname(audio)))} ${modeOf(path.dirname(audio))} ${modeOf(audio)}\n`)
} else if (behaviour === 'fail') {
  process.stderr.write(`whisper_init_from_file: failed to load model from ${valueOf('-m')}\n`)
  process.exit(3)
} else if (behaviour === 'hang') {
  setInterval(() => {}, 1000)
} else if (behaviour === 'flood') {
  process.stdout.write('x'.repeat(300 * 1024))
} else if (behaviour === 'slow') {
  setTimeout(say, 300)
} else {
  say()
}
