// Line diff for the record history: [{ type: 'same' | 'del' | 'add', text }] in the shape DiffViewer renders.
// Same algorithm and output as server/lib/line-diff.js (tests/unit/client-line-diff.test.js pins the two together).
// The cap is lower than the server's to spare the browser: past it the changed lines are a whole replacement.
export const MAX_CELLS = 1_000_000;

export const lineDiff = (before, after) => {
  const left = String(before ?? '').split('\n');
  const right = String(after ?? '').split('\n');
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start++;
  let endL = left.length;
  let endR = right.length;
  while (endL > start && endR > start && left[endL - 1] === right[endR - 1]) {
    endL--;
    endR--;
  }
  const head = left.slice(0, start).map(text => ({ type: 'same', text }));
  const tail = left.slice(endL).map(text => ({ type: 'same', text }));
  const a = left.slice(start, endL);
  const b = right.slice(start, endR);
  if (a.length * b.length > MAX_CELLS) {
    return [
      ...head,
      ...a.map(text => ({ type: 'del', text })),
      ...b.map(text => ({ type: 'add', text })),
      ...tail,
    ];
  }
  // table[i][j]: length of the longest common subsequence of a[i..] and b[j..]
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] =
        a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const middle = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      middle.push({ type: 'same', text: a[i++] });
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      middle.push({ type: 'del', text: a[i++] });
    } else {
      middle.push({ type: 'add', text: b[j++] });
    }
  }
  while (i < a.length) middle.push({ type: 'del', text: a[i++] });
  while (j < b.length) middle.push({ type: 'add', text: b[j++] });
  return [...head, ...middle, ...tail];
};
