// Line diff for prompt history: the longest common subsequence of lines, reported as
// { type: 'same' | 'del' | 'add', text } in order. Deletions come before additions within a change.
// Inputs past MAX_CELLS (lines(a) * lines(b)) are reported as a whole replacement instead.
// The record history's client copy (client/src/components/memories/lineDiff.js) must give the same lines:
// tests/unit/client-line-diff.test.js compares the two.
const MAX_CELLS = 4_000_000

function lineDiff(a, b) {
  const left = String(a ?? '').split('\n')
  const right = String(b ?? '').split('\n')

  // Common head and tail lines never need the table.
  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) start++
  let endL = left.length
  let endR = right.length
  while (endL > start && endR > start && left[endL - 1] === right[endR - 1]) { endL--; endR-- }

  const head = left.slice(0, start).map(text => ({ type: 'same', text }))
  const tail = left.slice(endL).map(text => ({ type: 'same', text }))
  const midL = left.slice(start, endL)
  const midR = right.slice(start, endR)

  if (midL.length * midR.length > MAX_CELLS) {
    return [...head, ...midL.map(text => ({ type: 'del', text })), ...midR.map(text => ({ type: 'add', text })), ...tail]
  }

  // lcs[i][j]: length of the LCS of midL[i..] and midR[j..]
  const rows = midL.length
  const cols = midR.length
  const lcs = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1))
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      lcs[i][j] = midL[i] === midR[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }

  const middle = []
  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    if (midL[i] === midR[j]) {
      middle.push({ type: 'same', text: midL[i] })
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      middle.push({ type: 'del', text: midL[i++] })
    } else {
      middle.push({ type: 'add', text: midR[j++] })
    }
  }
  while (i < rows) middle.push({ type: 'del', text: midL[i++] })
  while (j < cols) middle.push({ type: 'add', text: midR[j++] })

  return [...head, ...middle, ...tail]
}

module.exports = { lineDiff }
