// The one way server code runs the pm2 CLI.
// pm2 runs as `node <pm2 bin> ...args` with an argument array and shell: false, so values can
// never be read as shell syntax, and it works the same on Windows (where npx/pm2.cmd need a shell).
// The child inherits process.env: when this server runs under PM2, the daemon sets PM2_HOME in
// our environment, so these commands always reach the daemon that manages this server.
const childProcess = require('child_process')
const fs = require('fs')
const path = require('path')

// Local devDependency. Production images may only have a global pm2 on PATH (see Dockerfile).
const LOCAL_PM2_BIN = path.join(__dirname, '../../node_modules/pm2/bin/pm2')

// A process name, id or 'all'. Must not start with '-' so it cannot be read as a pm2 option.
const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const isValidAppName = (name) => typeof name === 'string' && APP_NAME.test(name)

const createPm2Service = ({
  execFile = childProcess.execFile,
  spawn = childProcess.spawn,
  pm2Bin = fs.existsSync(LOCAL_PM2_BIN) ? LOCAL_PM2_BIN : null
} = {}) => {
  const command = (args) => (pm2Bin ? [process.execPath, [pm2Bin, ...args]] : ['pm2', [...args]])

  // Resolves stdout; rejects with the execFile error.
  const runPm2 = (args, opts = {}) => new Promise((resolve, reject) => {
    const [file, argv] = command(args)
    const options = { windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...opts, shell: false }
    execFile(file, argv, options, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })

  // Returns the ChildProcess (e.g. for streaming `pm2 logs`).
  const spawnPm2 = (args, opts = {}) => {
    const [file, argv] = command(args)
    return spawn(file, argv, { windowsHide: true, ...opts, shell: false })
  }

  // Fire-and-forget restart. Detached and unref'd so it survives this process being restarted.
  const restartApps = (names) => {
    if (!Array.isArray(names) || !names.length || !names.every(isValidAppName)) {
      throw new Error(`Invalid PM2 app name: ${JSON.stringify(names)}`)
    }
    const child = spawnPm2(['restart', ...names], { detached: true, stdio: 'ignore' })
    child.on('error', (error) => console.log(`❌ pm2 restart ${names.join(' ')} failed: ${error.message}`))
    child.unref()
    return child
  }

  return { runPm2, spawnPm2, restartApps }
}

module.exports = { createPm2Service, isValidAppName, ...createPm2Service() }
