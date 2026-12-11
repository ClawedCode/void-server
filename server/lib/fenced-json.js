// Parsing JSON out of a model's reply. Models often wrap JSON in a ``` fence or add a sentence
// before or after it, so parseJsonFromModel tries, in order: the whole reply (one surrounding fence
// removed), the first fenced block anywhere in it, then the first balanced {...} or [...] in it.
const FENCED = /^```[A-Za-z]*\s*([\s\S]*?)\s*```$/
const FIRST_BLOCK = /```[A-Za-z]*\s*([\s\S]*?)\s*```/
const CLOSERS = { '{': '}', '[': ']' }

const stripCodeFence = (text) => {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  return trimmed.match(FENCED)?.[1] ?? trimmed
}

// The balanced {...} or [...] starting at `start`, skipping brackets inside JSON strings.
const balancedFrom = (text, start) => {
  const stack = []
  let inString = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === '\\') i++
      else if (ch === '"') inString = false
    } else if (ch === '"') {
      inString = true
    } else if (CLOSERS[ch]) {
      stack.push(CLOSERS[ch])
    } else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return null
      if (!stack.length) return text.slice(start, i + 1)
    }
  }
  return null
}

const tryParse = (body) => {
  if (typeof body !== 'string' || !body) return null
  try {
    return { ok: true, value: JSON.parse(body) }
  } catch {
    return null
  }
}

const parseJsonFromModel = (text) => {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  const starts = ['{', '['].map(open => trimmed.indexOf(open)).filter(i => i >= 0).sort((a, b) => a - b)
  return tryParse(stripCodeFence(trimmed)) ||
    tryParse(trimmed.match(FIRST_BLOCK)?.[1]) ||
    starts.map(start => tryParse(balancedFrom(trimmed, start))).find(Boolean) ||
    { ok: false }
}

module.exports = { parseJsonFromModel }
