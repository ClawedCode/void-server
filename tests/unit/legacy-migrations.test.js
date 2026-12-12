// The core migrations that move legacy data (config/, backups/, the old wallet plugin dir) into
// the data directory: each is checked on a fixture of the old layout, on an already-current layout,
// and when both exist (the data dir copy wins and the old copy stays where it was).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { loadMigrations } = require('../../server/lib/migrations')

const CORE_DIR = path.join(__dirname, '../../scripts/migrations')
const migrations = Object.fromEntries(loadMigrations(CORE_DIR).map(m => [m.id, m]))

const setup = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-migration-'))
  const appDir = path.join(root, 'app')
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(appDir)
  fs.mkdirSync(dataDir)
  const lines = []
  const log = { info: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) }
  return { appDir, dataDir, lines, ctx: { appDir, dataDir, log } }
}

const write = (file, content = '{}', mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  if (mode !== undefined) fs.chmodSync(file, mode)
}
const read = (file) => fs.readFileSync(file, 'utf8')
const exists = (file) => fs.existsSync(file)

// Every file under dir as { relativePath: content }.
const snapshot = (dir) => {
  const out = {}
  const walk = (d) => {
    if (!exists(d)) return
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) walk(full)
      else out[path.relative(dir, full)] = read(full)
    }
  }
  walk(dir)
  return out
}

const run = async (id, ctx) => migrations[id].up(ctx)

test('the core migrations directory is valid and numbered in order', () => {
  assert.deepEqual(Object.keys(migrations), [
    '001-backup-files-to-data-dir',
    '002-browsers-to-data-dir',
    '003-chats-to-data-dir',
    '004-memories-to-data-dir',
    '005-prompts-to-data-dir',
    '006-wallets-to-data-dir',
    '007-neo4j-config-to-data-dir',
    '008-plugin-config-to-data-dir',
    '009-known-token-logo-paths',
    '010-ai-providers-to-data-dir',
    '011-reset-legacy-verified-peers'
  ])
})

// Runs `id` on an already-current layout (no legacy sources): nothing changes anywhere.
const assertNoOpOnCurrentLayout = async (id, seedCurrent) => {
  const { appDir, dataDir, ctx, lines } = setup()
  seedCurrent(dataDir)
  const before = { app: snapshot(appDir), data: snapshot(dataDir) }
  await run(id, ctx)
  assert.deepEqual({ app: snapshot(appDir), data: snapshot(dataDir) }, before)
  assert.deepEqual(lines, [], 'no "migrated" log lines when there was nothing to move')
}

// --- 001 backup files ----------------------------------------------------------------------------

test('001 moves config/backup.json, config/backup-history.json and backups/ into the data dir', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/backup.json'), '{"enabled":true}')
  write(path.join(appDir, 'config/backup-history.json'), '[1]')
  write(path.join(appDir, 'backups/neo4j/backup_1.json'), 'dump')

  await run('001-backup-files-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'backup.json')), '{"enabled":true}')
  assert.equal(read(path.join(dataDir, 'backup-history.json')), '[1]')
  assert.equal(read(path.join(dataDir, 'backups/neo4j/backup_1.json')), 'dump')
  assert.equal(exists(path.join(appDir, 'config/backup.json')), false)
  assert.equal(exists(path.join(appDir, 'config/backup-history.json')), false)
  assert.equal(exists(path.join(appDir, 'backups')), false)
  assert.equal(lines.length, 3)

  const after = snapshot(dataDir)
  await run('001-backup-files-to-data-dir', ctx)
  assert.deepEqual(snapshot(dataDir), after, 'running again is a no-op')
})

test('001 is a no-op on the current layout', () => assertNoOpOnCurrentLayout('001-backup-files-to-data-dir', (dataDir) => {
  write(path.join(dataDir, 'backup.json'), '{"enabled":false}')
  write(path.join(dataDir, 'backups/neo4j/b.json'), 'x')
}))

