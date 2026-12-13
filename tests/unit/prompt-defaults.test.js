// Shipped prompt defaults: content hashes, the manifest guard, and the startup upgrade that replaces
// never-customised copies of old shipped defaults with the current ones.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-defaults-'))
const PROMPTS = path.join(process.env.VOID_DATA_DIR, 'prompts')

const ROOT = path.join(__dirname, '../..')
const TEMPLATE_DIR = path.join(ROOT, 'data_template/prompts')
const defaults = require('../../server/lib/prompt-defaults')

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const shipped = {
  templates: readJson(path.join(TEMPLATE_DIR, 'templates.json')).templates,
  variables: readJson(path.join(TEMPLATE_DIR, 'variables.json')).variables
}

// The shipped chat templates before the memory context moved after the history (so provider prompt
// caches can hit on the history); every older shipped version below is built from these.
const BEFORE_MEMORY_MOVE = {
  chat: {
    template: '{{#systemPrompt}}{{systemPrompt}}\n\n{{/systemPrompt}}{{#memoryContext}}{{memoryContext}}\n{{/memoryContext}}{{#memoryInstructions}}\n{{memoryInstructions}}\n{{/memoryInstructions}}{{#chatHistory}}{{.}}\n{{/chatHistory}}User: {{userMessage}}\nAssistant:',
    variables: ['systemPrompt', 'memoryContext', 'memoryInstructions', 'chatHistory', 'userMessage']
  },
  clawedegregore: {
    template: '{{clawedPersona}}\n\n{{systemContext}}\n{{#memoryContext}}\n{{memoryContext}}\n{{/memoryContext}}\n{{#memoryInstructions}}\n{{memoryInstructions}}\n{{/memoryInstructions}}\n{{#chatHistory}}{{.}}\n{{/chatHistory}}\nUser: {{userMessage}}\nClawed:',
    variables: ['clawedPersona', 'systemContext', 'memoryContext', 'memoryInstructions', 'chatHistory', 'userMessage']
  }
}
const beforeMemoryMove = (id) => ({ ...shipped.templates[id], ...BEFORE_MEMORY_MOVE[id] })
// Before the AI preset rework the shipped chat templates also pinned a provider
const pinnedVersion = (id) => ({ ...beforeMemoryMove(id), provider: { key: 'lmstudio', modelType: 'medium' } })

// --- hashing --------------------------------------------------------------------------------------

test('hashItem ignores key order, formatting and timestamps, and nothing else', () => {
  const a = { id: 'x', name: 'X', variables: ['a', 'b'], settings: { t: 1, m: 2 }, createdAt: '2025', updatedAt: '2025' }
  const b = { updatedAt: '2026', settings: { m: 2, t: 1 }, variables: ['a', 'b'], name: 'X', id: 'x' }
  assert.equal(defaults.hashItem(a), defaults.hashItem(b))
  assert.match(defaults.hashItem(a), /^[0-9a-f]{64}$/)
  assert.notEqual(defaults.hashItem(a), defaults.hashItem({ ...b, variables: ['b', 'a'] }))
  assert.notEqual(defaults.hashItem(a), defaults.hashItem({ ...b, name: 'Y' }))
})

// --- the upgrade ------------------------------------------------------------------------------------

const manifestFor = (items, previousByItem) => Object.fromEntries(Object.entries(items).map(([id, item]) => [
  id, { current: defaults.hashItem(item), previous: (previousByItem[id] || []).map(defaults.hashItem) }
]))

test('upgradeShippedDefaults replaces an untouched old default, leaves customised items, and is idempotent', () => {
  const oldDefault = { id: 'greet', name: 'Greet', content: 'hello' }
  const newDefault = { id: 'greet', name: 'Greet', content: 'hello there' }
  const otherOld = { id: 'bye', name: 'Bye', content: 'bye' }
  const otherNew = { id: 'bye', name: 'Bye', content: 'goodbye' }
  const current = { greet: newDefault, bye: otherNew }
  const manifest = manifestFor(current, { greet: [oldDefault], bye: [otherOld] })

  const stored = {
    greet: { ...oldDefault, updatedAt: 'whenever' },     // never customised
    bye: { ...otherOld, content: 'see you, my own words' }, // customised
    mine: { id: 'mine', name: 'Mine', content: 'user item' } // not shipped at all
  }
  const logs = []
  const upgrades = defaults.upgradeShippedDefaults({ kind: 'variables', stored, defaults: current, manifest, log: (m) => logs.push(m) })
  assert.deepEqual(upgrades.map(u => u.id), ['greet'])
  assert.deepEqual(upgrades[0].next, newDefault)
  assert.equal(upgrades[0].previous.content, 'hello')
  assert.ok(logs.some(l => l.includes('greet')))

  const applied = { ...stored, greet: upgrades[0].next }
  assert.deepEqual(defaults.upgradeShippedDefaults({ kind: 'variables', stored: applied, defaults: current, manifest, log: () => {} }), [])
})

