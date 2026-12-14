// Builds small ustar archives in memory for tests (what npm packs a package as): makeTar([{ name, body,
// type? }], { gzip }) -> Buffer. A name over 100 bytes gets a GNU long-name entry first.
const zlib = require('zlib')

const header = (name, size, type) => {
  const h = Buffer.alloc(512)
  h.write(name.slice(0, 100), 0, 'utf8')
  h.write('0000644\0', 100)
  h.write('0000000\0', 108)
  h.write('0000000\0', 116)
  h.write(`${size.toString(8).padStart(11, '0')}\0`, 124)
  h.write('00000000000\0', 136)
  h.write('        ', 148)
  h.write(type, 156)
  h.write('ustar\0', 257)
  h.write('00', 263)
  let sum = 0
  for (const b of h) sum += b
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return h
}

const pad = (body) => Buffer.concat([body, Buffer.alloc((512 - (body.length % 512)) % 512)])

const makeTar = (entries, { gzip = true } = {}) => {
  const parts = []
  for (const { name, body = '', type = '0' } of entries) {
    const bytes = Buffer.from(body)
    if (Buffer.byteLength(name) > 100) {
      const long = Buffer.from(`${name}\0`)
      parts.push(header('././@LongLink', long.length, 'L'), pad(long))
    }
    parts.push(header(name, bytes.length, type), pad(bytes))
  }
  parts.push(Buffer.alloc(1024))
  const tar = Buffer.concat(parts)
  return gzip ? zlib.gzipSync(tar) : tar
}

module.exports = { makeTar }
