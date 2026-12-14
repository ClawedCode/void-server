// The npm workspace packages in packages/ (see package.json "workspaces" and docs/decisions/0024):
// the server depends on each at exactly its own version, so npm links the copy in this repository
// instead of fetching one from the registry; the lockfile records the link; the Docker image copies
// the packages before both of its `npm ci` runs; and what a package publishes holds its code.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '../../..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const rootPackage = JSON.parse(read('package.json'))
const lock = JSON.parse(read('package-lock.json'))

const packages = fs.readdirSync(path.join(root, 'packages'), { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => ({ dir: `packages/${entry.name}`, manifest: JSON.parse(read(`packages/${entry.name}/package.json`)) }))

test('the root package.json declares the workspaces', () => {
  assert.deepEqual(rootPackage.workspaces, ['packages/*'])
  assert.ok(packages.length > 0)
})

for (const { dir, manifest } of packages) {
  test(`${manifest.name}: the server depends on exactly the version in ${dir}, linked in the lockfile`, () => {
    assert.equal(rootPackage.dependencies[manifest.name], manifest.version,
      `bump "${manifest.name}" in the root package.json to ${manifest.version} with the package, then npm install`)
    assert.deepEqual(lock.packages[`node_modules/${manifest.name}`], { resolved: dir, link: true })
    assert.equal(lock.packages[dir]?.version, manifest.version, 'run npm install to update package-lock.json')
    assert.equal(require.resolve(manifest.name), path.join(root, dir, manifest.main))
  })

  test(`${manifest.name}: publishes its code, README and LICENSE and declares a license`, () => {
    assert.equal(manifest.license, 'MIT')
    assert.ok(fs.existsSync(path.join(root, dir, 'LICENSE')))
    assert.ok(fs.existsSync(path.join(root, dir, 'README.md')))
    assert.ok(manifest.files.includes('src/'))
    assert.ok(manifest.main.startsWith('src/'), 'main is inside a published directory')
    assert.equal(manifest.exports['.'], `./${manifest.main}`)
    assert.ok(!manifest.files.some(entry => entry.startsWith('tests')), 'tests are not published')
  })
}

test('the Docker image copies packages/ before each npm ci', () => {
  const lines = read('Dockerfile').split('\n')
  const installs = lines.map((line, i) => (/^RUN npm ci\b/.test(line) ? i : -1)).filter(i => i >= 0)
  assert.equal(installs.length, 2)
  for (const install of installs) {
    const stageStart = lines.slice(0, install).map((line, i) => (/^FROM /.test(line) ? i : -1)).filter(i => i >= 0).pop()
    const copied = lines.slice(stageStart, install).some(line => /^COPY packages\/ \.\/packages\/$/.test(line))
    assert.ok(copied, `"COPY packages/ ./packages/" before line ${install + 1}`)
  }
  assert.ok(!/^packages\/?$/m.test(read('.dockerignore')), '.dockerignore must not leave packages/ out of the build context')
})
