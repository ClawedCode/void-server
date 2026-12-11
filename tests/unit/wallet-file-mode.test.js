const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

// wallets.json holds the wallet seeds, so it must be readable by the owner only.
test('saveWallets writes wallets.json owner-only (0600)', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallet-mode-'))
  process.env.VOID_DATA_DIR = dataDir
  const wallet = require('../../server/services/wallet/wallet-service')
  wallet.saveWallets({ groups: [] })
  const file = path.join(dataDir, 'wallets', 'wallets.json')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { groups: [] })
})
