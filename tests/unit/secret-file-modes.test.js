// Credential files are written owner-only (0600) and secrets-only directories 0700, whatever the
// umask; server/lib/secret-files.js repairs older files at startup and is a no-op on Windows.
// Every service writes into a temp data directory; nothing is contacted.
const { tmpDir } = require('./helpers/tmp-dir')
const dataDir = tmpDir('secret-modes-')
process.env.VOID_DATA_DIR = dataDir
process.env.NEO4J_URI = 'bolt://127.0.0.1:9'
process.env.IPFS_API_URL = 'http://127.0.0.1:9'
process.env.RELAY_URL = 'http://127.0.0.1:9'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { SECRET_FILES, secretDirs, exposedSecretFiles, secureSecretFiles } = require('../../server/lib/secret-files')

const posix = { skip: process.platform === 'win32' && 'file modes are not used on Windows' }
const modeOf = (file) => fs.statSync(file).mode & 0o777
const inData = (...parts) => path.join(dataDir, ...parts)
process.umask(0o022) // the usual default: files the writers do not restrict come out 0644

test('federation identity.json (signing key) is created and rewritten 0600', posix, () => {
  const { loadIdentity, FederationService } = require('../../server/services/federation/federation-service')
  const identity = loadIdentity()
  assert.ok(identity.secretKey)
  assert.equal(modeOf(inData('federation', 'identity.json')), 0o600)
  fs.chmodSync(inData('federation', 'identity.json'), 0o644)
  const service = new FederationService()
  service.identity = identity
  assert.equal(service.setCustomName('renamed').success, true)
  assert.equal(modeOf(inData('federation', 'identity.json')), 0o600)
})

test('federation-session.json (relay session token) is written 0600', posix, () => {
  const { RelayClientService } = require('../../server/services/federation/relay-client-service')
  new RelayClientService().persistSession('session-token', Date.now() + 86400000)
  assert.equal(modeOf(inData('federation-session.json')), 0o600)
})

test('wallets/settings.json (API keys) and .secret-key (wallet encryption key) are written 0600', posix, () => {
  const wallet = require('../../server/services/wallet/wallet-service')
  wallet.saveSettings({ heliusApiKey: 'helius-key', rpcUrl: 'http://127.0.0.1:9/?api-key=x' })
  assert.equal(modeOf(inData('wallets', 'settings.json')), 0o600)
  assert.equal(modeOf(inData('.secret-key')), 0o600)
})

test('ai-providers.json (API keys) and its pre-v2 backup are written 0600', posix, () => {
  const store = require('../../server/services/ai/config-store')
  const dir = tmpDir('secret-modes-ai-')
  fs.writeFileSync(path.join(dir, 'ai-providers.json'), JSON.stringify({ providers: {} }), { mode: 0o644 })
  store.loadAiConfig({ dataDir: dir })
  assert.equal(modeOf(path.join(dir, 'ai-providers.v1.backup.json')), 0o600)
  assert.equal(modeOf(path.join(dir, 'ai-providers.json')), 0o600)
})

test('neo4j.json (database password) is created from the template and saved 0600', posix, () => {
  const { Neo4jService } = require('../../server/services/neo4j-service')
  const neo4j = new Neo4jService()
  assert.equal(modeOf(inData('neo4j.json')), 0o600)
  fs.chmodSync(inData('neo4j.json'), 0o644)
  neo4j.setMemoryEnabled(true)
  assert.equal(modeOf(inData('neo4j.json')), 0o600)
})

test('ipfs.json (Pinata JWT) is created and saved 0600', posix, async () => {
  const ipfs = require('../../server/services/ipfs-service')
  await ipfs.initialize()
  assert.equal(modeOf(inData('ipfs.json')), 0o600)
  fs.chmodSync(inData('ipfs.json'), 0o644)
  await ipfs.saveConfig(await ipfs.loadConfig())
  assert.equal(modeOf(inData('ipfs.json')), 0o600)
})

test('a browser profile directory (cookies, sign-ins) is created 0700', posix, async () => {
  const browsers = require('../../server/services/browser-service')
  const created = await browsers.createBrowser('secret-modes', { autoAssignPort: false })
  assert.equal(created.success, true)
  assert.equal(modeOf(inData('browsers', 'secret-modes')), 0o700)
})

test('secureSecretFiles makes every listed file 0600 and secrets directory 0700, once', posix, (t) => {
  const dir = tmpDir('secret-modes-sweep-', t)
  for (const [rel] of SECRET_FILES) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), 'secret')
    fs.chmodSync(path.join(dir, rel), 0o644)
  }
  fs.mkdirSync(path.join(dir, 'browsers', 'work'), { recursive: true })
  fs.chmodSync(path.join(dir, 'mcp'), 0o755)
  fs.chmodSync(path.join(dir, 'browsers', 'work'), 0o755)
  fs.writeFileSync(path.join(dir, 'browsers', 'browsers.json'), '{}')
  assert.deepEqual(secretDirs(dir), ['mcp', path.join('browsers', 'work')])

  const fixed = secureSecretFiles(dir)
  assert.equal(fixed.length, SECRET_FILES.length + 2)
  for (const [rel] of SECRET_FILES) assert.equal(modeOf(path.join(dir, rel)), 0o600, rel)
  assert.equal(modeOf(path.join(dir, 'mcp')), 0o700)
  assert.equal(modeOf(path.join(dir, 'browsers', 'work')), 0o700)
  assert.equal(modeOf(path.join(dir, 'browsers', 'browsers.json')), 0o644) // not a secret
  assert.deepEqual(fixed.find(e => e.path === 'federation/identity.json'), { path: 'federation/identity.json', what: 'federation signing key', mode: 0o644, wanted: 0o600 })
  assert.deepEqual(secureSecretFiles(dir), [])
  assert.deepEqual(exposedSecretFiles(dir), [])
})

test('secureSecretFiles skips missing files, never follows a symlink, and does nothing on Windows', posix, (t) => {
  const dir = tmpDir('secret-modes-skip-', t)
  assert.deepEqual(secureSecretFiles(dir), [])
  const outside = path.join(tmpDir('secret-modes-outside-', t), 'elsewhere.json')
  fs.writeFileSync(outside, '{}')
  fs.chmodSync(outside, 0o644)
  fs.symlinkSync(outside, path.join(dir, 'neo4j.json'))
  assert.deepEqual(secureSecretFiles(dir), [])
  assert.equal(modeOf(outside), 0o644)

  fs.writeFileSync(path.join(dir, 'secrets.json'), '{}')
  fs.chmodSync(path.join(dir, 'secrets.json'), 0o644)
  assert.deepEqual(secureSecretFiles(dir, { platform: 'win32' }), [])
  assert.equal(modeOf(path.join(dir, 'secrets.json')), 0o644)
})
