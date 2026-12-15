// After a snapshot restore: the record store reads its files again (the restore may have added records and log
// lines behind its back), then every own record is added to the IPFS node and pinned again in the background, since
// on a new machine the node holds none of them. Adding a block the node already has changes nothing, so a restore
// onto the same machine is safe. The re-pin runs after the restore has answered and outside its lock; it logs its
// outcome and notes the pins in the registry with one write. The store, the IPFS calls and the feature registry are
// injected; getRecordRestore() wires the real ones.
const { ORIGIN } = require('./record-store')

// How long the IPFS node gets to answer before the re-pin is skipped as offline, and how long one add may take
const DAEMON_TIMEOUT_MS = 5000
const ADD_TIMEOUT_MS = 10000
const PROGRESS_EVERY = 100

function createRecordRestore({ store, ipfs, features, burns = { reload: async () => {} }, log = console.log }) {
  let repinning = Promise.resolve()

  // { repinned, failed, skipped }: own records pinned again, those that could not be (unreadable, or the node
  // refused or gave another CID), and why none were tried (or null)
  const repinOwn = async (own) => {
    if (!(await ipfs.online())) {
      log(`⚠️ Own published records were not pinned again: the IPFS node did not answer`)
      return { repinned: 0, failed: 0, skipped: 'The IPFS node did not answer' }
    }
    log(`📌 Pinning ${own.length} own published records again after the restore...`)
    const pinned = []
    let failed = 0
    for (const [i, { cid }] of own.entries()) {
      const held = await store.get(cid).catch(() => null)
      const ok = held ? await ipfs.addRecord(held.bytes, cid).then((reported) => reported === cid, () => false) : false
      if (ok) pinned.push({ cid, size: held.bytes.length })
      else failed++
      if ((i + 1) % PROGRESS_EVERY === 0 && i + 1 < own.length) log(`📌 Re-pin: ${i + 1} of ${own.length} records done`)
    }
    if (pinned.length) await ipfs.notePins(pinned).catch((err) => log(`⚠️ Re-pinned records were not noted in the pin registry: ${err.message}`))
    log(`${failed ? '⚠️' : '✅'} Own published records pinned again: ${pinned.length} of ${own.length}${failed ? ` (${failed} failed)` : ''}`)
    return { repinned: pinned.length, failed, skipped: null }
  }

  // Reloads the store and starts the re-pin; resolves at once with { own, repin } where repin is 'started', 'none'
  // (no own records) or 'skipped' (with the reason)
  const afterRestore = async () => {
    await store.reload()
    await burns.reload()
    const own = await store.list({ origin: ORIGIN.OWN })
    if (own.length === 0) return { own: 0, repin: 'none' }
    if (!features.isEnabled('ipfs')) return { own: own.length, repin: 'skipped', reason: 'The IPFS feature is off' }
    repinning = repinning.then(() => repinOwn(own)).catch((err) => {
      log(`❌ Re-pinning own published records failed: ${err.message}`)
      return { repinned: 0, failed: own.length, skipped: null }
    })
    return { own: own.length, repin: 'started' }
  }

  // The re-pin started last, once it has finished (its result)
  const settled = () => repinning

  return { afterRestore, settled }
}

let shared = null
function getRecordRestore() {
  if (shared) return shared
  const { getRecordStore } = require('./record-store')
  const ipfsService = require('../../ipfs-service')
  const { getFeatureRegistry } = require('../../feature-registry')
  shared = createRecordRestore({
    store: getRecordStore(),
    ipfs: {
      online: () => ipfsService.checkDaemon({ timeout: DAEMON_TIMEOUT_MS }).then(() => true, () => false),
      addRecord: (bytes, cid) => ipfsService.addRecordBlock(bytes, cid, { timeout: ADD_TIMEOUT_MS }),
      notePins: async (pinned) => ipfsService.addPinsToRegistry(await Promise.all(pinned.map(({ cid, size }) => ipfsService.recordPin(cid, size))))
    },
    features: getFeatureRegistry(),
    burns: require('./record-burns').getRecordBurns()
  })
  return shared
}

module.exports = { createRecordRestore, getRecordRestore }
