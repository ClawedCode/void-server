// Shutdown hooks: each background service runs its periodic work as a scheduler job, and its stop
// removes the job (and clears any one-shot timer) without creating the service just to stop it.
// The shared scheduler is never started here, so registering arms no timers and writes nothing.
const test = require('node:test')
const assert = require('node:assert/strict')
const { getScheduler } = require('../../server/services/scheduler')

const job = (id) => getScheduler().get(id)

test('neo4j closeNeo4j resolves when the service was never created', async () => {
  const { closeNeo4j } = require('../../server/services/neo4j-service')
  await closeNeo4j()
})

test('peer health checks run as a 5-minute scheduler job that stop removes', () => {
  const peer = require('../../server/services/federation/peer-service')
  peer.stop()
  const service = peer.getPeerService()
  service.startHealthChecks()
  service.startHealthChecks()
  assert.equal(job('peer-health').trigger, 'every 5m')
  assert.equal(job('peer-health').owner, 'core')
  peer.stop()
  assert.equal(job('peer-health'), null)
})

test('the record mirror runs as a 6-hour scheduler job that stop removes', () => {
  const recordMirror = require('../../server/services/federation/records/record-mirror')
  recordMirror.stop()
  const mirror = recordMirror.getRecordMirror()
  mirror.start()
  mirror.start()
  assert.equal(job('federation-record-mirror').trigger, 'every 6h')
  assert.equal(job('federation-record-mirror').owner, 'core')
  recordMirror.stop()
  assert.equal(job('federation-record-mirror'), null)
})

test('dht refresh runs as an hourly scheduler job; stop removes it and the initial bootstrap timer', () => {
  const dht = require('../../server/services/federation/dht-service')
  dht.stop()
  const service = dht.getDHTService()
  service.bootstrap = async () => assert.fail('initial bootstrap should have been cancelled')
  service.startRefreshLoop()
  assert.equal(job('dht-refresh').trigger, 'every 1h')
  assert.notEqual(service.bootstrapTimer, null)
  dht.stop()
  assert.equal(job('dht-refresh'), null)
  assert.equal(service.bootstrapTimer, null)
})

test('federation peer discovery runs as a 5-minute scheduler job; stop removes it and disconnects the relay', () => {
  const federation = require('../../server/services/federation/federation-service')
  federation.stop()
  const service = new federation.FederationService()
  let disconnected = false
  service.bootstrapFromKnownNodes = async () => assert.fail('initial discovery should have been cancelled')
  service.relayClient = { disconnect: () => { disconnected = true } }
  service.startBootstrapDiscovery()
  assert.equal(job('federation-bootstrap').trigger, 'every 5m')
  service.stop()
  assert.equal(job('federation-bootstrap'), null)
  assert.equal(service._bootstrapTimer, null)
  assert.equal(disconnected, true)
})

test('backup service stop removes the backup job', async () => {
  const backup = require('../../server/services/backup-service')
  assert.equal(typeof backup.start, 'function')
  const service = backup.getBackupService()
  assert.equal(backup.getBackupService(), service, 'one shared instance')
  service.config = { schedule: 'daily', time: '02:00', enabled: false } // as start() would load it, without touching data/
  getScheduler().register(service.jobDefinition())
  assert.ok(job('backup'))
  await backup.stop()
  assert.equal(job('backup'), null)
})
