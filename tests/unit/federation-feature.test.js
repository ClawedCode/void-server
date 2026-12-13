// The federation feature: its four background jobs carry feature 'federation' (so the scheduler
// suspends them while it is off), and the service can drop and restore its relay connection live.
// The shared scheduler is never started here, so registering arms no timers and writes nothing; no
// relay, peer or Neo4j is contacted.
const test = require('node:test')
const assert = require('node:assert/strict')
const { getScheduler } = require('../../server/services/scheduler')

const job = (id) => getScheduler().get(id)

test('peer health checks, DHT refresh, peer discovery and the record mirror are federation jobs', () => {
  const peer = require('../../server/services/federation/peer-service')
  const dht = require('../../server/services/federation/dht-service')
  const federation = require('../../server/services/federation/federation-service')
  const recordMirror = require('../../server/services/federation/records/record-mirror')
  peer.stop()
  dht.stop()
  recordMirror.stop()

  peer.getPeerService().startHealthChecks()
  recordMirror.getRecordMirror().start()
  const dhtService = dht.getDHTService()
  dhtService.bootstrap = async () => {}
  dhtService.startRefreshLoop()
  const service = new federation.FederationService()
  service.bootstrapFromKnownNodes = async () => {}
  service.startBootstrapDiscovery()

  for (const id of ['peer-health', 'dht-refresh', 'federation-bootstrap', 'federation-record-mirror']) {
    assert.equal(job(id).feature, 'federation', id)
  }
  peer.stop()
  dht.stop()
  recordMirror.stop()
  service.stop()
})

test('setActive(false) drops the relay and the pending discovery; setActive(true) reconnects', () => {
  const { FederationService } = require('../../server/services/federation/federation-service')
  const service = new FederationService()
  const calls = []
  service.relayClient = { disconnect: () => calls.push('disconnect'), connect: () => calls.push('connect') }
  service.bootstrapFromKnownNodes = async () => assert.fail('pending discovery should have been cancelled')
  service.startBootstrapDiscovery()

  service.setActive(false)
  assert.equal(service._bootstrapTimer, null)
  service.setActive(true)
  assert.deepEqual(calls, ['disconnect', 'connect'])
  service.stop()
})

test('setActive(false) cancels the DHT\'s pending first bootstrap; setActive(true) schedules it again', () => {
  const dht = require('../../server/services/federation/dht-service')
  const { FederationService } = require('../../server/services/federation/federation-service')
  dht.stop()
  const dhtService = dht.getDHTService()
  let bootstraps = 0
  dhtService.bootstrap = async () => { bootstraps++ }
  dhtService.startRefreshLoop()
  const service = new FederationService()

  service.setActive(false)
  assert.equal(dhtService.bootstrapTimer, null)
  service.setActive(false)
  service.setActive(true)
  const rescheduled = dhtService.bootstrapTimer
  assert.notEqual(rescheduled, null)
  // Switching on again schedules nothing more
  service.setActive(true)
  assert.equal(dhtService.bootstrapTimer, rescheduled)
  assert.equal(bootstraps, 0)
  dht.stop()
  service.stop()
})

test('setActive(true) leaves a DHT-only node without a relay alone', () => {
  const { FederationService } = require('../../server/services/federation/federation-service')
  const service = new FederationService()
  service.relayClient = null
  service.setActive(false)
  service.setActive(true)
  service.stop()
})

test('the module-level hook never creates the service just to suspend it', () => {
  const federation = require('../../server/services/federation/federation-service')
  federation.stop()
  assert.doesNotThrow(() => federation.setActive(false))
  assert.doesNotThrow(() => federation.setActive(true))
})
