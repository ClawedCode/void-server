// ipfsService.unpin and unpinFromPinata take one CID token and refuse an own published record in any spelling
// (multibase, CID version, codec) before any request. The IPFS API is a fake on a loopback port and the data
// directory is a temp one; nothing here reaches a real IPFS node or Pinata.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const nacl = require('tweetnacl')
const bs58Pkg = require('bs58')
const bs58 = bs58Pkg.default || bs58Pkg

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipfs-unpin-guard-'))
process.env.VOID_DATA_DIR = dataDir

const { buildRecord, cidDigest } = require('../../server/services/federation/records/record-format')
const { getRecordStore } = require('../../server/services/federation/records/record-store')
const { RECORD_UNPIN_REFUSAL } = require('../../server/services/federation/records/record-service')
const ipfs = require('../../server/services/ipfs-service')

const { publicKey, secretKey } = nacl.sign.keyPair.fromSeed(Buffer.alloc(32, 7))
const sign = (m) => bs58.encode(nacl.sign.detached(Buffer.from(m, 'utf-8'), secretKey))
const B32 = 'abcdefghijklmnopqrstuvwxyz234567'
const base32 = (buf) => {
  let bits = ''
  for (const byte of buf) bits += byte.toString(2).padStart(8, '0')
  return bits.padEnd(Math.ceil(bits.length / 5) * 5, '0').match(/.{5}/g).map((b) => B32[parseInt(b, 2)]).join('')
}

const own = buildRecord({
  kind: 'publish',
  author: bs58.encode(publicKey),
  createdAt: '2026-12-11T00:00:00.000Z',
  prev: null,
  root: null,
  target: null,
  memory: { text: 'The loom holds.', context: '', category: 'emergence', tags: [], importance: 0.5, stage: 1, timestamp: '2026-12-10T00:00:00.000Z' },
  note: null
}, sign)
// Not a record: the CIDv1 raw of some other bytes
const unrelated = `b${base32(Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), require('crypto').createHash('sha256').update('other').digest()]))}`

const ownBytes = (codec) => Buffer.concat([Buffer.from([0x01, ...codec, 0x12, 0x20]), Buffer.from(cidDigest(own.cid), 'hex')])
const last = B32.indexOf(own.cid.at(-1))
const OWN_SPELLINGS = {
  'plain': own.cid,
  'base32 upper': `B${own.cid.slice(1).toUpperCase()}`,
  'base58btc': `z${bs58.encode(ownBytes([0x55]))}`,
  'base16': `f${ownBytes([0x55]).toString('hex')}`,
  'base36': `k${BigInt(`0x${ownBytes([0x55]).toString('hex')}`).toString(36)}`,
  'dag-pb codec': `b${base32(ownBytes([0x70]))}`,
  'CIDv0': bs58.encode(ownBytes([0x55]).subarray(2)),
  'trailing pad bits differ': `${own.cid.slice(0, -1)}${B32[last | 1]}`
}

// The fake IPFS API records every request path
const requested = []
const server = http.createServer((req, res) => {
  requested.push(req.url)
  req.resume()
  req.on('end', () => res.end(JSON.stringify({ Pins: [] })))
})

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  process.env.IPFS_API_URL = `http://127.0.0.1:${server.address().port}`
  await getRecordStore().add({ ...own, origin: 'own' })
})

test.after(() => {
  server.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

test('unpin refuses an own record in every spelling with the one refusal sentence, before any request', async (t) => {
  t.mock.method(console, 'log', () => {})
  for (const [name, token] of Object.entries(OWN_SPELLINGS)) {
    await assert.rejects(ipfs.unpin(token), (err) => err.status === 409 && err.message === RECORD_UNPIN_REFUSAL, name)
    await assert.rejects(ipfs.unpinFromPinata(token), (err) => err.status === 409 && err.message === RECORD_UNPIN_REFUSAL, name)
  }
  assert.equal(RECORD_UNPIN_REFUSAL, 'This CID is a published record and cannot be unpinned. Published records are permanent.')
  assert.deepEqual(requested, [])
})

test('unpin takes one CID token: anything else is 400 Not a CID, before any request', async () => {
  for (const token of [`${own.cid}&recursive=true`, `/ipfs/${own.cid}`, `${unrelated}&recursive=true`, `${unrelated} `, '', 'x'.repeat(129), 'hello', undefined]) {
    await assert.rejects(ipfs.unpin(token), (err) => err.status === 400 && err.message === 'Not a CID', String(token))
    await assert.rejects(ipfs.unpinFromPinata(token), (err) => err.status === 400 && err.message === 'Not a CID', String(token))
  }
  assert.deepEqual(requested, [])
})

test('an unrelated valid CID still unpins, passed as one encoded argument', async (t) => {
  t.mock.method(console, 'log', () => {})
  assert.deepEqual(await ipfs.unpin(unrelated), { success: true, cid: unrelated })
  assert.deepEqual(requested, [`/api/v0/pin/rm?arg=${unrelated}`])
  // Past the guard, Pinata is only refused for want of a token (no request is made without one)
  await assert.rejects(ipfs.unpinFromPinata(unrelated), /Pinata JWT not configured/)
})
