// Where the image generation settings live, and the feature registry's cheap check: is any generator enabled?
// Kept apart from the service so the registry can ask without loading adapters.
const path = require('path')
const { readJsonSync } = require('../../lib/atomic-json')

const configFile = (dataDir) => path.join(dataDir, 'imagegen', 'config.json')

// True when the stored settings enable at least one adapter. A missing or corrupt file counts as none; never throws.
const hasEnabledAdapter = (dataDir) => {
  try {
    const stored = readJsonSync(configFile(dataDir), {})
    return Object.values(stored?.adapters || {}).some(a => a?.enabled === true)
  } catch {
    return false
  }
}

module.exports = { configFile, hasEnabledAdapter }
