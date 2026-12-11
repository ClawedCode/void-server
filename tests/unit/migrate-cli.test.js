const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { main, defaultOptions } = require('../../scripts/migrate')
const { ledgerFile } = require('../../server/lib/migrations')

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

const writeMigration = (dir, id, body) => {
  fs.mkdirSync(dir, { recursive: true })
  const up = body || `require('fs').appendFileSync(require('path').join(ctx.dataDir, 'order.txt'), '${id}\\n')`
  fs.writeFileSync(path.join(dir, `${id}.js`),
    `module.exports = { id: '${id}', description: 'describe ${id}', up: async (ctx) => { ${up} } }`)
}

// A temp install: core migrations, one plugin with migrations, a data dir, and captured output.
const setup = () => {
  const root = tmpDir('migrate-cli-')
  const coreDir = path.join(root, 'core-migrations')
  const pluginsDir = path.join(root, 'plugins')
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir)
  writeMigration(coreDir, '001-core-one')
  writeMigration(coreDir, '002-core-two')
  const pluginDir = path.join(pluginsDir, 'void-plugin-demo')
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify({ name: 'void-plugin-demo', version: '0.1.0' }))
  writeMigration(path.join(pluginDir, 'migrations'), '001-plugin-one')

  const lines = []
  const log = { info: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push(a.join(' ')), error: (...a) => lines.push(a.join(' ')) }
  const options = { dataDir, appDir: root, coreDir, pluginDirs: [pluginsDir], pluginConfig: {}, appVersion: '3.2.1', log }
  return { root, coreDir, dataDir, pluginDir, lines, options }
}

const readOrder = (dir) => {
  const file = path.join(dir, 'order.txt')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []
}

test('--status lists pending core and plugin migrations and writes nothing', async () => {
  const { dataDir, lines, options } = setup()

  const code = await main(['--status'], options)

  assert.equal(code, 0)
  const out = lines.join('\n')
  assert.match(out, /core: 0 applied, 2 pending/)
  assert.match(out, /001-core-one - describe 001-core-one/)
  assert.match(out, /void-plugin-demo: 0 applied, 1 pending/)
  assert.deepEqual(fs.readdirSync(dataDir), [])
})

test('a plain run applies core then plugin migrations; status then shows them applied', async () => {
  const { dataDir, lines, options } = setup()

  assert.equal(await main([], options), 0)
  assert.deepEqual(readOrder(dataDir), ['001-core-one', '002-core-two'])
  assert.deepEqual(readOrder(path.join(dataDir, 'void-plugin-demo')), ['001-plugin-one'])
  const ledger = JSON.parse(fs.readFileSync(ledgerFile(dataDir), 'utf8'))
  assert.deepEqual(ledger.applied.map(e => `${e.namespace}:${e.id}`),
    ['core:001-core-one', 'core:002-core-two', 'void-plugin-demo:001-plugin-one'])
  assert.ok(ledger.applied.every(e => e.appVersion === '3.2.1'))

  lines.length = 0
  assert.equal(await main(['--status'], options), 0)
  const out = lines.join('\n')
  assert.match(out, /core: 2 applied, 0 pending/)
  assert.match(out, /void-plugin-demo: 1 applied, 0 pending/)
  assert.match(out, /001-core-one \(applied .*, app 3\.2\.1\)/)

  lines.length = 0
  assert.equal(await main([], options), 0)
  assert.match(lines.join('\n'), /up to date/i)
})

test('--dry-run reports what would run without running or writing anything', async () => {
  const { dataDir, lines, options } = setup()

  assert.equal(await main(['--dry-run'], options), 0)

  const out = lines.join('\n')
  assert.match(out, /Would run migration core:001-core-one/)
  assert.match(out, /Would run migration void-plugin-demo:001-plugin-one/)
  assert.deepEqual(fs.readdirSync(dataDir), [])
})

test('a failing core migration exits 1, reports the error and runs no plugin migrations', async () => {
  const { coreDir, dataDir, lines, options } = setup()
  writeMigration(coreDir, '003-core-broken', "throw new Error('cannot parse old file')")

  assert.equal(await main([], options), 1)

  assert.match(lines.join('\n'), /core:003-core-broken failed: cannot parse old file/)
  assert.deepEqual(readOrder(dataDir), ['001-core-one', '002-core-two'])
  assert.deepEqual(readOrder(path.join(dataDir, 'void-plugin-demo')), [])
})

test('--core runs only the core migrations', async () => {
  const { dataDir, options } = setup()
  assert.equal(await main(['--core'], options), 0)
  assert.deepEqual(readOrder(dataDir), ['001-core-one', '002-core-two'])
  assert.equal(fs.existsSync(path.join(dataDir, 'void-plugin-demo', 'order.txt')), false)
})

test('disabled plugins are left alone', async () => {
  const { dataDir, lines, options } = setup()
  assert.equal(await main(['--status'], { ...options, pluginConfig: { 'void-plugin-demo': { enabled: false } } }), 0)
  assert.doesNotMatch(lines.join('\n'), /void-plugin-demo/)
  assert.equal(await main([], { ...options, pluginConfig: { 'void-plugin-demo': { enabled: false } } }), 0)
  assert.equal(fs.existsSync(path.join(dataDir, 'void-plugin-demo')), false)
})

test('malformed migrations make --status exit 1 with the problem', async () => {
  const { coreDir, lines, options } = setup()
  fs.writeFileSync(path.join(coreDir, 'nope.js'), 'module.exports = {}')
  assert.equal(await main(['--status'], options), 1)
  assert.match(lines.join('\n'), /nope\.js/)
})

test('unknown or conflicting flags print usage and exit 2; --help exits 0', async () => {
  const { lines, options } = setup()
  assert.equal(await main(['--frobnicate'], options), 2)
  assert.match(lines.join('\n'), /Usage/)
  assert.equal(await main(['--status', '--dry-run'], options), 2)
  lines.length = 0
  assert.equal(await main(['--help'], options), 0)
  assert.match(lines.join('\n'), /--status/)
})

test('defaults: the install dir is ctx.appDir unless VOID_MIGRATIONS_APP_DIR points elsewhere', (t) => {
  const repoRoot = path.join(__dirname, '../..')
  const saved = process.env.VOID_MIGRATIONS_APP_DIR
  t.after(() => {
    if (saved === undefined) delete process.env.VOID_MIGRATIONS_APP_DIR
    else process.env.VOID_MIGRATIONS_APP_DIR = saved
  })

  delete process.env.VOID_MIGRATIONS_APP_DIR
  const defaults = defaultOptions()
  assert.equal(defaults.appDir, repoRoot)
  assert.equal(defaults.coreDir, path.join(repoRoot, 'scripts', 'migrations'))
  assert.equal(defaults.dataDir, require('../../server/utils/data-dir').DATA_DIR)

  const elsewhere = tmpDir('migrate-app-')
  process.env.VOID_MIGRATIONS_APP_DIR = elsewhere
  assert.equal(defaultOptions().appDir, elsewhere)
})
