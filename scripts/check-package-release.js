#!/usr/bin/env node
// Release check for a workspace package before it is published to npm (.github/workflows/publish-federation-bootstrap.yml):
// the tag names the package's version, and the tarball holds only src/, README.md, LICENSE and package.json.
// Usage: node scripts/check-package-release.js <package dir> [tag]. Without a tag only the tarball is checked.
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const REQUIRED_FILES = ['package.json', 'README.md', 'LICENSE']

// The tag for a release of @scope/name at 1.2.3 is name-v1.2.3
const releaseTag = (manifest) => `${manifest.name.split('/').pop()}-v${manifest.version}`

// Problems with the tarball's file list (paths relative to the package): only src/ and the required files, all present
const packProblems = (paths, manifest) => [
  ...paths.filter(p => !p.startsWith('src/') && !REQUIRED_FILES.includes(p)).map(p => `unexpected file in the tarball: ${p}`),
  ...REQUIRED_FILES.filter(f => !paths.includes(f)).map(f => `missing from the tarball: ${f}`),
  ...(paths.includes(manifest.main) ? [] : [`missing from the tarball: ${manifest.main} (main)`])
]

const packedPaths = (dir) => {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: dir, encoding: 'utf8', timeout: 60_000 })
  return JSON.parse(out)[0].files.map(f => f.path)
}

const main = () => {
  const [dir, tag] = process.argv.slice(2)
  if (!dir) {
    console.error('usage: node scripts/check-package-release.js <package dir> [tag]')
    process.exit(2)
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const expectedTag = releaseTag(manifest)
  const problems = [
    ...(tag && tag !== expectedTag ? [`tag ${tag} does not match ${manifest.name}@${manifest.version} (expected ${expectedTag})`] : []),
    ...packProblems(packedPaths(dir), manifest)
  ]
  for (const problem of problems) console.error(`::error::${problem}`)
  if (problems.length) process.exit(1)
  console.log(`check-package-release: ${manifest.name}@${manifest.version}: ${tag ? `tag ${tag} matches, ` : ''}tarball holds only src/, ${REQUIRED_FILES.join(', ')}`)
}

if (require.main === module) main()

module.exports = { releaseTag, packProblems }
