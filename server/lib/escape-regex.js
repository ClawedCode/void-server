// A string as a literal inside a RegExp source: every regex metacharacter backslash-escaped.
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

module.exports = { escapeRegex }
