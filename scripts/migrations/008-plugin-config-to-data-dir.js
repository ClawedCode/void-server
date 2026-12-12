// The plugin config (enabled flags, mount paths, nav settings, install details) used to live in
// config/plugins.json in the install directory, outside the data directory: Docker volumes and
// snapshots missed it. This moves it to data/config/plugins.json (data/plugins/ holds plugin
// directories, so it cannot go there). A plugin config already in the data directory wins. The old
// file is kept as config/plugins.migrated.json rather than deleted, so a reader that falls back to
// the legacy path (server/lib/plugin-config.js) never picks up the stale copy again.
const fs = require('fs')
const path = require('path')
const { pluginConfigFile, legacyPluginConfigFile } = require('../../server/lib/plugin-config')

const BACKUP_NAME = 'plugins.migrated.json'

module.exports = {
  id: '008-plugin-config-to-data-dir',
  description: 'Move config/plugins.json to data/config/plugins.json',
  up ({ appDir, dataDir, log }) {
    const legacy = legacyPluginConfigFile(appDir)
    if (!fs.existsSync(legacy)) return
    const target = pluginConfigFile(dataDir)

    if (fs.existsSync(target)) {
      log.info('📦 data/config/plugins.json already exists; it is kept and config/plugins.json is not copied')
    } else {
      // Copy through a temp file so a crash never leaves a half-written target that would win next time
      fs.mkdirSync(path.dirname(target), { recursive: true })
      const tmp = `${target}.${process.pid}.tmp`
      fs.copyFileSync(legacy, tmp)
      fs.renameSync(tmp, target)
      log.info('📦 Migrated plugins.json from config/ to data/config/')
    }

    // The data dir copy is in place: setting the old file aside is tidy-up, so a read-only or
    // foreign-owned config/ (a Docker bind mount) only gets a warning.
    const backup = path.join(path.dirname(legacy), BACKUP_NAME)
    if (fs.existsSync(backup)) {
      log.warn(`⚠️ config/${BACKUP_NAME} already exists; config/plugins.json is left where it is and is no longer read`)
      return
    }
    try {
      fs.renameSync(legacy, backup)
      log.info(`📦 Kept the old file as config/${BACKUP_NAME}`)
    } catch (err) {
      log.warn(`⚠️ Could not rename config/plugins.json to config/${BACKUP_NAME} (${err.code || err.message}); it is no longer read`)
    }
  }
}
