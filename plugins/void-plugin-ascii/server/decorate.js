// Unicode text styles: letters (and digits where Unicode has them) mapped to the Mathematical Alphanumeric
// Symbols block, small capitals or enclosed (circled) characters. Anything without a mapping is kept as is.
// These are different characters, not formatting: screen readers read them out letter by letter or skip
// them, and search does not match them, so use them for decoration only.
const { fail, checkArgs, string, oneOf } = require('./args')

const MAX_TEXT = 500
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const LOWER = 'abcdefghijklmnopqrstuvwxyz'
const DIGITS = '0123456789'

// A run of consecutive code points starting at `start` for each character of `chars`
const run = (chars, start) => Object.fromEntries([...chars].map((c, i) => [c, String.fromCodePoint(start + i)]))

// Mathematical alphanumerics: base code points for A, a and 0, and the letters encoded elsewhere
// (Letterlike Symbols) because they existed before the block did
const math = ({ upper, lower, digits, holes = {} }) => ({
  ...run(UPPER, upper),
  ...run(LOWER, lower),
  ...(digits ? run(DIGITS, digits) : {}),
  ...holes
})

const SMALL_CAPS = 'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡxʏᴢ'

const MAPS = {
  bold: math({ upper: 0x1d400, lower: 0x1d41a, digits: 0x1d7ce }),
  italic: math({ upper: 0x1d434, lower: 0x1d44e, holes: { h: 'ℎ' } }),
  script: math({
    upper: 0x1d49c,
    lower: 0x1d4b6,
    holes: { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ', e: 'ℯ', g: 'ℊ', o: 'ℴ' }
  }),
  fraktur: math({ upper: 0x1d504, lower: 0x1d51e, holes: { C: 'ℭ', H: 'ℌ', I: 'ℑ', R: 'ℜ', Z: 'ℨ' } }),
  monospace: math({ upper: 0x1d670, lower: 0x1d68a, digits: 0x1d7f6 }),
  smallcaps: { ...Object.fromEntries([...SMALL_CAPS].map((c, i) => [UPPER[i], c])), ...Object.fromEntries([...SMALL_CAPS].map((c, i) => [LOWER[i], c])) },
  circled: { ...run(UPPER, 0x24b6), ...run(LOWER, 0x24d0), ...run('123456789', 0x2460), 0: '⓪' }
}

const decorate = (args = {}) => {
  checkArgs(args, ['text', 'style'])
  const text = string(args.text, 'text', { max: MAX_TEXT, required: true })
  const map = MAPS[oneOf(args.style, 'style', Object.keys(MAPS))]
  if (!map) fail(`style is required (one of ${Object.keys(MAPS).join(', ')})`)
  return [...text].map(c => (Object.hasOwn(map, c) ? map[c] : c)).join('')
}

module.exports = { decorate, STYLES: Object.keys(MAPS), MAX_TEXT }
