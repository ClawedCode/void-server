// Secret checks for dataset items. An item is dropped (never redacted and kept) when the core scrubber finds
// anything in it (ctx.lib.secretKinds: key shapes, JWTs, registered secret values, BIP39 mnemonics), or when
// one of the stricter dataset-only shapes below matches. These catch what log scrubbing deliberately leaves
// alone because it is too noisy for logs, but has no place in training data: long base58 strings (signing
// keys), JSON byte arrays (keypair files), 64-hex keys next to a key word, credential assignments, and
// mnemonics written as numbered or comma-separated lists.
const SHAPES = [
  ['base58-key', /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{64,}(?![1-9A-HJ-NP-Za-km-z])/],
  ['key-bytes', /\[\s*(?:\d{1,3}\s*,\s*){31,}\d{1,3}\s*\]/],
  ['hex-key', /\b(?:private|secret|seed|signing)\b[\w -]{0,20}?[:=]?\s*(?:0x)?[0-9a-fA-F]{64}\b/i],
  ['credential', /\b(?:password|passwd|passphrase|secret|api[_-]?key|access[_-]?token|private[_-]?key)\b\s*[:=]\s*["']?[^\s"']{8,}/i]
]

// "1. word 2) word, word;" -> "word word word": list numbering and separators gone, so the core mnemonic check sees the run
const asWordRun = (text) => text.toLowerCase().replace(/\b\d{1,2}\s*[.):-]\s*/g, ' ').replace(/[,;|/]+/g, ' ')

const createSafety = ({ scrubSecrets, secretKinds }) => {
  const check = (text) => {
    if (typeof text !== 'string' || !text) return []
    const kinds = new Set(secretKinds(text))
    for (const [kind, regex] of SHAPES) if (regex.test(text)) kinds.add(kind)
    if (!kinds.has('mnemonic') && secretKinds(asWordRun(text)).includes('mnemonic')) kinds.add('mnemonic')
    return [...kinds]
  }
  return { check, scrub: scrubSecrets }
}

module.exports = { createSafety }
