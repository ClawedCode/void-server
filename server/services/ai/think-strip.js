// Removes reasoning blocks (<think>…</think>, <thinking>…</thinking>) from model output before callers see it.
// Only whole blocks are removed. An opening tag that never closes counts as reasoning only when it starts the
// output (the model ran out of tokens while thinking); anywhere else it is ordinary text and stays.
const BLOCK = /<(think|thinking)>[\s\S]*?<\/\1>/gi;
const OPEN_AT_START = /^\s*<(think|thinking)>/i;

const stripThinking = (text) => {
  if (typeof text !== 'string') return text;
  const leading = OPEN_AT_START.test(text);
  const out = text.replace(BLOCK, '');
  if (!leading) return out;
  if (OPEN_AT_START.test(out)) return '';
  return out.trimStart();
};

module.exports = { stripThinking };
