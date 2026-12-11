// Runs the Cucumber E2E suite (arguments are passed through) and fails it if it changed the checkout.
const { spawnSync } = require('child_process')
const path = require('path')
const { checkCleanTree } = require('./lib/clean-tree')

const root = path.join(__dirname, '..')

const run = () => {
  // The package exports map hides bin/, so locate it from package.json
  const cucumber = path.join(path.dirname(require.resolve('@cucumber/cucumber/package.json')), 'bin', 'cucumber.js')
  const result = spawnSync(process.execPath, [cucumber, ...process.argv.slice(2)], { stdio: 'inherit', cwd: root })
  return result.status === null ? 1 : result.status
}

process.exit(checkCleanTree(root, run, { label: 'E2E test run' }))
