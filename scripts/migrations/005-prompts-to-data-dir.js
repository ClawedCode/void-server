// Pre-v0.8 installs kept prompt templates and variables in config/prompts/.
const fs = require('fs')
const path = require('path')
const { moveIfAbsent } = require('./lib/legacy-move')

const FILES = ['templates.json', 'variables.json']

module.exports = {
  id: '005-prompts-to-data-dir',
  description: 'Move templates.json and variables.json from config/prompts/ to data/prompts/',
  up ({ appDir, dataDir, log }) {
    const legacyDir = path.join(appDir, 'config', 'prompts')
    const promptsDir = path.join(dataDir, 'prompts')
    if (!FILES.some(file => fs.existsSync(path.join(legacyDir, file)))) return
    fs.mkdirSync(promptsDir, { recursive: true })

    const moved = FILES.filter(file => moveIfAbsent(path.join(legacyDir, file), path.join(promptsDir, file))).length
    if (moved > 0) log.info(`📦 Migrated ${moved} prompt file(s) from config/prompts to data/prompts`)
  }
}
