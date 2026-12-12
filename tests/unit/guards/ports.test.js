// Guard: the server's two ports stay in step across the files that name them. 4420 is the PM2 port
// (ecosystem.config.js env, the doctor's default, .env.example); 4401 is the Docker image's port
// (env_production, EXPOSE, HEALTHCHECK) and the server's own fallback when PORT is unset without PM2.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '../../..')
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')
const portIn = (file, pattern) => {
  const match = pattern.exec(read(file))
  assert.ok(match, `${file}: no match for ${pattern}`)
  return Number(match[1])
}

test('the PM2 port and the Docker/fallback port are the same everywhere they are named', () => {
  const ecosystem = read('ecosystem.config.js')
  const [pm2, production] = [...ecosystem.matchAll(/PORT: process\.env\.PORT \|\| (\d+)/g)].map(m => Number(m[1]))
  assert.equal(pm2, 4420)
  assert.equal(portIn('scripts/doctor.js', /const DEFAULT_PORT = (\d+)/), pm2)
  assert.equal(portIn('.env.example', /^# PORT=(\d+)/m), pm2)

  assert.equal(production, 4401)
  assert.equal(portIn('server/index.js', /const PORT = process\.env\.PORT \|\| (\d+);/), production)
  assert.equal(portIn('Dockerfile', /^EXPOSE (\d+)/m), production)
  assert.equal(portIn('Dockerfile', /process\.env\.PORT \|\| (\d+)/), production)
})
