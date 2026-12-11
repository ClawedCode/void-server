// Synthetic data/ directories for the snapshot tests. Never point these at a real data directory:
// every key, wallet and secret here is fake.
const fs = require('fs')
const os = require('os')
const path = require('path')

// Files a snapshot must keep (relative to data/).
const KEPT = {
  '.owner-key': 'f'.repeat(64),
  '.secret-key': 'fake-secret-key-for-tests',
  'secrets.json': '{"version":1,"secrets":{}}',
  'wallets/wallets.json': '{"wallets":[{"name":"fake","encryptedSeed":"not-a-real-seed"}]}',
  'chats/c1.json': '{"id":"c1","messages":[]}',
  'prompts/templates.json': '{}',
  'ai-providers.json': '{}',
  'backup.json': '{}',
  'plugins/void-plugin-x/settings.json': '{"on":true}',
  'neo4j.json': '{"uri":"bolt://127.0.0.1:9"}',
  'ipfs/pins.json': '[]',
  'models/id_ed25519': 'fake ssh key',
  'browsers/p1/Default/Preferences': '{}',
  'scheduler/state.json': '{}'
}

// Files a snapshot must leave out.
const JUNK = {
  'logs/server.log': 'log line',
  'debug.log': 'log line',
  'cache/harness-cwd/f': 'cached',
  '.cache/f': 'cached',
  'tmp/scratch': 'temp',
  'chats/c1.json.123.0.tmp': 'temp',
  'chats/.c1.json.swp': 'temp',
  'plugins/void-plugin-x/node_modules/dep/index.js': 'module.exports = 1',
  'backups/neo4j/backup_2026-01-01T00-00-00.json': '{}',
  'ipfs/temp/blob': 'temp',
  'neo4j/data/store': 'graph store',
  'models/models/blobs/sha256-abc': 'model weights',
  'browsers/p1/Default/Cache/data_0': 'cached',
  'browsers/p1/Default/Code Cache/js/x': 'cached',
  '.DS_Store': 'finder',
  'scheduler/locks/backup.lock': '{}',
  'migrations/.lock': '{}'
}

const tempDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

const writeFiles = (dir, files) => {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(dir, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
}

// A fresh <tmp>/data with KEPT and JUNK files; .owner-key is 0600 like the real one.
const makeDataDir = () => {
  const base = tempDir('void-snap-')
  const dataDir = path.join(base, 'data')
  writeFiles(dataDir, KEPT)
  writeFiles(dataDir, JUNK)
  fs.chmodSync(path.join(dataDir, '.owner-key'), 0o600)
  fs.chmodSync(path.join(dataDir, 'chats/c1.json'), 0o640)
  return { base, dataDir }
}

// Every regular file under dir, as sorted posix paths relative to it.
const listFiles = (dir, rel = '') => fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((entry) => {
  const child = rel ? `${rel}/${entry.name}` : entry.name
  return entry.isDirectory() ? listFiles(dir, child) : [child]
}).sort()

module.exports = { KEPT, JUNK, tempDir, writeFiles, makeDataDir, listFiles }
