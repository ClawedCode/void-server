// The "ipfs" plugin capability: availability with a plain reason, pinning a buffer or a file inside the
// data directory, the IPFS feature switch and auditing. The IPFS service is a fake (no daemon).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const { buildPluginContext, CAPABILITIES } = require('../../server/plugin-loader')

const tmpDir = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const fakeIpfs = ({ enabled = true, online = true } = {}) => {
  const pinned = []
  return {
    pinned,
    initialize: async () => {},
    loadConfig: async () => ({ enabled }),
    checkDaemon: async () => {
      if (!online) throw new Error('connect ECONNREFUSED')
      return { online: true, peerId: 'peer' }
    },
    pinBuffer: async (buffer, metadata) => {
      pinned.push({ bytes: buffer.length, metadata })
      return { cid: 'bafytestcid', name: metadata.name, size: buffer.length, gatewayUrl: 'http://localhost:8080/ipfs/bafytestcid' }
    }
  }
}

const setup = (t, { enabled = true, online = true, feature = true } = {}) => {
  const dataRoot = tmpDir(t, 'plugin-ipfs-')
  const ipfs = fakeIpfs({ enabled, online })
  const audited = []
  const core = {
    dataRoot,
    express,
    ipfs,
    features: { isEnabled: (id) => id !== 'ipfs' || feature, subscribe: () => () => {} },
    audit: { record: (req, action, target, detail) => audited.push({ actor: req?.auditActor, action, target, detail }) }
  }
  const ctx = (capabilities) => buildPluginContext({ manifest: { name: 'void-plugin-demo', capabilities }, pluginName: 'void-plugin-demo', mountPath: '/demo', core })
  return { ctx, ipfs, audited, dataRoot }
}

test('ipfs is a known capability, kept in step with the doctor', () => {
  assert.ok(CAPABILITIES.includes('ipfs'))
  assert.ok(require('../../scripts/doctor').CAPABILITIES.includes('ipfs'))
})

test('ipfs is undefined unless declared', (t) => {
  const { ctx } = setup(t)
  assert.equal(ctx([]).services.ipfs, undefined)
  assert.equal(typeof ctx(['ipfs']).services.ipfs.add, 'function')
})

test('status says why IPFS is unavailable', async (t) => {
  assert.deepEqual(await setup(t).ctx(['ipfs']).services.ipfs.status(), { available: true, reason: null })
  assert.match((await setup(t, { feature: false }).ctx(['ipfs']).services.ipfs.status()).reason, /Settings › Features/)
  assert.match((await setup(t, { enabled: false }).ctx(['ipfs']).services.ipfs.status()).reason, /disabled/)
  const offline = await setup(t, { online: false }).ctx(['ipfs']).services.ipfs.status()
  assert.equal(offline.available, false)
  assert.match(offline.reason, /daemon/)
})

test('add pins a buffer or a file inside the data directory, audited under the plugin', async (t) => {
  const { ctx, ipfs, audited, dataRoot } = setup(t)
  const { ipfs: pins } = ctx(['ipfs']).services
  const fromBuffer = await pins.add(Buffer.from('hello'), { name: 'hello.txt' })
  assert.equal(fromBuffer.cid, 'bafytestcid')
  assert.equal(ipfs.pinned[0].metadata.source, 'plugin:void-plugin-demo')
  assert.equal(ipfs.pinned[0].metadata.name, 'hello.txt')

  const file = path.join(dataRoot, 'void-plugin-demo', 'clip.mp4')
  fs.writeFileSync(file, Buffer.alloc(32))
  const fromFile = await pins.add({ path: file })
  assert.equal(fromFile.size, 32)
  assert.equal(ipfs.pinned[1].metadata.name, 'clip.mp4')
  assert.deepEqual(audited.map(a => [a.action, a.target, a.actor.label]), [['ipfs.add', 'bafytestcid', 'void-plugin-demo'], ['ipfs.add', 'bafytestcid', 'void-plugin-demo']])
})

test('add refuses paths outside the data directory and bad input', async (t) => {
  const { ctx, ipfs } = setup(t)
  const { ipfs: pins } = ctx(['ipfs']).services
  const outside = path.join(tmpDir(t, 'plugin-ipfs-outside-'), 'secret.txt')
  fs.writeFileSync(outside, 'x')
  await assert.rejects(pins.add({ path: outside }), (err) => err.status === 400)
  await assert.rejects(pins.add('just a string'), (err) => err.status === 400)
  await assert.rejects(pins.add(Buffer.alloc(0)), (err) => err.status === 400)
  assert.equal(ipfs.pinned.length, 0)
})

test('add answers 503 with the reason when IPFS is unavailable', async (t) => {
  const { ctx, ipfs } = setup(t, { online: false })
  await assert.rejects(ctx(['ipfs']).services.ipfs.add(Buffer.from('x')), (err) => err.status === 503 && /daemon/.test(err.message))
  assert.equal(ipfs.pinned.length, 0)
})
