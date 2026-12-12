// Pre-v0.8 installs kept the AI provider settings in config/ai-providers.json in the install directory;
// the server reads only data/ai-providers.json (server/services/ai/config-store.js), which it creates
// from the template when missing. This moves the old file there, copying through a temp file. An
// ai-providers.json already in the data directory wins. The old file is kept as
// config/ai-providers.migrated.json rather than deleted (it may hold API keys the owner wants back).
const fs = require('fs')
const path = require('path')

const BACKUP_NAME = 'ai-providers.migrated.json'

module.exports = {
  id: '010-ai-providers-to-data-dir',
  description: 'Move config/ai-providers.json to data/ai-providers.json',
  up ({ appDir, dataDir, log }) {
    const legacy = path.join(appDir, 'config', 'ai-providers.json')
    if (!fs.existsSync(legacy)) return
    const target = path.join(dataDir, 'ai-providers.json')

    if (fs.existsSync(target)) {
      log.info('📦 data/ai-providers.json already exists; it is kept and config/ai-providers.json is not copied')
    } else {
      // Copy through a temp file so a crash never leaves a half-written target that would win next time
      fs.mkdirSync(dataDir, { recursive: true })
      const tmp = `${target}.${process.pid}.tmp`
      fs.copyFileSync(legacy, tmp)
      fs.renameSync(tmp, target)
      log.info('📦 Migrated ai-providers.json from config/ to data/')
    }

    // The data dir copy is in place: setting the old file aside is tidy-up, so a read-only or
    // foreign-owned config/ (a Docker bind mount) only gets a warning.
    const backup = path.join(path.dirname(legacy), BACKUP_NAME)
    if (fs.existsSync(backup)) {
      log.warn(`⚠️ config/${BACKUP_NAME} already exists; config/ai-providers.json is left where it is and is no longer read`)
      return
    }
    try {
      fs.renameSync(legacy, backup)
      log.info(`📦 Kept the old file as config/${BACKUP_NAME}`)
    } catch (err) {
      log.warn(`⚠️ Could not rename config/ai-providers.json to config/${BACKUP_NAME} (${err.code || err.message}); it is no longer read`)
    }
  }
}
