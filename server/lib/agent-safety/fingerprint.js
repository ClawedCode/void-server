// Text fingerprints for blocking a message without storing it. normalizeText folds what a sender can vary
// for free (case, whitespace, compatibility forms via NFKC, common Cyrillic/Greek look-alikes of Latin
// letters, invisible characters); fingerprint hashes the result (sha256, first 16 hex digits).
//   kind 'exact'  the normalised text: the same message repeated
//   kind 'shape'  also every digit run as 0 and punctuation as space: the same template with other numbers
const crypto = require('crypto')

const KINDS = ['exact', 'shape']

const INVISIBLE = /[\u00AD\u034F\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|[\u{E0000}-\u{E007F}]/gu

// Lower-case look-alikes NFKC leaves alone (applied after lower-casing).
const CONFUSABLES = {
  'а': 'a', 'в': 'b', 'е': 'e', 'ё': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c', 'т': 't',
  'у': 'y', 'х': 'x', 'і': 'i', 'ї': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'ԛ': 'q', 'ԝ': 'w',
  'α': 'a', 'β': 'b', 'ε': 'e', 'ι': 'i', 'κ': 'k', 'ν': 'v', 'ο': 'o', 'ρ': 'p', 'τ': 't', 'υ': 'u', 'χ': 'x'
}
const CONFUSABLE = new RegExp(`[${Object.keys(CONFUSABLES).join('')}]`, 'g')

const normalizeText = (text) => String(text ?? '')
  .normalize('NFKC')
  .replace(INVISIBLE, '')
  .toLowerCase()
  .replace(CONFUSABLE, ch => CONFUSABLES[ch])
  .replace(/\s+/g, ' ')
  .trim()

const shapeOf = (normalized) => normalized
  .replace(/\p{N}+/gu, '0')
  .replace(/[^\p{L}\p{N} ]+/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim()

const fingerprint = (text, { kind = 'exact' } = {}) => {
  if (!KINDS.includes(kind)) throw new TypeError(`fingerprint kind must be one of ${KINDS.join(', ')}`)
  const normalized = normalizeText(text)
  return crypto.createHash('sha256').update(kind === 'shape' ? shapeOf(normalized) : normalized).digest('hex').slice(0, 16)
}

module.exports = { normalizeText, fingerprint, FINGERPRINT_KINDS: KINDS }
