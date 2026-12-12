#!/usr/bin/env node
// Changelog fragments: each change adds a small file to .changelog/ instead of editing CHANGELOG.md,
// so parallel branches don't conflict. A fragment is front matter naming the section, then bullets:
//
//   ---
//   section: Fixes
//   ---
//   - **Short title** - What changed and why
//
// Usage:
//   node scripts/changelog.js            preview: print the Unreleased section with fragments folded in
//   node scripts/changelog.js --check    validate fragments (CI runs this through the unit tests)
//   node scripts/changelog.js --write    fold fragments into CHANGELOG.md's Unreleased section, delete them
//   node scripts/changelog.js --release 0.19.0
//                                        --write, then rename Unreleased to that version with today's date
//   node scripts/changelog.js --notes 0.19.0 [changelog url]
//                                        print that version's section for the GitHub release, shortened to fit
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const FRAGMENT_DIR = path.join(ROOT, '.changelog')
const CHANGELOG_PATH = path.join(ROOT, 'CHANGELOG.md')

// Sections a fragment may use, in the order new sections are placed.
const SECTIONS = ['Breaking Changes', 'Added', 'Changed', 'Security', 'Fixes', 'Removed', 'Documentation', 'CI and tooling']
const UNRELEASED = '## [Unreleased]'

const parseFragment = (text, name) => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text)
  if (!match) throw new Error(`${name}: missing front matter (---\\nsection: <name>\\n---)`)
  const section = /^section:\s*(.+?)\s*$/m.exec(match[1])?.[1]
  if (!SECTIONS.includes(section)) throw new Error(`${name}: section must be one of ${SECTIONS.join(', ')} (got ${section ?? 'none'})`)
  const body = match[2].trim()
  if (!body) throw new Error(`${name}: empty fragment`)
  if (!body.startsWith('- ')) throw new Error(`${name}: body must be markdown bullet lines starting with "- "`)
  return { section, body }
}

const fragmentFiles = (dir) => fs.existsSync(dir)
  ? fs.readdirSync(dir).filter(f => f.endsWith('.md') && f !== 'README.md').sort()
  : []

const checkDir = (dir) => fragmentFiles(dir).map(f => ({ file: f, ...parseFragment(fs.readFileSync(path.join(dir, f), 'utf8'), f) }))

// Splits the Unreleased block into its preamble and { heading: lines } sections.
const splitUnreleased = (changelog) => {
  const start = changelog.indexOf(UNRELEASED)
  if (start === -1) throw new Error(`CHANGELOG.md has no "${UNRELEASED}" heading`)
  const bodyStart = start + UNRELEASED.length
  const nextRelease = changelog.indexOf('\n## [', bodyStart)
  const end = nextRelease === -1 ? changelog.length : nextRelease + 1
  return { before: changelog.slice(0, start), body: changelog.slice(bodyStart, end), after: changelog.slice(end) }
}

const parseSections = (body) => {
  const sections = new Map()
  let current = null
  const preamble = []
  for (const line of body.split('\n')) {
    const heading = /^### (.+?)\s*$/.exec(line)
    if (heading) {
      current = heading[1]
      if (!sections.has(current)) sections.set(current, [])
    } else if (current) sections.get(current).push(line)
    else preamble.push(line)
  }
  return { preamble: preamble.join('\n').trim(), sections }
}

const trimBlank = (lines) => {
  const out = [...lines]
  while (out.length && !out[0].trim()) out.shift()
  while (out.length && !out[out.length - 1].trim()) out.pop()
  return out
}

