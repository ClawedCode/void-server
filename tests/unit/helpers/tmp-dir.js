// Temp directories that are always removed. tmpDir(prefix, t) removes the directory when the test `t`
// finishes (pass or fail); without `t` (module-level setup, helpers shared by many tests) it is removed
// when the test file's process exits, which also covers a failing test.
const fs = require('fs')
const os = require('os')
const path = require('path')

const pending = new Set()
const removeAll = () => {
  for (const dir of pending) fs.rmSync(dir, { recursive: true, force: true })
  pending.clear()
}
process.on('exit', removeAll)

const tmpDir = (prefix, t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  if (t) t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  else pending.add(dir)
  return dir
}

module.exports = { tmpDir }
