const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { parseFragment, foldFragments, release, releaseNotes, checkDir, SECTIONS } = require('../../scripts/changelog')

const CHANGELOG = `# Changelog

## [Unreleased]

### Security

- existing security line

## [0.1.0] - 2026-01-01

### Fixes

- old fix
`

test('parseFragment reads the section and the bullet body', () => {
  assert.deepEqual(parseFragment('---\nsection: Fixes\n---\n- **A** - fixed a thing\n', 'a.md'),
    { section: 'Fixes', body: '- **A** - fixed a thing' })
})

test('parseFragment rejects unknown sections, empty bodies and non-bullets', () => {
  assert.throws(() => parseFragment('---\nsection: Stuff\n---\n- x\n', 'a.md'), /a\.md.*section/)
  assert.throws(() => parseFragment('---\nsection: Fixes\n---\n\n', 'a.md'), /a\.md.*empty/)
  assert.throws(() => parseFragment('no front matter\n', 'a.md'), /a\.md.*front matter/)
  assert.throws(() => parseFragment('---\nsection: Fixes\n---\nplain text\n', 'a.md'), /a\.md.*bullet/)
})

test('foldFragments adds lines under existing and new sections of Unreleased, in canonical order', () => {
  const out = foldFragments(CHANGELOG, [
    { section: 'Fixes', body: '- new fix' },
    { section: 'Security', body: '- new security line' },
    { section: 'Added', body: '- new feature' }
  ])
  const unreleased = out.slice(out.indexOf('## [Unreleased]'), out.indexOf('## [0.1.0]'))
  assert.equal(unreleased, `## [Unreleased]

### Added

- new feature

### Security

- existing security line
- new security line

### Fixes

- new fix

`)
  assert.ok(out.endsWith('### Fixes\n\n- old fix\n'), 'released sections untouched')
  assert.ok(SECTIONS.indexOf('Added') < SECTIONS.indexOf('Security'))
})

test('release renames Unreleased to the version and opens a fresh Unreleased', () => {
  const out = release(CHANGELOG, '0.2.0', '2026-12-10')
  assert.match(out, /## \[Unreleased\]\n\n## \[0\.2\.0\] - 2026-12-10\n\n### Security\n\n- existing security line/)
  assert.throws(() => release(CHANGELOG, '0.1.0', '2026-12-10'), /already/)
  assert.throws(() => release(CHANGELOG, 'v1', '2026-12-10'), /version/)
})

test('checkDir validates every fragment and ignores the README', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changelog-'))
  fs.writeFileSync(path.join(dir, 'README.md'), '# how to\n')
  fs.writeFileSync(path.join(dir, 'ok.md'), '---\nsection: Fixes\n---\n- ok\n')
  assert.equal(checkDir(dir).length, 1)
  fs.writeFileSync(path.join(dir, 'bad.md'), '---\nsection: Nope\n---\n- x\n')
  assert.throws(() => checkDir(dir), /bad\.md/)
})

test('the fragments in this repo are valid', () => {
  checkDir(path.join(__dirname, '../../.changelog'))
})

test('releaseNotes prints one version\'s section, or points at the changelog when there is none', () => {
  const released = release(CHANGELOG, '0.2.0', '2026-02-03')
  assert.equal(releaseNotes(released, '0.2.0'), '### Security\n\n- existing security line')
  assert.equal(releaseNotes(released, '0.1.0'), '### Fixes\n\n- old fix')
  assert.equal(releaseNotes(released, '9.9.9', { url: 'https://example.test/CHANGELOG.md' }), 'See https://example.test/CHANGELOG.md for details.')
  assert.equal(releaseNotes('# Changelog\n\n## [0.3.0] - 2026-03-01\n\n## [0.2.0]\n\n- x\n', '0.3.0'), 'See CHANGELOG.md for details.')
})

test('releaseNotes shortens a section that would not fit a GitHub release, on a line boundary', () => {
  const bullets = Array.from({ length: 50 }, (_, i) => `- change number ${i}`)
  const changelog = `# Changelog\n\n## [1.0.0] - 2026-04-01\n\n### Breaking Changes\n\n${bullets.join('\n')}\n\n## [0.9.0] - 2026-03-01\n\n- older\n`
  const notes = releaseNotes(changelog, '1.0.0', { limit: 200, url: 'https://example.test/CHANGELOG.md' })
  const lines = notes.split('\n')
  assert.equal(lines[0], '### Breaking Changes')
  assert.equal(lines.at(-1), '_These notes are shortened to fit a GitHub release. The full list is in https://example.test/CHANGELOG.md._')
  const kept = lines.slice(2, -2)
  assert.ok(kept.length > 0 && kept.length < bullets.length)
  assert.deepEqual(kept, bullets.slice(0, kept.length), 'whole lines, in order')
  assert.ok(lines.slice(0, -2).join('\n').length <= 200)
  assert.doesNotMatch(notes, /older/)
  assert.equal(releaseNotes(changelog, '1.0.0').split('\n').length, 52, 'under the limit: unchanged')
})

test('the notes of every released version in CHANGELOG.md fit a GitHub release body', () => {
  const changelog = fs.readFileSync(path.join(__dirname, '..', '..', 'CHANGELOG.md'), 'utf8')
  for (const [, version] of changelog.matchAll(/^## \[(\d[^\]]*)\]/gm)) {
    assert.ok(releaseNotes(changelog, version).length <= 125000, version)
  }
})