test('001 keeps the data dir copy and leaves the old one when both exist', async () => {
  const { appDir, dataDir, ctx } = setup()
  write(path.join(appDir, 'config/backup.json'), 'old')
  write(path.join(appDir, 'backups/a.json'), 'old')
  write(path.join(dataDir, 'backup.json'), 'new')
  write(path.join(dataDir, 'backups/b.json'), 'new')

  await run('001-backup-files-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'backup.json')), 'new')
  assert.equal(read(path.join(appDir, 'config/backup.json')), 'old')
  assert.equal(exists(path.join(dataDir, 'backups/a.json')), false)
  assert.equal(read(path.join(appDir, 'backups/a.json')), 'old')
})

// --- 002 browsers ---------------------------------------------------------------------------------

test('002 moves each entry of config/browsers into data/browsers', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/browsers/browsers.json'), '{"browsers":{"a":{}}}')
  write(path.join(appDir, 'config/browsers/a/Default/Cookies'), 'cookies')

  await run('002-browsers-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'browsers/browsers.json')), '{"browsers":{"a":{}}}')
  assert.equal(read(path.join(dataDir, 'browsers/a/Default/Cookies')), 'cookies')
  assert.deepEqual(fs.readdirSync(path.join(appDir, 'config/browsers')), [])
  assert.ok(lines.some(l => l.includes('2 browser item(s)')))

  const after = snapshot(dataDir)
  await run('002-browsers-to-data-dir', ctx)
  assert.deepEqual(snapshot(dataDir), after)
})

test('002 is a no-op on the current layout', () => assertNoOpOnCurrentLayout('002-browsers-to-data-dir', (dataDir) => {
  write(path.join(dataDir, 'browsers/browsers.json'), '{"browsers":{}}')
}))

test('002 skips entries that already exist in data/browsers', async () => {
  const { appDir, dataDir, ctx } = setup()
  write(path.join(appDir, 'config/browsers/browsers.json'), 'old')
  write(path.join(appDir, 'config/browsers/b/x'), 'old-b')
  write(path.join(dataDir, 'browsers/browsers.json'), 'new')

  await run('002-browsers-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'browsers/browsers.json')), 'new')
  assert.equal(read(path.join(appDir, 'config/browsers/browsers.json')), 'old')
  assert.equal(read(path.join(dataDir, 'browsers/b/x')), 'old-b')
})

// --- 003 chats ------------------------------------------------------------------------------------

test('003 moves config/prompts/chats/*.json into data/chats', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/prompts/chats/c1.json'), '{"id":"c1"}')
  write(path.join(appDir, 'config/prompts/chats/c2.json'), '{"id":"c2"}')
  write(path.join(appDir, 'config/prompts/chats/notes.txt'), 'not a chat')

  await run('003-chats-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'chats/c1.json')), '{"id":"c1"}')
  assert.equal(read(path.join(dataDir, 'chats/c2.json')), '{"id":"c2"}')
  assert.equal(exists(path.join(dataDir, 'chats/notes.txt')), false)
  assert.deepEqual(fs.readdirSync(path.join(appDir, 'config/prompts/chats')), ['notes.txt'])
  assert.ok(lines.some(l => l.includes('2 chat(s)')))

  const after = snapshot(dataDir)
  await run('003-chats-to-data-dir', ctx)
  assert.deepEqual(snapshot(dataDir), after)
})

test('003 is a no-op on the current layout', () => assertNoOpOnCurrentLayout('003-chats-to-data-dir', (dataDir) => {
  write(path.join(dataDir, 'chats/c1/chat.json'), '{"id":"c1","schemaVersion":2}')
}))

test('003 keeps a chat that already exists in data/chats', async () => {
  const { appDir, dataDir, ctx } = setup()
  write(path.join(appDir, 'config/prompts/chats/c1.json'), 'old')
  write(path.join(dataDir, 'chats/c1.json'), 'new')

  await run('003-chats-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'chats/c1.json')), 'new')
  assert.equal(read(path.join(appDir, 'config/prompts/chats/c1.json')), 'old')
})

// --- 004 memories ---------------------------------------------------------------------------------

test('004 moves each entry of config/memories into data/memories', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/memories/memories.json'), '{"memories":[]}')
  write(path.join(appDir, 'config/memories/backups/memories.backup.json'), '{"b":1}')

  await run('004-memories-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'memories/memories.json')), '{"memories":[]}')
  assert.equal(read(path.join(dataDir, 'memories/backups/memories.backup.json')), '{"b":1}')
  assert.deepEqual(fs.readdirSync(path.join(appDir, 'config/memories')), [])
  assert.ok(lines.some(l => l.includes('2 memory item(s)')))

  const after = snapshot(dataDir)
  await run('004-memories-to-data-dir', ctx)
  assert.deepEqual(snapshot(dataDir), after)
})

test('004 is a no-op on the current layout', () => assertNoOpOnCurrentLayout('004-memories-to-data-dir', (dataDir) => {
  write(path.join(dataDir, 'memories/memories.json'), '{"memories":[1]}')
}))

test('004 skips entries that already exist in data/memories', async () => {
  const { appDir, dataDir, ctx } = setup()
  write(path.join(appDir, 'config/memories/memories.json'), 'old')
  write(path.join(dataDir, 'memories/memories.json'), 'new')

  await run('004-memories-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'memories/memories.json')), 'new')
  assert.equal(read(path.join(appDir, 'config/memories/memories.json')), 'old')
})

// --- 005 prompts ----------------------------------------------------------------------------------

test('005 moves config/prompts/templates.json and variables.json into data/prompts', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/prompts/templates.json'), '{"templates":{"t":{}}}')
  write(path.join(appDir, 'config/prompts/variables.json'), '{"variables":{"v":{}}}')
  write(path.join(appDir, 'config/prompts/other.json'), 'stays')

  await run('005-prompts-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'prompts/templates.json')), '{"templates":{"t":{}}}')
  assert.equal(read(path.join(dataDir, 'prompts/variables.json')), '{"variables":{"v":{}}}')
  assert.deepEqual(fs.readdirSync(path.join(appDir, 'config/prompts')), ['other.json'])
  assert.ok(lines.some(l => l.includes('2 prompt file(s)')))

  const after = snapshot(dataDir)
  await run('005-prompts-to-data-dir', ctx)
  assert.deepEqual(snapshot(dataDir), after)
})

test('005 is a no-op on the current layout', () => assertNoOpOnCurrentLayout('005-prompts-to-data-dir', (dataDir) => {
  write(path.join(dataDir, 'prompts/templates.json'), '{"templates":{"mine":{}}}')
  write(path.join(dataDir, 'prompts/variables.json'), '{"variables":{}}')
}))

test('005 keeps prompt files that already exist in data/prompts', async () => {
  const { appDir, dataDir, ctx } = setup()
  write(path.join(appDir, 'config/prompts/templates.json'), 'old')
  write(path.join(appDir, 'config/prompts/variables.json'), 'old-vars')
  write(path.join(dataDir, 'prompts/templates.json'), 'new')

  await run('005-prompts-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'prompts/templates.json')), 'new')
  assert.equal(read(path.join(appDir, 'config/prompts/templates.json')), 'old')
  assert.equal(read(path.join(dataDir, 'prompts/variables.json')), 'old-vars')
})

// --- 006 wallets ----------------------------------------------------------------------------------

test('006 moves the wallet files out of the old wallet plugin dir, keeping their file mode', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  const legacy = path.join(appDir, 'plugins/void-plugin-wallet/data')
  write(path.join(legacy, 'wallets.json'), '{"wallets":[]}', 0o600)
  write(path.join(legacy, 'known-tokens.json'), '{"tokens":[]}')
  write(path.join(legacy, 'settings.json'), '{"rpcUrl":null}', 0o600)
  write(path.join(legacy, 'cache.json'), 'stays')

  await run('006-wallets-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'wallets/wallets.json')), '{"wallets":[]}')
  assert.equal(read(path.join(dataDir, 'wallets/known-tokens.json')), '{"tokens":[]}')
  assert.equal(read(path.join(dataDir, 'wallets/settings.json')), '{"rpcUrl":null}')
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(dataDir, 'wallets/wallets.json')).mode & 0o777, 0o600)
    assert.equal(fs.statSync(path.join(dataDir, 'wallets/settings.json')).mode & 0o777, 0o600)
  }
  assert.deepEqual(fs.readdirSync(legacy), ['cache.json'])
  assert.ok(lines.some(l => l.includes('3 wallet file(s)')))

  const after = snapshot(dataDir)
  await run('006-wallets-to-data-dir', ctx)
  assert.deepEqual(snapshot(dataDir), after)
})

test('006 is a no-op on the current layout', () => assertNoOpOnCurrentLayout('006-wallets-to-data-dir', (dataDir) => {
  write(path.join(dataDir, 'wallets/wallets.json'), '{"wallets":[1]}')
}))

test('006 keeps wallet files that already exist in data/wallets', async () => {
  const { appDir, dataDir, ctx } = setup()
  const legacy = path.join(appDir, 'plugins/void-plugin-wallet/data')
  write(path.join(legacy, 'wallets.json'), 'old')
  write(path.join(dataDir, 'wallets/wallets.json'), 'new')

  await run('006-wallets-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'wallets/wallets.json')), 'new')
  assert.equal(read(path.join(legacy, 'wallets.json')), 'old')
})

// --- 007 neo4j config -----------------------------------------------------------------------------

test('007 moves config/neo4j.json into the data dir', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/neo4j.json'), '{"uri":"bolt://db:7687"}')
  write(path.join(appDir, 'config/plugins.json'), '{}')

  await run('007-neo4j-config-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'neo4j.json')), '{"uri":"bolt://db:7687"}')
  assert.equal(exists(path.join(appDir, 'config/neo4j.json')), false)
  assert.equal(read(path.join(appDir, 'config/plugins.json')), '{}', 'config/plugins.json is migration 008\'s')
  assert.deepEqual(lines, ['📦 Migrated neo4j.json from config/ to data/'])

  const after = snapshot(dataDir)
  await run('007-neo4j-config-to-data-dir', ctx)
  assert.deepEqual(snapshot(dataDir), after)
})

test('007 is a no-op on the current layout', () => assertNoOpOnCurrentLayout('007-neo4j-config-to-data-dir', (dataDir) => {
  write(path.join(dataDir, 'neo4j.json'), '{"uri":"bolt://localhost:7687"}')
}))

test('007 keeps data/neo4j.json when both exist', async () => {
  const { appDir, dataDir, ctx } = setup()
  write(path.join(appDir, 'config/neo4j.json'), 'old')
  write(path.join(dataDir, 'neo4j.json'), 'new')

  await run('007-neo4j-config-to-data-dir', ctx)

  assert.equal(read(path.join(dataDir, 'neo4j.json')), 'new')
  assert.equal(read(path.join(appDir, 'config/neo4j.json')), 'old')
})

// --- 008 plugin config ----------------------------------------------------------------------------

const PLUGIN_CONFIG = JSON.stringify({ 'void-plugin-mud': { enabled: false, mountPath: '/play', navConfig: { navTitle: 'Play' } } })
const M008 = '008-plugin-config-to-data-dir'

test('008 copies config/plugins.json to data/config/plugins.json and keeps the old file as a backup', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/plugins.json'), PLUGIN_CONFIG)
  write(path.join(appDir, 'config/secrets-allowlist.json'), '[]')

  await run(M008, ctx)

  assert.equal(read(path.join(dataDir, 'config/plugins.json')), PLUGIN_CONFIG)
  assert.equal(exists(path.join(appDir, 'config/plugins.json')), false)
  assert.equal(read(path.join(appDir, 'config/plugins.migrated.json')), PLUGIN_CONFIG)
  assert.equal(read(path.join(appDir, 'config/secrets-allowlist.json')), '[]', 'other config/ files stay')
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'config')), ['plugins.json'], 'no temp file left behind')
  assert.deepEqual(lines, ['📦 Migrated plugins.json from config/ to data/config/', '📦 Kept the old file as config/plugins.migrated.json'])

  const after = { app: snapshot(appDir), data: snapshot(dataDir) }
  await run(M008, ctx)
  assert.deepEqual({ app: snapshot(appDir), data: snapshot(dataDir) }, after, 'a second run changes nothing')
})

