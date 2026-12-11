// Pre-v0.8 installs kept chats as single JSON files in config/prompts/chats/. They land in
// data/chats/ as <id>.json; the chat service turns those into per-chat folders when it lists them.
const fs = require('fs')
const path = require('path')

module.exports = {
  id: '003-chats-to-data-dir',
  description: 'Move chats from config/prompts/chats/ to data/chats/',
  up ({ appDir, dataDir, log }) {
    const legacyDir = path.join(appDir, 'config', 'prompts', 'chats')
    if (!fs.existsSync(legacyDir)) return
    const chatsDir = path.join(dataDir, 'chats')
    fs.mkdirSync(chatsDir, { recursive: true })

    let moved = 0
    for (const file of fs.readdirSync(legacyDir).filter(f => f.endsWith('.json'))) {
      const target = path.join(chatsDir, file)
      if (fs.existsSync(target)) continue
      fs.writeFileSync(target, fs.readFileSync(path.join(legacyDir, file), 'utf8'))
      fs.unlinkSync(path.join(legacyDir, file))
      moved++
    }
    if (moved > 0) log.info(`📦 Migrated ${moved} chat(s) from config/prompts/chats to data/chats`)
  }
}
