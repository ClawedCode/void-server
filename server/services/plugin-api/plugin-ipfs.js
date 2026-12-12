/**
 * Plugin IPFS
 *
 * ctx.services.ipfs for plugins that declare the "ipfs" capability. status() says whether pinning
 * works right now and, when not, why in words the owner can act on. add(input, { name }) pins a
 * Buffer or { path } (a file inside the data directory, symlinks included) on the owner's IPFS node
 * and records it in the IPFS pin registry; it is audited under the plugin's name. Plugins call add
 * only from an owner action (an owner-only route), never on their own.
 */
const fsp = require('fs').promises
const path = require('path')
const { HttpError } = require('../../lib/http-error')
const { resolveDataFile } = require('../../lib/safe-path')

const FEATURE = 'ipfs'
const DAEMON_TIMEOUT_MS = 3000

function createPluginIpfs({ ipfs, isEnabled, audit, dataRoot, pluginName }) {
  const req = { auditActor: { type: 'plugin', label: pluginName } }

  // -> { available, reason }
  const status = async () => {
    if (!isEnabled(FEATURE)) return { available: false, reason: 'IPFS is turned off (Settings › Features)' }
    const config = await ipfs.loadConfig()
    if (config.enabled === false) return { available: false, reason: 'IPFS is disabled in the IPFS settings' }
    const online = await ipfs.checkDaemon({ timeout: DAEMON_TIMEOUT_MS }).then(() => true, () => false)
    return online
      ? { available: true, reason: null }
      : { available: false, reason: 'The IPFS daemon is not reachable; start it (docker compose up -d) and try again' }
  }

  // input: Buffer | { path }. -> { cid, name, size, gatewayUrl, ... } (the pin registry entry)
  const add = async (input, { name } = {}) => {
    let buffer = null
    let fileName = typeof name === 'string' && name.trim() ? name.trim() : null
    if (Buffer.isBuffer(input)) {
      buffer = input
    } else if (input && typeof input === 'object' && typeof input.path === 'string') {
      const real = await resolveDataFile(dataRoot, input.path, 'path')
      buffer = await fsp.readFile(real)
      fileName = fileName || path.basename(real)
    } else {
      throw new HttpError(400, 'ipfs.add takes a Buffer or { path } inside the data directory')
    }
    if (!buffer.length) throw new HttpError(400, 'Nothing to pin: the content is empty')
    const { available, reason } = await status()
    if (!available) throw new HttpError(503, `IPFS unavailable: ${reason}`)
    await ipfs.initialize()
    const pin = await ipfs.pinBuffer(buffer, { name: fileName || 'file', source: `plugin:${pluginName}` })
    audit.record(req, 'ipfs.add', pin.cid, { size: buffer.length })
    return pin
  }

  return { status, add }
}

module.exports = { createPluginIpfs }