test('008 is a no-op on the current layout and on a fresh install', async () => {
  await assertNoOpOnCurrentLayout(M008, (dataDir) => write(path.join(dataDir, 'config/plugins.json'), PLUGIN_CONFIG))
  await assertNoOpOnCurrentLayout(M008, () => {})
})

test('008 keeps data/config/plugins.json when both exist and sets the old file aside', async () => {
  const { appDir, dataDir, ctx } = setup()
  write(path.join(appDir, 'config/plugins.json'), 'old')
  write(path.join(dataDir, 'config/plugins.json'), 'new')

  await run(M008, ctx)

  assert.equal(read(path.join(dataDir, 'config/plugins.json')), 'new')
  assert.equal(read(path.join(appDir, 'config/plugins.migrated.json')), 'old')
})

test('008 never overwrites an earlier backup: the old file then stays where it is', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/plugins.json'), 'old')
  write(path.join(appDir, 'config/plugins.migrated.json'), 'older')
  write(path.join(dataDir, 'config/plugins.json'), 'new')

  await run(M008, ctx)

  assert.equal(read(path.join(dataDir, 'config/plugins.json')), 'new')
  assert.equal(read(path.join(appDir, 'config/plugins.json')), 'old')
  assert.equal(read(path.join(appDir, 'config/plugins.migrated.json')), 'older')
  assert.match(lines.at(-1), /already exists; config\/plugins\.json is left where it is/)
})

