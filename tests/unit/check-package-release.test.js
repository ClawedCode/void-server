// scripts/check-package-release.js and the workflow that publishes @clawedcode/federation-bootstrap (#359)
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { releaseTag, packProblems } = require('../../scripts/check-package-release')

const root = path.join(__dirname, '../..')
const manifest = { name: '@clawedcode/federation-bootstrap', version: '0.1.0', main: 'src/index.js' }
const workflow = fs.readFileSync(path.join(root, '.github/workflows/publish-federation-bootstrap.yml'), 'utf8')
const PACKAGE = 'packages/federation-bootstrap'

test('releaseTag is the unscoped name, -v and the version', () => {
  assert.equal(releaseTag(manifest), 'federation-bootstrap-v0.1.0')
  assert.equal(releaseTag({ name: 'plain', version: '2.0.0-rc.1' }), 'plain-v2.0.0-rc.1')
})

test('packProblems accepts only src/, README.md, LICENSE and package.json, all present', () => {
  const good = ['LICENSE', 'README.md', 'package.json', 'src/index.js', 'src/dht/dht.js']
  assert.deepEqual(packProblems(good, manifest), [])
  assert.deepEqual(packProblems([...good, 'tests/network.test.js', '.env'], manifest),
    ['unexpected file in the tarball: tests/network.test.js', 'unexpected file in the tarball: .env'])
  assert.deepEqual(packProblems(['package.json', 'src/other.js'], manifest), [
    'missing from the tarball: README.md',
    'missing from the tarball: LICENSE',
    'missing from the tarball: src/index.js (main)'
  ])
  assert.ok(packProblems([...good, 'srcx/evil.js'], manifest).length === 1, 'a sibling of src/ is not inside it')
})

test('the publish workflow publishes only on a federation-bootstrap-v* tag push, with provenance', () => {
  assert.match(workflow, /^on:\n {2}push:\n {4}tags:\n {6}- 'federation-bootstrap-v\*'\n {2}workflow_dispatch:\n/m)
  assert.match(workflow, /PUBLISH: \$\{\{ github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/federation-bootstrap-v'\) \}\}/)
  const publishSteps = workflow.split(/\n(?= {6}- )/).filter(step => /npm publish/.test(step))
  assert.equal(publishSteps.length, 1)
  assert.match(publishSteps[0], /if: env\.PUBLISH == 'true'/)
  assert.match(publishSteps[0], /npm publish --provenance --access public/)
  assert.match(publishSteps[0], /NODE_AUTH_TOKEN: \$\{\{ secrets\.NPM_TOKEN \}\}/)
  assert.match(workflow, /id-token: write/)
  assert.match(workflow, /node-version-file: '\.nvmrc'/)
})

test('the publish workflow fails clearly without NPM_TOKEN, and tests and checks before publishing', () => {
  assert.match(workflow, /if \[ -z "\$NPM_TOKEN" \]; then\n\s+echo "::error::The NPM_TOKEN repository secret is not set/)
  const order = ['Check the npm token', 'npm test --workspace', 'workspace-packages.test.js', 'check-package-release.js', 'git merge-base --is-ancestor', 'npm publish']
    .map(marker => workflow.indexOf(marker))
  assert.ok(order.every(i => i >= 0), 'every step is present')
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'steps run in this order')
  assert.match(workflow, new RegExp(`PACKAGE_DIR: ${PACKAGE}\\n`))
  assert.ok(fs.existsSync(path.join(root, PACKAGE, 'package.json')))
})

test('the publish workflow refuses a tagged commit that is not on main, and restores no npm cache', () => {
  const mainCheck = workflow.split(/\n(?= {6}- )/).find(step => step.includes('git merge-base --is-ancestor'))
  assert.ok(mainCheck, 'a step checks the tagged commit is on main')
  assert.match(mainCheck, /if: startsWith\(github\.ref, 'refs\/tags\/federation-bootstrap-v'\)/)
  assert.match(mainCheck, /git merge-base --is-ancestor "\$GITHUB_SHA" origin\/main/)
  assert.match(mainCheck, /::error::The tagged commit \$GITHUB_SHA is not on main/)
  assert.match(workflow, /fetch-depth: 0/, 'the checkout has origin/main history')
  assert.ok(!/^\s+cache:/m.test(workflow), 'no setup-node cache in the job that holds the publish token')
})

test('the workflow interpolates no expressions into a run script (values reach scripts through env)', () => {
  const scripts = workflow.split(/\n(?= {6}- )/).map(step => step.split(/\n\s+run: /)[1]).filter(Boolean)
  assert.ok(scripts.length >= 5)
  for (const script of scripts) assert.ok(!script.includes('${{'), script)
})
