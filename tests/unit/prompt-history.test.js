// Version history for prompt templates and variables: snapshots on every save, the 50-version cap,
// the line diff, and revert (which adds a version instead of removing any).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.VOID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-history-'))
const HISTORY = path.join(process.env.VOID_DATA_DIR, 'prompts', 'history')

const { lineDiff } = require('../../server/lib/line-diff')
const history = require('../../server/services/prompt-history')
const promptService = require('../../server/services/prompt-service')

const versionFiles = (kind, id) => fs.readdirSync(path.join(HISTORY, kind, id)).sort()

// --- line diff -------------------------------------------------------------------------------------

test('lineDiff marks kept, removed and added lines in order', () => {
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nx\nc\nd'), [
    { type: 'same', text: 'a' },
    { type: 'del', text: 'b' },
    { type: 'add', text: 'x' },
    { type: 'same', text: 'c' },
    { type: 'add', text: 'd' }
  ])
  assert.deepEqual(lineDiff('', 'one'), [{ type: 'del', text: '' }, { type: 'add', text: 'one' }])
  assert.deepEqual(lineDiff('same', 'same'), [{ type: 'same', text: 'same' }])
})

test('lineDiff keeps the longest common run of lines', () => {
  const ops = lineDiff('1\n2\n3\n4\n5', '0\n1\n2\n4\n5\n6')
  assert.deepEqual(ops.filter(o => o.type === 'same').map(o => o.text), ['1', '2', '4', '5'])
  assert.deepEqual(ops.filter(o => o.type === 'del').map(o => o.text), ['3'])
  assert.deepEqual(ops.filter(o => o.type === 'add').map(o => o.text), ['0', '6'])
})

// --- snapshots ------------------------------------------------------------------------------------

test('every save writes a snapshot file under data/prompts/history/<kind>/<id>/', () => {
  const created = promptService.createVariable({ id: 'histVar', name: 'Hist', content: 'v1' })
  assert.equal(created.success, true)
  promptService.updateVariable('histVar', { content: 'v2' })
  promptService.updateVariable('histVar', { content: 'v3' })

  const files = versionFiles('variables', 'histVar')
  assert.equal(files.length, 3)
  assert.ok(files.every(f => /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/.test(f)), files.join(', '))
  const snap = JSON.parse(fs.readFileSync(path.join(HISTORY, 'variables', 'histVar', files[2]), 'utf8'))
  assert.equal(snap.item.content, 'v3')
  assert.equal(snap.reason, 'update')
  assert.match(snap.hash, /^[0-9a-f]{64}$/)
  // no temp files are left behind by the atomic writes
  assert.ok(!fs.readdirSync(path.join(HISTORY, 'variables', 'histVar')).some(f => f.endsWith('.tmp')))

  const listed = history.listVersions('variables', 'histVar')
  assert.deepEqual(listed.map(v => v.reason), ['update', 'update', 'create'], 'newest first')
  assert.equal(history.getVersion('variables', 'histVar', listed[1].version).item.content, 'v2')
})

test('the first save of an item with no history also keeps the state it replaced', () => {
  // a core variable shipped in data_template has no history until it is first saved
  const before = promptService.getVariable('systemContext')
  promptService.updateVariable('systemContext', { content: 'edited context' })
  const listed = history.listVersions('variables', 'systemContext')
  assert.deepEqual(listed.map(v => v.reason), ['update', 'baseline'])
  assert.equal(history.getVersion('variables', 'systemContext', listed[1].version).item.content, before.content)
})

test('history keeps at most 50 versions per item and prunes the oldest', () => {
  promptService.createTemplate({ id: 'capTpl', name: 'Cap', template: 'rev 0' })
  for (let i = 1; i <= 60; i++) promptService.updateTemplate('capTpl', { template: `rev ${i}` })
  const listed = history.listVersions('templates', 'capTpl')
  assert.equal(listed.length, 50)
  assert.equal(versionFiles('templates', 'capTpl').length, 50)
  const oldest = history.getVersion('templates', 'capTpl', listed.at(-1).version)
  assert.equal(oldest.item.template, 'rev 11')
  assert.equal(history.getVersion('templates', 'capTpl', listed[0].version).item.template, 'rev 60')
})

