// Wallets used to be a plugin that kept its files in plugins/void-plugin-wallet/data/. The copy
// keeps each file's mode, so owner-only (0600) wallet files stay owner-only.
const fs = require('fs')
const path = require('path')
const { moveIfAbsent } = require('./lib/legacy-move')

const FILES = ['wallets.json', 'known-tokens.json', 'settings.json']

module.exports = {
  id: '006-wallets-to-data-dir',
  description: 'Move wallet files from the old wallet plugin directory to data/wallets/',
  up ({ appDir, dataDir, log }) {
    const legacyDir = path.join(appDir, 'plugins', 'void-plugin-wallet', 'data')
    if (!fs.existsSync(legacyDir)) return
    const walletsDir = path.join(dataDir, 'wallets')
    fs.mkdirSync(walletsDir, { recursive: true })

    const moved = FILES.filter(file => moveIfAbsent(path.join(legacyDir, file), path.join(walletsDir, file))).length
    if (moved > 0) log.info(`📦 Migrated ${moved} wallet file(s) to data/wallets/`)
  }
}
