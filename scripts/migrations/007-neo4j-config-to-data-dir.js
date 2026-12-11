// Pre-v0.8 installs kept the Neo4j connection settings in config/neo4j.json.
const path = require('path')
const { moveIfAbsent } = require('./lib/legacy-move')

module.exports = {
  id: '007-neo4j-config-to-data-dir',
  description: 'Move config/neo4j.json into the data directory',
  up ({ appDir, dataDir, log }) {
    if (moveIfAbsent(path.join(appDir, 'config', 'neo4j.json'), path.join(dataDir, 'neo4j.json'))) {
      log.info('📦 Migrated neo4j.json from config/ to data/')
    }
  }
}
