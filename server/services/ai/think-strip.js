// Removes reasoning blocks (<think>…</think>, <thinking>…</thinking>) from model output before callers see it.
// Only whole blocks are removed. An opening tag that never closes counts as reasoning only when it starts the
// output (the model ran out of tokens while thinking); anywhere else it is ordinary text and stays.
//
// splitThinking also returns what was removed, so a caller that shows reasoning (chat keeps it on the reply,
// apart from the answer) can keep it; everyone else only ever sees the answer.
const BLOCK = /<(think|thinking)>([\s\S]*?)<\/\1>/gi;
const OPEN_AT_START = /^\s*<(think|thinking)>/i;

// -> { content, reasoning }: the answer without reasoning blocks, and the blocks' text joined by blank lines ('' when none)
const splitThinking = (text) => {
  if (typeof text !== 'string') return { content: text, reasoning: '' };
  const parts = [];
  const leading = OPEN_AT_START.test(text);
  let out = text.replace(BLOCK, (_, _tag, inner) => {
    parts.push(inner.trim());
    return '';
  });
  if (leading) {
    if (OPEN_AT_START.test(out)) {
      parts.push(out.replace(OPEN_AT_START, '').trim());
      out = '';
    } else {
      out = out.trimStart();
    }
  }
  return { content: out, reasoning: parts.filter(Boolean).join('\n\n') };
};

const stripThinking = (text) => splitThinking(text).content;

module.exports = { stripThinking, splitThinking };