test('008 still succeeds when config/ cannot be written (a read-only mount)', { skip: process.getuid?.() === 0 && 'root ignores directory permissions' }, async (t) => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/plugins.json'), PLUGIN_CONFIG)
  fs.chmodSync(path.join(appDir, 'config'), 0o555)
  t.after(() => fs.chmodSync(path.join(appDir, 'config'), 0o755))

  await run(M008, ctx)

  assert.equal(read(path.join(dataDir, 'config/plugins.json')), PLUGIN_CONFIG)
  assert.equal(read(path.join(appDir, 'config/plugins.json')), PLUGIN_CONFIG)
  assert.match(lines.at(-1), /Could not rename config\/plugins\.json/)
})

test('009 rewrites only old /wallet/assets/ token logo paths and is idempotent', () => {
  const { dataDir, ctx } = setup()
  const file = path.join(dataDir, 'wallets/known-tokens.json')
  write(file, JSON.stringify({ tokens: {
    a: { symbol: 'A', logoURI: '/wallet/assets/clawed.jpg' },
    b: { symbol: 'B', logoURI: 'https://example.com/wallet/assets/b.png' },
    c: { symbol: 'C', logoURI: '/tokens/c.png' },
    d: { symbol: 'D' }
  } }))
  migrations['009-known-token-logo-paths'].up(ctx)
  const tokens = JSON.parse(read(file)).tokens
  assert.equal(tokens.a.logoURI, '/tokens/clawed.jpg')
  assert.equal(tokens.b.logoURI, 'https://example.com/wallet/assets/b.png')
  assert.equal(tokens.c.logoURI, '/tokens/c.png')
  assert.equal('logoURI' in tokens.d, false)
  const once = read(file)
  migrations['009-known-token-logo-paths'].up(ctx)
  assert.equal(read(file), once)
})

