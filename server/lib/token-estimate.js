// Rough token count shared by chat folding and memory context sizing: characters / 4, rounded up. Arrays are
// joined with newlines, the way prompt lines are joined. No tokenizer: the same estimate everywhere keeps the
// budgets comparable with each other, which matters more than matching any one model's count.

const CHARS_PER_TOKEN = 4

function estimateTokens(text) {
  const str = Array.isArray(text) ? text.join('\n') : String(text ?? '')
  return Math.ceil(str.length / CHARS_PER_TOKEN)
}

module.exports = { CHARS_PER_TOKEN, estimateTokens }
