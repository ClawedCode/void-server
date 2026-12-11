// Agent-safety helpers for features that act on their own (a bot answering in a chat room, an agent posting
// on the owner's behalf). Library only: nothing in the server uses them yet. See docs/AI-SAFETY.md.
const { createTrustStore, TIERS, isStableId } = require('./trust-store')
const { normalizeText, fingerprint, FINGERPRINT_KINDS } = require('./fingerprint')
const { createSender } = require('./sender')
const { createSafetyLog, safetyLog, DEFAULT_META } = require('./safety-log')

module.exports = {
  createTrustStore,
  TIERS,
  isStableId,
  normalizeText,
  fingerprint,
  FINGERPRINT_KINDS,
  createSender,
  createSafetyLog,
  safetyLog,
  DEFAULT_META
}