test('009 does nothing without a known-tokens file', () => {
  const { dataDir, ctx } = setup()
  migrations['009-known-token-logo-paths'].up(ctx)
  assert.deepEqual(snapshot(dataDir), {})
})

// --- 010 AI provider settings --------------------------------------------------------------------

const AI_PROVIDERS = JSON.stringify({ version: 2, presets: { local: { name: 'Local', harness: 'chat', backend: 'ollama' } } })
const M010 = '010-ai-providers-to-data-dir'

test('010 copies config/ai-providers.json to data/ai-providers.json and keeps the old file as a backup', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/ai-providers.json'), AI_PROVIDERS)
  write(path.join(appDir, 'config/secrets-allowlist.json'), '[]')

  await run(M010, ctx)

  assert.equal(read(path.join(dataDir, 'ai-providers.json')), AI_PROVIDERS)
  assert.equal(exists(path.join(appDir, 'config/ai-providers.json')), false)
  assert.equal(read(path.join(appDir, 'config/ai-providers.migrated.json')), AI_PROVIDERS)
  assert.equal(read(path.join(appDir, 'config/secrets-allowlist.json')), '[]', 'other config/ files stay')
  assert.deepEqual(fs.readdirSync(dataDir), ['ai-providers.json'], 'no temp file left behind')
  assert.deepEqual(lines, ['📦 Migrated ai-providers.json from config/ to data/', '📦 Kept the old file as config/ai-providers.migrated.json'])

  const after = { app: snapshot(appDir), data: snapshot(dataDir) }
  await run(M010, ctx)
  assert.deepEqual({ app: snapshot(appDir), data: snapshot(dataDir) }, after, 'a second run changes nothing')
})

