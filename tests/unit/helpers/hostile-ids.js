// Values that must never become part of a file name: path separators, dot segments, absolute paths,
// URL-encoded forms of those, NUL, over-long strings, and things that are not strings at all.
const HOSTILE_IDS = [
  '..',
  '.',
  '../escape',
  '../../escape',
  'fed_abcd1234_../../escape',
  'nested/escape',
  'nested\\escape',
  '..\\escape',
  '/etc/passwd',
  'C:\\Windows\\win',
  '%2e%2e%2fescape',
  '..%2Fescape',
  '%2Fetc%2Fpasswd',
  'nul\0byte',
  'escape%00',
  'dotted.name',
  'with space',
  'x'.repeat(81),
  'x'.repeat(5000),
  '',
  42,
  null,
  undefined,
  {},
  ['escape']
]

// The hostile ids that can travel in a URL path segment or a JSON string
const HOSTILE_STRINGS = HOSTILE_IDS.filter(id => typeof id === 'string' && id)

module.exports = { HOSTILE_IDS, HOSTILE_STRINGS }
