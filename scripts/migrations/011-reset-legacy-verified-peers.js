// Releases up to 0.17.5 raised a federation peer to `verified` without checking any signature (a
// caller could even do it for itself), so that level in an existing data/federation/peers.json proves
// nothing, yet it opens memory and audio transfer. This puts every `verified` peer back to `seen` and
// marks the record (`reverify`), so the Federation page asks the owner to verify it again; verifying
// or trusting the peer clears the mark. The record does not say whether the owner or the old
// verification set the level, so every `verified` peer is reset. `trusted` (always the owner's or the
// bootstrap configuration's choice), blocked peers and every other field are left alone, and a file
// without `verified` peers is not rewritten, so running it again changes nothing.
const fs = require('fs')
const path = require('path')

module.exports = {
  id: '011-reset-legacy-verified-peers',
  description: 'Put peers that an older release marked verified back to seen in federation/peers.json until they are verified again',
  up ({ dataDir, log }) {
    const file = path.join(dataDir, 'federation', 'peers.json')
    if (!fs.existsSync(file)) return
    const peers = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(peers)) return

    const at = new Date().toISOString()
    const reset = []
    const next = peers.map((peer) => {
      if (peer?.trustLevel !== 'verified') return peer
      const { verifiedAt, ...rest } = peer
      reset.push(peer.serverId)
      return { ...rest, trustLevel: 'seen', reverify: { reason: 'legacy-verification', at, ...(verifiedAt && { verifiedAt }) } }
    })
    if (!reset.length) return

    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: fs.statSync(file).mode & 0o777 })
    fs.renameSync(tmp, file)
    log.info(`📦 Reset ${reset.length} federation peer(s) from verified to seen: ${reset.join(', ')}. An older release verified them without checking a signature; verify them again on the Federation page`)
  }
}
