const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { seedMoods, TEMPLATE_DIR } = require('../../server/services/mood-loader')

const roots = []
after(() => roots.forEach(root => fs.rmSync(root, { recursive: true, force: true })))

const tempDirs = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mood-seed-'))
  roots.push(root)
  const templateDir = path.join(root, 'template')
  fs.mkdirSync(templateDir)
  fs.writeFileSync(path.join(templateDir, 'calm.md'), 'shipped calm')
  fs.writeFileSync(path.join(templateDir, 'storm.md'), 'shipped storm')
  fs.writeFileSync(path.join(templateDir, 'notes.txt'), 'not a mood')
  return { root, templateDir, moodsDir: path.join(root, 'data', 'audio', 'moods') }
}

test('seeds every shipped mood into a missing data directory', async () => {
  const { templateDir, moodsDir } = tempDirs()
  const copied = await seedMoods(templateDir, moodsDir)
  assert.deepEqual(copied.sort(), ['calm.md', 'storm.md'])
  assert.equal(fs.readFileSync(path.join(moodsDir, 'calm.md'), 'utf8'), 'shipped calm')
  assert.equal(fs.existsSync(path.join(moodsDir, 'notes.txt')), false)
})

test('restores missing moods and never overwrites edited or user-made ones', async () => {
  const { templateDir, moodsDir } = tempDirs()
  fs.mkdirSync(moodsDir, { recursive: true })
  fs.writeFileSync(path.join(moodsDir, 'calm.md'), 'my edited calm')
  fs.writeFileSync(path.join(moodsDir, 'mine.md'), 'my own mood')

  const copied = await seedMoods(templateDir, moodsDir)

  assert.deepEqual(copied, ['storm.md'])
  assert.equal(fs.readFileSync(path.join(moodsDir, 'calm.md'), 'utf8'), 'my edited calm')
  assert.equal(fs.readFileSync(path.join(moodsDir, 'mine.md'), 'utf8'), 'my own mood')
  assert.equal(fs.readFileSync(path.join(moodsDir, 'storm.md'), 'utf8'), 'shipped storm')
  assert.deepEqual(await seedMoods(templateDir, moodsDir), [])
})

test('a missing template directory seeds nothing', async () => {
  const { root, moodsDir } = tempDirs()
  assert.deepEqual(await seedMoods(path.join(root, 'absent'), moodsDir), [])
  assert.equal(fs.existsSync(moodsDir), false)
})

test('the shipped mood library lives in data_template', () => {
  const moods = fs.readdirSync(TEMPLATE_DIR).filter(f => f.endsWith('.md'))
  assert.ok(moods.length > 0)
})
