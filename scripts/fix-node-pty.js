// node-pty prebuilds ship spawn-helper without the execute bit, which makes every
// pty.spawn throw "posix_spawnp failed". Restore it. Never fails the install.
const fs = require('fs');
const path = require('path');

const prebuilds = path.join(__dirname, '..', 'node_modules', 'node-pty', 'prebuilds');
if (fs.existsSync(prebuilds)) {
  for (const dir of fs.readdirSync(prebuilds)) {
    const helper = path.join(prebuilds, dir, 'spawn-helper');
    if (!fs.existsSync(helper)) continue;
    // A read-only or foreign-owned install must not fail `npm install`; warn and continue.
    try { fs.chmodSync(helper, 0o755); } catch (err) { console.warn(`⚠️ node-pty: could not chmod ${helper}: ${err.message}`); }
  }
}
process.exit(0);