test('an item whose shipped default was removed, or with no manifest entry, is left alone', () => {
  const stored = { gone: { id: 'gone', content: 'a' }, nomanifest: { id: 'nomanifest', content: 'a' } }
  const current = { nomanifest: { id: 'nomanifest', content: 'b' } }
  assert.deepEqual(defaults.upgradeShippedDefaults({ kind: 'variables', stored, defaults: current, manifest: {}, log: () => {} }), [])
})

// --- manifest guard -----------------------------------------------------------------------------------

test('the shipped-defaults manifest is current (run: node scripts/prompt-defaults-manifest.js)', () => {
  const manifest = defaults.loadManifest()
  assert.ok(manifest, 'data_template/prompts/defaults-manifest.json exists')
  for (const kind of defaults.KINDS) {
    assert.deepEqual(Object.keys(manifest[kind]).sort(), Object.keys(shipped[kind]).sort(), `${kind}: one entry per shipped item`)
    for (const [id, item] of Object.entries(shipped[kind])) {
      assert.equal(manifest[kind][id].current, defaults.hashItem(item), `${kind}/${id} hash is stale`)
      assert.ok(!manifest[kind][id].previous.includes(manifest[kind][id].current), `${kind}/${id} lists its current hash as previous`)
    }
  }
  assert.deepEqual(defaults.buildManifest(shipped, manifest), manifest, 'regenerating changes nothing')
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/prompt-defaults-manifest.js'), '--check'], { cwd: ROOT, stdio: 'pipe' })
})

test('buildManifest moves a changed hash into previous and keeps older ones', () => {
  const v1 = { a: { id: 'a', content: '1' } }
  const v2 = { a: { id: 'a', content: '2' } }
  const v3 = { a: { id: 'a', content: '3' } }
  const m1 = defaults.buildManifest({ templates: {}, variables: v1 }, null)
  const m2 = defaults.buildManifest({ templates: {}, variables: v2 }, m1)
  const m3 = defaults.buildManifest({ templates: {}, variables: v3 }, m2)
  assert.equal(m3.variables.a.current, defaults.hashItem(v3.a))
  assert.deepEqual(m3.variables.a.previous, [defaults.hashItem(v1.a), defaults.hashItem(v2.a)])
  // going back to an old version makes it current again and not previous
  const back = defaults.buildManifest({ templates: {}, variables: v1 }, m3)
  assert.deepEqual(back.variables.a.previous, [defaults.hashItem(v2.a), defaults.hashItem(v3.a)])
})

test('the manifest knows earlier shipped versions recovered from git history', () => {
  const manifest = defaults.loadManifest()
  for (const id of ['chat', 'clawedegregore']) {
    assert.ok(manifest.templates[id].previous.includes(defaults.hashItem(pinnedVersion(id))), `${id}: old pinned version is known`)
    assert.ok(manifest.templates[id].previous.includes(defaults.hashItem(beforeMemoryMove(id))), `${id}: the version before the memory move is known`)
  }
  // and the first release's templates, from before memory instructions were added to them
  for (const id of ['chat', 'clawedegregore']) assert.ok(manifest.templates[id].previous.length >= 2, id)
})

// --- at startup ---------------------------------------------------------------------------------------

test('loading prompts upgrades untouched old defaults, records a version, and leaves customised ones', () => {
  // An install that still has the version shipped before the memory move, untouched
  const oldChat = beforeMemoryMove('chat')
  const customEgregore = { ...pinnedVersion('clawedegregore'), template: 'my own template' }
  fs.mkdirSync(PROMPTS, { recursive: true })
  fs.writeFileSync(path.join(PROMPTS, 'templates.json'), JSON.stringify({
    templates: { chat: oldChat, clawedegregore: customEgregore, mine: { id: 'mine', name: 'Mine', template: 'x', variables: [] } }
  }))

  const promptService = require('../../server/services/prompt-service')
  const history = require('../../server/services/prompt-history')
  promptService.loadTemplates()

  assert.deepEqual(promptService.getTemplate('chat'), shipped.templates.chat)
  assert.equal(promptService.getTemplate('clawedegregore').template, 'my own template')
  assert.equal(promptService.getTemplate('mine').template, 'x')
  const onDisk = readJson(path.join(PROMPTS, 'templates.json')).templates
  assert.deepEqual(onDisk.chat, shipped.templates.chat)

  const versions = history.listVersions('templates', 'chat')
  assert.deepEqual(versions.map(v => v.reason), ['default-upgrade', 'baseline'])
  assert.equal(history.getVersion('templates', 'chat', versions[1].version).item.template, oldChat.template)
  assert.deepEqual(history.listVersions('templates', 'clawedegregore'), [])

  // idempotent: loading again changes nothing and records nothing
  const before = fs.readFileSync(path.join(PROMPTS, 'templates.json'), 'utf8')
  promptService.loadTemplates()
  assert.equal(fs.readFileSync(path.join(PROMPTS, 'templates.json'), 'utf8'), before)
  assert.equal(history.listVersions('templates', 'chat').length, 2)
})
