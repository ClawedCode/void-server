// Launch shim for training processes: `node launch.js <exit.json> -- <file> [args...]`.
//
// The job manager starts this detached (its own process group) with stdout and stderr going to the job's log
// file, so training survives a server restart. It runs the command without a shell, forwards SIGTERM/SIGINT to
// it, and when the command ends writes { code, signal, endedAt } to exit.json (temp file + rename). The job
// manager reads that file to finish the job, even after a restart, when it is no longer the parent process.
const { spawn } = require('child_process')
const fs = require('fs')

const [exitFile, separator, file, ...args] = process.argv.slice(2)
if (!exitFile || separator !== '--' || !file) {
  console.error('usage: launch.js <exit.json> -- <file> [args...]')
  process.exit(2)
}

const writeExit = (record) => {
  const temp = `${exitFile}.tmp`
  fs.writeFileSync(temp, JSON.stringify({ ...record, endedAt: new Date().toISOString() }), { mode: 0o600 })
  fs.renameSync(temp, exitFile)
}

const child = spawn(file, args, { stdio: 'inherit', shell: false, windowsHide: true })

child.on('error', (error) => {
  console.error(`launch failed: ${error.code || error.message}`)
  writeExit({ code: 127, signal: null, error: error.code || 'spawn-error' })
  process.exit(127)
})

child.on('exit', (code, signal) => {
  writeExit({ code, signal })
  process.exit(code ?? 1)
})

// The whole group usually gets the signal; forwarding covers a signal sent to this process alone.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, () => { if (child.exitCode === null) child.kill(sig) })
}
