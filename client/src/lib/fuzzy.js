// Command palette matching. fuzzyScore ranks how well a query matches one text: an exact match, then
// a prefix, then a match at a word start, then anywhere, then the query's letters in order (more for
// letters at word starts or next to each other). null means no match. searchEntries ranks palette
// entries over their label, keywords (aliases) and parent label; every word of the query must match.

const WORD_BREAK = /[\s\-_/.:›]/;
const isWordStart = (text, i) => i === 0 || WORD_BREAK.test(text[i - 1]);
const MAX_SCATTERED = 300;

export const fuzzyScore = (query, text) => {
  const q = String(query ?? '')
    .trim()
    .toLowerCase();
  if (!q) return 0;
  const t = String(text ?? '').toLowerCase();
  if (t === q) return 1000;
  if (t.startsWith(q)) return 900 - Math.min(t.length - q.length, 99);

  const first = t.indexOf(q);
  if (first >= 0) {
    for (let i = first; i >= 0; i = t.indexOf(q, i + 1)) {
      if (isWordStart(t, i)) return 700 - Math.min(i, 99);
    }
    return 500 - Math.min(first, 99);
  }

  // Letters in order, scattered: 8 for a letter right after the previous match, 6 at a word start, 1 elsewhere
  let points = 0;
  let from = 0;
  let previous = -2;
  for (const ch of q) {
    const i = t.indexOf(ch, from);
    if (i < 0) return null;
    points += i === previous + 1 ? 8 : isWordStart(t, i) ? 6 : 1;
    previous = i;
    from = i + 1;
  }
  return Math.max(1, Math.round((MAX_SCATTERED * points) / (8 * q.length)));
};

const LABEL_WEIGHT = 1;
const KEYWORD_WEIGHT = 0.7;
const PARENT_WEIGHT = 0.5;

const fieldsOf = entry => [
  [entry.label, LABEL_WEIGHT],
  ...(entry.keywords || []).map(k => [k, KEYWORD_WEIGHT]),
  ...(entry.parent ? [[entry.parent, PARENT_WEIGHT]] : []),
];

// Best weighted score of one query word over an entry's fields, or null.
const wordScore = (word, fields) =>
  fields.reduce((best, [text, weight]) => {
    const score = fuzzyScore(word, text);
    return score === null ? best : Math.max(best ?? 0, score * weight);
  }, null);

// Entries matching every word of the query, best first (ties by label). An empty query matches nothing.
export const searchEntries = (query, entries) => {
  const words = String(query ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return [];
  return entries
    .map(entry => {
      const fields = fieldsOf(entry);
      const scores = words.map(word => wordScore(word, fields));
      return scores.includes(null) ? null : { entry, score: scores.reduce((a, b) => a + b, 0) };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.entry.label.localeCompare(b.entry.label))
    .map(result => result.entry);
};
