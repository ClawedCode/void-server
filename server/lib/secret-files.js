// The files under the data directory that hold a credential, and the directories that hold nothing
// else. Their writers create them owner-only (files 0600, directories 0700); secureSecretFiles()
// repairs, once at startup, any that an older release, a hand copy or a restore left readable by
// group or others, and `npm run doctor` reports the same list. File modes mean nothing on Windows,
// so both are no-ops there. Only Node built-ins: scripts/doctor.js requires this before npm install.
const fs = require('fs')
const path = require('path')

const SECRET_FILE_MODE = 0o600
const SECRET_DIR_MODE = 0o700

// Data-dir-relative paths, with what each one holds.
const SECRET_FILES = [
  ['.owner-key', 'owner key'],
  ['.owner-password.json', 'owner password hash'],
  ['.owner-sessions.json', 'owner device session hashes'],
  ['.secret-key', 'wallet encryption key'],
  ['secrets.json', 'encrypted named secrets'],
  ['wallets/wallets.json', 'wallet seeds'],
  ['wallets/settings.json', 'Helius/Jupiter API keys and RPC URL'],
  ['federation/identity.json', 'federation signing key'],
  ['federation-session.json', 'relay session token'],
  ['mcp/.key', 'MCP bearer key'],
  ['ai-providers.json', 'AI provider API keys'],
  ['ai-providers.v1.backup.json', 'AI provider API keys (pre-v2 copy)'],
  ['neo4j.json', 'Neo4j password'],
  ['ipfs.json', 'Pinata JWT'],
  ['void-plugin-livecode/keys.json', 'livecode submitter signing key']
]

// Directories that hold only secrets: the MCP key and every browser profile (cookies and sign-ins).
const BROWSERS_DIR = 'browsers'
const secretDirs = (dataDir) => {
  const browsers = path.join(dataDir, BROWSERS_DIR)
  const profiles = fs.existsSync(browsers)
    ? fs.readdirSync(browsers, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(BROWSERS_DIR, e.name))
    : []
  return ['mcp', ...profiles]
}

// lstat, so a symlink is never followed (and never reported): only the data directory's own entries count.
const lstatOf = (file) => (fs.existsSync(file) ? fs.lstatSync(file) : null)

/**
 * Secret files and directories that group or others can access: [{ path, what, mode, wanted }], path
 * relative to dataDir. Empty on Windows.
 */
const exposedSecretFiles = (dataDir, { platform = process.platform } = {}) => {
  if (platform === 'win32') return []
  const entries = [
    ...SECRET_FILES.map(([rel, what]) => ({ rel, what, wanted: SECRET_FILE_MODE, isKind: s => s.isFile() })),
    ...secretDirs(dataDir).map(rel => ({ rel, what: 'secrets directory', wanted: SECRET_DIR_MODE, isKind: s => s.isDirectory() }))
  ]
  return entries.flatMap(({ rel, what, wanted, isKind }) => {
    const stat = lstatOf(path.join(dataDir, rel))
    return stat && isKind(stat) && (stat.mode & 0o077) ? [{ path: rel, what, mode: stat.mode & 0o777, wanted }] : []
  })
}

/** Makes every exposed secret file 0600 and directory 0700; returns what it changed. A no-op on Windows. */
const secureSecretFiles = (dataDir, options) => exposedSecretFiles(dataDir, options).map((entry) => {
  fs.chmodSync(path.join(dataDir, entry.path), entry.wanted)
  return entry
})

module.exports = { SECRET_FILES, secretDirs, exposedSecretFiles, secureSecretFiles }
