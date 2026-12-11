// Pre-v0.8 installs kept browser profiles (and browsers.json) in config/browsers/.
const path = require('path')
const { moveEntriesIfAbsent } = require('./lib/legacy-move')

module.exports = {
  id: '002-browsers-to-data-dir',
  description: 'Move browser profiles from config/browsers/ to data/browsers/',
  up ({ appDir, dataDir, log }) {
    const moved = moveEntriesIfAbsent(path.join(appDir, 'config', 'browsers'), path.join(dataDir, 'browsers'))
    if (moved > 0) log.info(`📦 Migrated ${moved} browser item(s) from config/browsers to data/browsers`)
  }
}
