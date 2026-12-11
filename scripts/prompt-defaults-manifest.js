#!/usr/bin/env node
/**
 * Regenerates data_template/prompts/defaults-manifest.json: the content hash of every shipped prompt
 * template and variable, plus the hashes of their earlier shipped versions. The server uses it to
 * upgrade stored copies of old defaults that were never customised (server/lib/prompt-defaults.js).
 *
 * Usage:
 *   node scripts/prompt-defaults-manifest.js             update the manifest after editing data_template/prompts/
 *   node scripts/prompt-defaults-manifest.js --check     exit 1 when the manifest is stale (the unit tests run this)
 *   node scripts/prompt-defaults-manifest.js --from-git  also add every version found in the git history of the
 *                                                        shipped prompt files (data_template/prompts/ and the
 *                                                        pre-v0.8 config/prompts/)
 *
 * Run it whenever data_template/prompts/ changes, and commit the result with the change: the hash
 * the manifest held until then becomes a "previous" hash, which is what lets installs upgrade.
 */
const fs = require('fs')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')
const { writeJsonAtomicSync } = require('../server/lib/atomic-json')
const { KINDS, MANIFEST_PATH, hashItem, loadShippedDefaults, loadManifest, buildManifest } = require('../server/lib/prompt-defaults')

const ROOT = path.join(__dirname, '..')
const HISTORY_FILES = {
  templates: ['data_template/prompts/templates.json', 'config/prompts/templates.json'],
  variables: ['data_template/prompts/variables.json', 'config/prompts/variables.json']
}

const git = (args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

// { kind: { id: [hash, ...] } } for every version of the shipped files in git history.
const hashesFromGit = () => {
  const found = Object.fromEntries(KINDS.map(kind => [kind, {}]))
  for (const kind of KINDS) {
    const files = HISTORY_FILES[kind]
    const commits = execFileSync('git', ['log', '--format=%H', '--', ...files], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
    for (const commit of commits) {
      for (const file of files) {
        const shown = git(['show', `${commit}:${file}`])
        if (shown.status !== 0) continue // not present in this commit
        const items = JSON.parse(shown.stdout)[kind] || {}
        for (const [id, item] of Object.entries(items)) {
          found[kind][id] = [...new Set([...(found[kind][id] || []), hashItem(item)])]
        }
      }
    }
  }
  return found
}

const serialize = (data) => `${JSON.stringify(data, null, 2)}\n`

const main = (args) => {
  const check = args.includes('--check')
  const fromGit = args.includes('--from-git')
  const existing = loadManifest()
  const next = buildManifest(loadShippedDefaults(), existing, fromGit ? hashesFromGit() : {})

  if (check) {
    const current = fs.existsSync(MANIFEST_PATH) ? fs.readFileSync(MANIFEST_PATH, 'utf8') : ''
    if (current !== serialize(next)) {
      console.error(`❌ ${path.relative(ROOT, MANIFEST_PATH)} is stale: run node scripts/prompt-defaults-manifest.js and commit the result`)
      return 1
    }
    console.log('✅ Prompt defaults manifest is current')
    return 0
  }

  writeJsonAtomicSync(MANIFEST_PATH, next)
  console.log(`✅ Wrote ${path.relative(ROOT, MANIFEST_PATH)}`)
  return 0
}

process.exit(main(process.argv.slice(2)))