test('010 is a no-op on the current layout and on a fresh install', async () => {
  await assertNoOpOnCurrentLayout(M010, (dataDir) => write(path.join(dataDir, 'ai-providers.json'), AI_PROVIDERS))
  await assertNoOpOnCurrentLayout(M010, () => {})
})

test('010 keeps data/ai-providers.json when both exist and sets the old file aside', async () => {
  const { appDir, dataDir, ctx } = setup()
  write(path.join(appDir, 'config/ai-providers.json'), 'old')
  write(path.join(dataDir, 'ai-providers.json'), 'new')

  await run(M010, ctx)

  assert.equal(read(path.join(dataDir, 'ai-providers.json')), 'new')
  assert.equal(exists(path.join(appDir, 'config/ai-providers.json')), false)
  assert.equal(read(path.join(appDir, 'config/ai-providers.migrated.json')), 'old')
})

test('010 never overwrites an earlier backup: the old file then stays where it is', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/ai-providers.json'), 'old')
  write(path.join(appDir, 'config/ai-providers.migrated.json'), 'older')

  await run(M010, ctx)

  assert.equal(read(path.join(dataDir, 'ai-providers.json')), 'old')
  assert.equal(read(path.join(appDir, 'config/ai-providers.json')), 'old')
  assert.equal(read(path.join(appDir, 'config/ai-providers.migrated.json')), 'older')
  assert.match(lines.at(-1), /already exists; config\/ai-providers\.json is left where it is/)
})

test('010 still succeeds when config/ cannot be written (a read-only mount)', { skip: process.getuid?.() === 0 && 'root ignores directory permissions' }, async (t) => {
  const { appDir, dataDir, ctx, lines } = setup()
  write(path.join(appDir, 'config/ai-providers.json'), AI_PROVIDERS)
  fs.chmodSync(path.join(appDir, 'config'), 0o555)
  t.after(() => fs.chmodSync(path.join(appDir, 'config'), 0o755))

  await run(M010, ctx)

  assert.equal(read(path.join(dataDir, 'ai-providers.json')), AI_PROVIDERS)
  assert.equal(read(path.join(appDir, 'config/ai-providers.json')), AI_PROVIDERS)
  assert.match(lines.at(-1), /Could not rename config\/ai-providers\.json/)
})

