// Pre-v0.8 installs kept the backup config and history in config/ and Neo4j backups in backups/.
const path = require('path')
const { moveIfAbsent } = require('./lib/legacy-move')

module.exports = {
  id: '001-backup-files-to-data-dir',
  description: 'Move config/backup.json, config/backup-history.json and backups/ into the data directory',
  up ({ appDir, dataDir, log }) {
    const moves = [
      [path.join(appDir, 'config', 'backup.json'), path.join(dataDir, 'backup.json'), 'backup.json from config/ to data/'],
      [path.join(appDir, 'config', 'backup-history.json'), path.join(dataDir, 'backup-history.json'), 'backup-history.json from config/ to data/'],
      [path.join(appDir, 'backups'), path.join(dataDir, 'backups'), 'backups/ to data/backups/']
    ]
    for (const [from, to, what] of moves) {
      if (moveIfAbsent(from, to)) log.info(`📦 Migrated ${what}`)
    }
  }
}
