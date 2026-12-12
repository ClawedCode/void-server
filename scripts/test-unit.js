// Runs core and plugin unit tests with node --test; tolerates a missing plugin tests dir.
const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { checkCleanTree } = require('./lib/clean-tree')

const root = path.join(__dirname, '..')
// Every in-tree plugin's tests/ directory (user-installed plugins live in data/plugins/, not here)
const pluginTestDirs = () => fs.readdirSync(path.join(root, 'plugins'))
  .filter(name => name.startsWith('void-plugin-'))
  .map(name => `plugins/${name}/tests`)
const dirs = ['tests/unit', 'server', ...pluginTestDirs()]

// Unit tests never reach a real Neo4j, model server or IPFS node, whatever the shell exports: they get
// endpoints that refuse connections (port 9). Tests that need one inject a fake.
const OFFLINE = { NEO4J_URI: 'bolt://127.0.0.1:9', OLLAMA_URL: 'http://127.0.0.1:9', IPFS_API_URL: 'http://127.0.0.1:9' }

// Tests never write to the real data/ directory (it holds the owner key, wallets and the audit log):
// unless VOID_DATA_DIR is already set, every test process gets <tmpRoot>/data.
const unitTestEnv = (baseEnv, tmpRoot) => ({
  ...baseEnv,
  ...(tmpRoot ? { VOID_DATA_DIR: path.join(tmpRoot, 'data') } : {}),
  ...OFFLINE
})

const findTestFiles = () => {
  const files = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full) }
      else if (entry.name.endsWith('.test.js')) files.push(full)
    }
  }
  dirs.map(d => path.join(root, d)).filter(fs.existsSync).forEach(walk)
  return files
}

// Before v24.18.0 / v26.2.0 (and on every Node 22 so far) the `--test` runner can misread a child's
// stdout when a pipe chunk ends inside a frame header, failing a random file with "Unable to
// deserialize cloned data" (nodejs/node#62704). CI and the Docker image get the latest Node 24, which has the fix.
const runnerHasFrameFix = ([major, minor]) => major === 24 ? minor >= 18 : major === 26 ? minor >= 2 : major > 26

const runTests = (files, env) => {
  if (!runnerHasFrameFix(process.versions.node.split('.').map(Number))) {
    console.log(`Note: Node ${process.versions.node}'s test runner can fail a random file with "Unable to deserialize cloned data"; use Node 24.18+ or 26.2+ for reliable runs.\n`)
  }
  const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', cwd: root, env })
  return result.status === null ? 1 : result.status
}

const main = () => {
  const files = findTestFiles()
  if (!files.length) {
    console.log('No unit tests found')
    process.exit(0)
  }

  const tmpRoot = process.env.VOID_DATA_DIR ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'void-unit-'))
  const env = unitTestEnv(process.env, tmpRoot)
  // Fails the run if any test created, changed or deleted a file in the checkout (see scripts/lib/clean-tree.js).
  const status = checkCleanTree(root, () => runTests(files, env), { label: 'unit test run' })
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true })
  process.exit(status)
}

if (require.main === module) main()

module.exports = { unitTestEnv, OFFLINE }
