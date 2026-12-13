// After a snapshot restore: the record store reads its files again (the restore may have added records and log
// lines behind its back), and every own record is added to the IPFS node and pinned again, since on a new machine
// the node holds none of them. Adding a block the node already has changes nothing, so a restore onto the same
// machine is safe. The store, the IPFS calls and the feature registry are injected; getRecordRestore() wires the
// real ones.
const { ORIGIN } = require('./record-store')

// How long the IPFS node gets to answer before the re-pin is skipped as offline
const DAEMON_TIMEOUT_MS = 5000

function createRecordRestore({ store, ipfs, features }) {
  // { own, repinned, failed, skipped }: how many own records the store holds, how many were pinned again, how many
  // could not be (unreadable, or the node refused or gave another CID), and why none were tried (or null)
  const afterRestore = async () => {
    await store.reload()
    const own = await store.list({ origin: ORIGIN.OWN })
    const result = { own: own.length, repinned: 0, failed: 0, skipped: null }
    if (own.length === 0) return result
    if (!features.isEnabled('ipfs')) return { ...result, skipped: 'The IPFS feature is off' }
    if (!(await ipfs.online())) return { ...result, skipped: 'The IPFS node did not answer' }
    for (const { cid } of own) {
      const held = await store.get(cid).catch(() => null)
      const pinned = held ? await ipfs.addRecord(held.bytes, cid).then((reported) => reported === cid, () => false) : false
      if (pinned) result.repinned++
      else result.failed++
    }
    return result
  }
  return { afterRestore }
}

let shared = null
function getRecordRestore() {
  if (shared) return shared
  const { getRecordStore } = require('./record-store')
  const { ipfsAddRecord } = require('./record-service')
  const ipfsService = require('../../ipfs-service')
  const { getFeatureRegistry } = require('../../feature-registry')
  shared = createRecordRestore({
    store: getRecordStore(),
    ipfs: {
      online: () => ipfsService.checkDaemon({ timeout: DAEMON_TIMEOUT_MS }).then(() => true, () => false),
      addRecord: ipfsAddRecord
    },
    features: getFeatureRegistry()
  })
  return shared
}

module.exports = { createRecordRestore, getRecordRestore }
