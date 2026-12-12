// Installs created before the token logos moved to the client's /tokens/ directory keep
// /wallet/assets/<file> logo paths in data/wallets/known-tokens.json (the template is copied only
// once), so the logos silently fail to load. This rewrites that prefix to /tokens/. Entries with any
// other logoURI (tokens you added, hosted images) are left alone, and so is a file that has no old
// paths, so running it again changes nothing.
const fs = require('fs')
const path = require('path')

const OLD_PREFIX = '/wallet/assets/'
const NEW_PREFIX = '/tokens/'

module.exports = {
  id: '009-known-token-logo-paths',
  description: 'Rewrite /wallet/assets/ token logo paths in wallets/known-tokens.json to /tokens/',
  up ({ dataDir, log }) {
    const file = path.join(dataDir, 'wallets', 'known-tokens.json')
    if (!fs.existsSync(file)) return
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    const tokens = data && typeof data.tokens === 'object' && data.tokens !== null ? Object.values(data.tokens) : []
    let changed = 0
    for (const token of tokens) {
      if (token && typeof token.logoURI === 'string' && token.logoURI.startsWith(OLD_PREFIX)) {
        token.logoURI = NEW_PREFIX + token.logoURI.slice(OLD_PREFIX.length)
        changed++
      }
    }
    if (!changed) return
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: fs.statSync(file).mode & 0o777 })
    fs.renameSync(tmp, file)
    log.info(`📦 Rewrote ${changed} token logo path(s) in wallets/known-tokens.json`)
  }
}
