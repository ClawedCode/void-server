// client/src/components/memories/lineDiff.js: the record history's line diff gives the same lines as the server's
// (server/lib/line-diff.js) for every input within the client's table cap, and a whole replacement past it.
const test = require('node:test')
const assert = require('node:assert/strict')
const { lineDiff: serverDiff } = require('../../server/lib/line-diff')

const load = () => import('../../client/src/components/memories/lineDiff.js')

const CASES = [
  ['', ''],
  ['', 'one'],
  ['one', ''],
  ['same', 'same'],
  ['a\nb\nc', 'a\nx\nc\nd'],
  ['1\n2\n3\n4\n5', '0\n1\n2\n4\n5\n6'],
  ['a\nb\na\nb', 'b\na\nb\na'],
  ['x\n\ny', 'x\ny\n'],
  ['trailing\n', 'trailing'],
  [null, 'text'],
  [undefined, undefined],
  ['line one\nline two', 'line one\nline 2\nline three']
]

test('the client diff matches the server diff on hand-picked inputs', async () => {
  const { lineDiff } = await load()
  for (const [before, after] of CASES) assert.deepEqual(lineDiff(before, after), serverDiff(before, after), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`)
})

test('the client diff matches the server diff on generated inputs', async () => {
  const { lineDiff } = await load()
  // A small deterministic generator (no Math.random), so a failure names an input that reproduces
  let seed = 42
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const text = () => Array.from({ length: Math.floor(next() * 12) }, () => 'abcde'[Math.floor(next() * 5)]).join('\n')
  for (let i = 0; i < 500; i++) {
    const before = text()
    const after = text()
    assert.deepEqual(lineDiff(before, after), serverDiff(before, after), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`)
  }
})

test('past the client cap the changed middle is a whole replacement, common head and tail kept', async () => {
  const { lineDiff, MAX_CELLS } = await load()
  const lines = Math.ceil(Math.sqrt(MAX_CELLS)) + 1
  const before = ['head', ...Array.from({ length: lines }, (_, i) => `a${i}`), 'tail'].join('\n')
  const after = ['head', ...Array.from({ length: lines }, (_, i) => `b${i}`), 'tail'].join('\n')
  const ops = lineDiff(before, after)
  assert.deepEqual(ops[0], { type: 'same', text: 'head' })
  assert.deepEqual(ops.at(-1), { type: 'same', text: 'tail' })
  assert.deepEqual(ops.slice(1, -1).map((op) => op.type), [...Array(lines).fill('del'), ...Array(lines).fill('add')])
})