test('ids that are not safe file names still get their own history directory, inside the history root', () => {
  promptService.createVariable({ id: '../escape', name: 'Odd', content: 'x' })
  assert.equal(history.listVersions('variables', '../escape').length, 1)
  assert.ok(!fs.existsSync(path.join(process.env.VOID_DATA_DIR, 'prompts', 'escape')))
  assert.equal(history.getVersion('variables', 'histVar', '../../templates'), null, 'bad version ids are rejected')
  assert.throws(() => history.listVersions('secrets', 'x'), /kind/)
})

// --- diff and revert --------------------------------------------------------------------------------

test('diffVersions compares two versions, or a version with the current item', () => {
  promptService.createTemplate({ id: 'diffTpl', name: 'Diff', template: 'line one\nline two\nline three' })
  promptService.updateTemplate('diffTpl', { template: 'line one\nline 2\nline three' })
  const [newer, older] = history.listVersions('templates', 'diffTpl')

  const d = history.diffVersions('templates', 'diffTpl', older.version, newer.version)
  assert.ok(d.lines.some(l => l.type === 'del' && l.text === 'line two'))
  assert.ok(d.lines.some(l => l.type === 'add' && l.text === 'line 2'))
  assert.ok(d.lines.some(l => l.type === 'same' && l.text === 'line three'))

  promptService.updateTemplate('diffTpl', { name: 'Renamed' })
  const current = history.diffVersions('templates', 'diffTpl', older.version, 'current', promptService.getTemplate('diffTpl'))
  assert.ok(current.lines.some(l => l.type === 'add' && l.text.includes('Renamed')))
  assert.equal(history.diffVersions('templates', 'diffTpl', '2000-01-01T00-00-00-000Z', 'current', {}), null)
})

test('revert restores a version as a new version and keeps the whole history', () => {
  promptService.createTemplate({ id: 'revTpl', name: 'Rev', template: 'first', settings: { temperature: 0.5 } })
  promptService.updateTemplate('revTpl', { template: 'second', settings: { temperature: 0.9 } })
  const versions = history.listVersions('templates', 'revTpl')
  const first = versions.at(-1)

  const r = promptService.revertTemplate('revTpl', first.version)
  assert.equal(r.success, true)
  assert.equal(r.template.template, 'first')
  assert.deepEqual(r.template.settings, { temperature: 0.5 })
  assert.equal(promptService.getTemplate('revTpl').template, 'first')

  const after = history.listVersions('templates', 'revTpl')
  assert.equal(after.length, versions.length + 1)
  assert.equal(after[0].reason, 'revert')
  assert.equal(after[0].revertedFrom, first.version)
  assert.deepEqual(after.slice(1).map(v => v.version), versions.map(v => v.version), 'nothing was removed')

  assert.equal(promptService.revertTemplate('revTpl', '1999-01-01T00-00-00-000Z').success, false)
  assert.equal(promptService.revertTemplate('missingTpl', first.version).success, false)
})

test('variables revert the same way', () => {
  promptService.createVariable({ id: 'revVar', name: 'RV', content: 'old' })
  promptService.updateVariable('revVar', { content: 'new' })
  const old = history.listVersions('variables', 'revVar').at(-1)
  const r = promptService.revertVariable('revVar', old.version)
  assert.equal(r.success, true)
  assert.equal(promptService.getVariable('revVar').content, 'old')
  assert.equal(history.listVersions('variables', 'revVar')[0].reason, 'revert')
})

test('reset to default is recorded too', () => {
  promptService.updateTemplate('chat', { template: 'custom' })
  promptService.resetTemplate('chat')
  assert.equal(history.listVersions('templates', 'chat')[0].reason, 'reset')
})