const foldFragments = (changelog, fragments) => {
  const { before, body, after } = splitUnreleased(changelog)
  const { preamble, sections } = parseSections(body)
  // Existing sections keep their order; a new one goes before the first later section in SECTIONS order.
  const rank = (s) => (SECTIONS.includes(s) ? SECTIONS.indexOf(s) : Infinity)
  const order = [...sections.keys()]
  for (const { section, body: lines } of fragments) {
    if (!sections.has(section)) {
      const at = order.findIndex(s => rank(s) > rank(section))
      order.splice(at === -1 ? order.length : at, 0, section)
    }
    sections.set(section, [...trimBlank(sections.get(section) ?? []), ...lines.split('\n')])
  }
  const blocks = order.map(s => `### ${s}\n\n${trimBlank(sections.get(s)).join('\n')}\n`)
  const parts = [preamble, ...blocks].filter(Boolean)
  return `${before}${UNRELEASED}\n\n${parts.join('\n')}\n${after}`
}

const release = (changelog, version, date) => {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`invalid version "${version}" (expected e.g. 0.19.0)`)
  if (changelog.includes(`## [${version}]`)) throw new Error(`CHANGELOG.md already has a ${version} section`)
  return changelog.replace(UNRELEASED, `${UNRELEASED}\n\n## [${version}] - ${date}`)
}

// GitHub refuses a release body over 125000 characters; stay under it with room for the closing line.
const NOTES_LIMIT = 120000

// The body of a version's section (text between its heading and the next release heading), for a GitHub
// release. A section too long for a release body keeps its first whole lines and ends with where the rest is.
const releaseNotes = (changelog, version, { limit = NOTES_LIMIT, url = 'CHANGELOG.md' } = {}) => {
  const lines = changelog.split('\n')
  const start = lines.findIndex(line => line.startsWith(`## [${version}]`))
  if (start === -1) return `See ${url} for details.`
  const rest = lines.slice(start + 1)
  const next = rest.findIndex(line => line.startsWith('## ['))
  const notes = trimBlank(next === -1 ? rest : rest.slice(0, next))
  if (!notes.length) return `See ${url} for details.`
  const kept = []
  let length = 0
  for (const line of notes) {
    if (length + line.length + 1 > limit) break
    kept.push(line)
    length += line.length + 1
  }
  if (kept.length === notes.length) return notes.join('\n')
  return `${trimBlank(kept).join('\n')}\n\n_These notes are shortened to fit a GitHub release. The full list is in ${url}._`
}

const main = (args) => {
  if (args[0] === '--notes') {
    if (!args[1]) throw new Error('usage: changelog.js --notes <version> [changelog url]')
    console.log(releaseNotes(fs.readFileSync(CHANGELOG_PATH, 'utf8'), args[1], args[2] ? { url: args[2] } : {}))
    return
  }
  const fragments = checkDir(FRAGMENT_DIR)
  if (args[0] === '--check') {
    console.log(`changelog: ${fragments.length} fragment(s) valid`)
    return
  }
  const folded = foldFragments(fs.readFileSync(CHANGELOG_PATH, 'utf8'), fragments)
  if (!args.length) {
    const { body } = splitUnreleased(folded)
    process.stdout.write(`${UNRELEASED}${body}`)
    return
  }
  const releaseVersion = args[0] === '--release' ? args[1] : null
  if (args[0] !== '--write' && !releaseVersion) throw new Error('usage: changelog.js [--check | --write | --release <version> | --notes <version> [url]]')
  const today = new Date().toISOString().slice(0, 10)
  fs.writeFileSync(CHANGELOG_PATH, releaseVersion ? release(folded, releaseVersion, today) : folded)
  for (const { file } of fragments) fs.rmSync(path.join(FRAGMENT_DIR, file))
  console.log(`changelog: folded ${fragments.length} fragment(s)${releaseVersion ? ` into ${releaseVersion}` : ''}`)
}

if (require.main === module) {
  // A thrown Error prints its message and exits 1.
  process.on('uncaughtException', (err) => { console.error(`changelog: ${err.message}`); process.exit(1) })
  main(process.argv.slice(2))
}

module.exports = { parseFragment, foldFragments, release, releaseNotes, checkDir, SECTIONS }
