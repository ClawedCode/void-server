// Pure helpers of the Devtools page: git state labels, the process filter and the paths the bulk actions send.
const test = require('node:test')
const assert = require('node:assert/strict')
const { parsePorcelainV2 } = require('../server/git')

const load = () => import('../client/lib/devtools.js')

test('git state labels follow the index and worktree codes', async () => {
  const { fileState } = await load()
  const { files } = parsePorcelainV2([
    '1 .M N... 100644 100644 100644 a a m.js',
    '1 A. N... 000000 100644 100644 0 b added.js',
    '1 .D N... 100644 100644 000000 a a gone.js',
    '2 R. N... 100644 100644 100644 c c R100 new.js', 'old.js',
    'u UU N... 100644 100644 100644 100644 d e f both.js',
    '? fresh.txt', ''
  ].join('\0'))
  assert.deepEqual(files.map(fileState), ['modified', 'added', 'deleted', 'renamed', 'conflicted', 'untracked'])
})

test('bulk actions send only the paths they apply to', async () => {
  const { stageablePaths, unstageablePaths } = await load()
  const files = [
    { path: 'a', staged: true, unstaged: true },
    { path: 'b', staged: true, unstaged: false },
    { path: 'c', staged: false, unstaged: true }
  ]
  assert.deepEqual(stageablePaths(files), ['a', 'c'])
  assert.deepEqual(unstageablePaths(files), ['a', 'b'])
})

test('the process filter matches name, pid and command, case-insensitively, and sorts', async () => {
  const { filterProcesses } = await load()
  const list = [
    { pid: 10, name: 'node', command: 'node server/index.js', role: 'server', cpu: 1 },
    { pid: 22, name: 'ffmpeg', command: 'ffmpeg -i IN.mp4', role: null, cpu: 90 },
    { pid: 30, name: 'idle', command: 'idle', role: null, cpu: 0 }
  ]
  assert.deepEqual(filterProcesses(list, '').map(p => p.pid), [10, 22, 30], 'server relatives first, then by cpu')
  assert.deepEqual(filterProcesses(list, 'FFM').map(p => p.pid), [22])
  assert.deepEqual(filterProcesses(list, 'in.mp4').map(p => p.pid), [22])
  assert.deepEqual(filterProcesses(list, '10').map(p => p.pid), [10])
})
