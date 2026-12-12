// The one way this plugin runs a program: execFile with a program from a fixed list (never one named by a
// request), an argument array of strings and shell: false, so nothing is ever read as shell syntax.
// run(program, args, { cwd, env, stdin, timeout, maxBuffer }) resolves { code, stdout, stderr, truncated }: code is
// the exit code, or the error code (ENOENT, ETIMEDOUT) when the program did not run to the end. It rejects only
// for a program or argument this wrapper refuses. Output past maxBuffer stops the program and sets truncated.
const childProcess = require('child_process')

const PROGRAMS = new Set(['ps', 'git'])

const createRunner = ({ execFile = childProcess.execFile } = {}) => (program, args, options = {}) => new Promise((resolve, reject) => {
  if (!PROGRAMS.has(program)) return reject(new Error(`devtools never runs ${JSON.stringify(program)}`))
  if (!Array.isArray(args) || !args.every(a => typeof a === 'string' && !a.includes('\0'))) {
    return reject(new Error('arguments must be an array of strings without NUL bytes'))
  }
  const { cwd, env, stdin = null, timeout = 15000, maxBuffer = 4 * 1024 * 1024 } = options
  const child = execFile(program, args, { cwd, env, timeout, maxBuffer, windowsHide: true, shell: false }, (error, stdout, stderr) => {
    const truncated = error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
    const timedOut = Boolean(error?.killed) && !truncated
    const code = !error ? 0 : truncated ? 0 : timedOut ? 'ETIMEDOUT' : (error.code ?? 1)
    resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), truncated })
  })
  child.stdin?.on('error', () => {}) // a program that exits without reading stdin
  child.stdin?.end(stdin ?? undefined)
})

module.exports = { createRunner }