// --- 011 peers an older release marked verified ---------------------------------------------------

const M011 = '011-reset-legacy-verified-peers'
const PEERS = 'federation/peers.json'
const peer = (serverId, trustLevel, extra = {}) => ({ serverId, publicKey: `pk-${serverId}`, endpoint: `https://${serverId}.example`, trustLevel, healthScore: 1, ...extra })

test('011 puts verified peers back to seen with a re-verify mark and leaves every other peer and field alone', async () => {
  const { appDir, dataDir, ctx, lines } = setup()
  const others = [
    peer('void-trusted', 'trusted', { verifiedAt: '2026-01-02T00:00:00.000Z', isProtected: true }),
    peer('void-blocked', 'blocked', { blockedAt: '2026-01-03T00:00:00.000Z', blockReason: 'spam', verifiedAt: '2026-01-02T00:00:00.000Z' }),
    peer('void-seen', 'seen'),
    peer('void-unknown', 'unknown'),
    { serverId: 'void-nolevel', endpoint: 'relay://void-nolevel' }
  ]
  const verified = [peer('void-a', 'verified', { verifiedAt: '2026-01-01T00:00:00.000Z', customName: 'Ana', capabilities: ['memory'] }), peer('void-b', 'verified')]
  write(path.join(dataDir, PEERS), JSON.stringify([verified[0], ...others, verified[1]]), 0o600)
  write(path.join(dataDir, 'federation/identity.json'), '{"serverId":"void-me"}')
  write(path.join(dataDir, 'federation/removed-blocks.json'), '{"void-gone":{"blockReason":"x"}}')
  const beforeElsewhere = { app: snapshot(appDir), identity: read(path.join(dataDir, 'federation/identity.json')), blocks: read(path.join(dataDir, 'federation/removed-blocks.json')) }

  await run(M011, ctx)

  const after = JSON.parse(read(path.join(dataDir, PEERS)))
  const [a, ...rest] = after
  const b = rest.pop()
  assert.deepEqual(rest, others)
  const { reverify, ...aRest } = a
  const { verifiedAt, ...aBefore } = verified[0]
  assert.deepEqual(aRest, { ...aBefore, trustLevel: 'seen' })
  assert.deepEqual([reverify.reason, reverify.verifiedAt], ['legacy-verification', verifiedAt])
  assert.ok(Date.parse(reverify.at))
  assert.deepEqual(b, { ...verified[1], trustLevel: 'seen', reverify: { reason: 'legacy-verification', at: reverify.at } })
  assert.equal(fs.statSync(path.join(dataDir, PEERS)).mode & 0o777, 0o600)
  assert.deepEqual(Object.keys(snapshot(dataDir)).sort(), ['federation/identity.json', PEERS, 'federation/removed-blocks.json'].sort(), 'no temp file left behind')
  assert.deepEqual({ app: snapshot(appDir), identity: read(path.join(dataDir, 'federation/identity.json')), blocks: read(path.join(dataDir, 'federation/removed-blocks.json')) }, beforeElsewhere)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /Reset 2 federation peer\(s\) from verified to seen: void-a, void-b/)

  // Running it again changes nothing, not even the file's timestamp-bearing mark
  const once = read(path.join(dataDir, PEERS))
  await run(M011, ctx)
  assert.equal(read(path.join(dataDir, PEERS)), once)
  assert.equal(lines.length, 1)
})

test('011 does nothing without a peers file, without verified peers, or with a file that is not a peer list', async () => {
  await assertNoOpOnCurrentLayout(M011, () => {})
  await assertNoOpOnCurrentLayout(M011, (dataDir) => write(path.join(dataDir, PEERS), JSON.stringify([peer('void-trusted', 'trusted'), peer('void-seen', 'seen'), null])))
  await assertNoOpOnCurrentLayout(M011, (dataDir) => write(path.join(dataDir, PEERS), '{"peers":[]}'))
})
