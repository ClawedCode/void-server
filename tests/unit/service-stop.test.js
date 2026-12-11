// Shutdown hooks: each background service exposes a stop that clears its timers and never
// creates the service just to stop it.
const test = require('node:test')
const assert = require('node:assert/strict')

const neverFires = () => setInterval(() => assert.fail('interval should have been cleared'), 60 * 60 * 1000)

test('neo4j closeNeo4j resolves when the service was never created', async () => {
  const { closeNeo4j } = require('../../server/services/neo4j-service')
  await closeNeo4j()
})

test('peer service stop clears the health-check interval', () => {
  const peer = require('../../server/services/peer-service')
  peer.stop()
  const service = peer.getPeerService()
  service.healthCheckInterval = neverFires()
  peer.stop()
  assert.equal(service.healthCheckInterval, null)
})

test('dht service stop clears the refresh interval', () => {
  const dht = require('../../server/services/dht-service')
  dht.stop()
  const service = dht.getDHTService()
  service.refreshInterval = neverFires()
  dht.stop()
  assert.equal(service.refreshInterval, null)
})

test('federation service stop clears timers and disconnects the relay', () => {
  const federation = require('../../server/services/federation-service')
  federation.stop()
  const service = new federation.FederationService()
  let disconnected = false
  service._bootstrapInterval = neverFires()
  service.relayClient = { disconnect: () => { disconnected = true } }
  service.stop()
  assert.equal(service._bootstrapInterval, null)
  assert.equal(disconnected, true)
})

test('backup routes stop the backup schedule', async () => {
  const backupRoutes = require('../../server/routes/backup')
  assert.equal(typeof backupRoutes.stop, 'function')
  await backupRoutes.stop()
})
