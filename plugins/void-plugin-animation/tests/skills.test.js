// Content-skill registry: skill.json schema validation at load; invalid skills are skipped and listed
// with every problem, never thrown.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { loadSkills } = require('../server/skills')
const { loadAssetLibrary } = require('../server/assets')

const library = loadAssetLibrary()

const tmpDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animation-skills-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const validJson = (extra = {}) => ({
  id: 'demo',
  name: 'Demo',
  kind: 'canvas',
  version: '1.0.0',
  description: 'A test skill.',
  tags: ['test'],
  params: [{ name: 'speed', type: 'float', min: 0, max: 2, default: 1, role: 'speed' }],
  assets: ['prng@1'],
  example: 'example.js',
  ...extra
})

// Writes skills { dirName: { json, md, files } } and loads them
const write = (t, skills) => {
  const root = tmpDir(t)
  for (const [dir, { json, md = '# Demo\n\nHow it works.', files = { 'example.js': '// @use prng@1\nfunction render (ctx) {}' } }] of Object.entries(skills)) {
    fs.mkdirSync(path.join(root, dir))
    if (json !== undefined) fs.writeFileSync(path.join(root, dir, 'skill.json'), typeof json === 'string' ? json : JSON.stringify(json))
    if (md !== null) fs.writeFileSync(path.join(root, dir, 'SKILL.md'), md)
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(root, dir, name), body)
  }
  return loadSkills(root, { library })
}

const errorsOf = (result, dir) => result.invalid.find(i => i.dir === dir)?.errors || []

test('the four shipped kits load, with docs and examples', () => {
  const { skills, invalid } = loadSkills(undefined, { library })
  assert.deepEqual(invalid, [])
  assert.deepEqual([...skills.keys()].sort(), ['hand-drawn', 'risograph', 'shader-flow', 'watercolour'])
  assert.equal(skills.get('shader-flow').kind, 'glsl')
  for (const id of ['risograph', 'watercolour', 'hand-drawn']) assert.equal(skills.get(id).kind, 'canvas')
  for (const skill of skills.values()) {
    assert.ok(skill.doc.length > 200, `${skill.id} SKILL.md has guidance`)
    assert.ok(skill.code.length > 100, `${skill.id} has an example`)
    assert.ok(skill.params.length >= 3, `${skill.id} has params`)
    assert.ok(skill.checklist.length >= 3, `${skill.id} has a review checklist`)
  }
})

test('the review checklist is the bullet list under "## Checklist" in SKILL.md, empty without one', (t) => {
  const md = '# Demo\n\nHow it works.\n\n## Checklist\n\n- First thing\n* Second thing\n  continued\n\n## Tips\n\n- Not a check'
  const { skills } = write(t, { demo: { json: validJson(), md }, plain: { json: validJson({ id: 'plain' }) } })
  assert.deepEqual(skills.get('demo').checklist, ['First thing', 'Second thing continued'])
  assert.deepEqual(skills.get('plain').checklist, [])
})

test('a checklist with too many or too long items is a skill error', (t) => {
  const many = `# Demo\n\n## Checklist\n\n${Array.from({ length: 13 }, (_, i) => `- Item ${i}`).join('\n')}\n`
  const long = `# Demo\n\n## Checklist\n\n- ${'x'.repeat(201)}\n`
  const result = write(t, { many: { json: validJson({ id: 'many' }), md: many }, long: { json: validJson({ id: 'long' }), md: long } })
  assert.match(errorsOf(result, 'many').join(' '), /at most 12/)
  assert.match(errorsOf(result, 'long').join(' '), /200 characters/)
})

test('a valid skill loads with its doc, example code and normalised params', (t) => {
  const { skills, invalid } = write(t, { demo: { json: validJson() } })
  assert.deepEqual(invalid, [])
  const skill = skills.get('demo')
  assert.equal(skill.doc, '# Demo\n\nHow it works.')
  assert.match(skill.code, /function render/)
  assert.deepEqual(skill.params[0], { name: 'speed', type: 'float', min: 0, max: 2, default: 1, role: 'speed', label: 'speed', step: null })
})

test('missing files and broken JSON are listed, not thrown', (t) => {
  const result = write(t, {
    nojson: { json: undefined },
    broken: { json: '{ not json' },
    nodoc: { json: validJson({ id: 'nodoc' }), md: null },
    noexample: { json: validJson({ id: 'noexample' }), files: {} }
  })
  assert.equal(result.skills.size, 0)
  assert.match(errorsOf(result, 'nojson')[0], /skill.json is missing/)
  assert.match(errorsOf(result, 'broken')[0], /not valid JSON/)
  assert.match(errorsOf(result, 'nodoc')[0], /SKILL.md/)
  assert.match(errorsOf(result, 'noexample').join(' '), /example\.js/)
})

test('every schema problem is reported at once', (t) => {
  const result = write(t, {
    bad: {
      json: {
        id: 'Other',
        name: '',
        kind: 'svg',
        version: 'one',
        description: 7,
        tags: ['Fine Tag'],
        params: [
          { name: 'x', type: 'float', min: 2, max: 1, default: 1 },
          { name: 'x', type: 'int', min: 0, max: 5, default: 1.5 },
          { name: 'PARAMS', type: 'float', min: 0, max: 1, default: 0 },
          { name: 'y', type: 'colour', min: 0, max: 1, default: 0 },
          { name: 'z', type: 'float', min: 0, max: 1, default: 3, role: 'mood' }
        ],
        assets: ['noise'],
        example: '../outside.js',
        extra: true
      }
    }
  })
  const errors = errorsOf(result, 'bad').join('\n')
  for (const pattern of [/id must/, /folder name/, /name must/, /kind must/, /version must/, /description must/, /tags/, /min must be below max/,
    /duplicate param x/, /must be integers/, /reserved/, /type must be/, /default must be within/, /role must/, /assets/, /example must/, /Unknown field\(s\): extra/]) {
    assert.match(errors, pattern)
  }
})

test('assets must exist, match the language and cover the example uses', (t) => {
  const result = write(t, {
    unknown: { json: validJson({ id: 'unknown', assets: ['prng@7'] }) },
    lang: { json: validJson({ id: 'lang', assets: ['noise@1'] }) },
    undeclared: { json: validJson({ id: 'undeclared', assets: [] }) }
  })
  assert.match(errorsOf(result, 'unknown').join(' '), /prng@7/)
  assert.match(errorsOf(result, 'lang').join(' '), /GLSL/)
  assert.match(errorsOf(result, 'undeclared').join(' '), /uses prng@1 without listing it/)
})

test('a missing skills directory is an empty registry', () => {
  const { skills, invalid } = loadSkills(path.join(os.tmpdir(), 'no-such-skills-dir-xyz'), { library })
  assert.equal(skills.size, 0)
  assert.deepEqual(invalid, [])
})
