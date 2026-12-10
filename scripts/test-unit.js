// Runs core and plugin unit tests with node --test; tolerates a missing plugin tests dir.
const { spawnSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const dirs = ['tests/unit', 'server', 'plugins/void-plugin-mud/tests']
const files = []

const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full) }
    else if (entry.name.endsWith('.test.js')) files.push(full)
  }
}
dirs.map(d => path.join(root, d)).filter(fs.existsSync).forEach(walk)

if (!files.length) {
  console.log('No unit tests found')
  process.exit(0)
}
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', cwd: root })
process.exit(result.status === null ? 1 : result.status)
