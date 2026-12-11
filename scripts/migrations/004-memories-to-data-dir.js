// Pre-v0.8 installs kept the memory JSON files (and their backups/ folder) in config/memories/.
const path = require('path')
const { moveEntriesIfAbsent } = require('./lib/legacy-move')

module.exports = {
  id: '004-memories-to-data-dir',
  description: 'Move memory files from config/memories/ to data/memories/',
  up ({ appDir, dataDir, log }) {
    const moved = moveEntriesIfAbsent(path.join(appDir, 'config', 'memories'), path.join(dataDir, 'memories'))
    if (moved > 0) log.info(`📦 Migrated ${moved} memory item(s) from config/memories to data/memories`)
  }
}
