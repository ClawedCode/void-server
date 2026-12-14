// Reads named regular files out of a tar archive held in memory (ustar, as npm packs packages). Only the
// names asked for are returned; nothing is written anywhere, so entry names from the archive never become
// paths. Long-name (GNU 'L', pax 'x'/'g') headers are honoured for the next entry's name.
const zlib = require('zlib')

const BLOCK = 512

const field = (header, start, length) => {
  const raw = header.subarray(start, start + length)
  const end = raw.indexOf(0)
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8')
}

const octal = (header, start, length) => {
  const text = field(header, start, length).trim()
  if (!/^[0-7]*$/.test(text)) throw new Error('Malformed tar header (size)')
  return text ? parseInt(text, 8) : 0
}

const paxPath = (body) => {
  const match = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))
  return match ? match[1] : null
}

/**
 * tar (or gzipped tar) bytes -> Map(name -> Buffer) of the regular files whose names are in `wanted`.
 * Throws on a truncated or malformed archive.
 */
const readTarFiles = (archive, wanted) => {
  const buf = archive[0] === 0x1f && archive[1] === 0x8b ? zlib.gunzipSync(archive) : archive
  const names = new Set(wanted)
  const found = new Map()
  let offset = 0
  let nextName = null
  while (offset + BLOCK <= buf.length) {
    const header = buf.subarray(offset, offset + BLOCK)
    if (header.every(b => b === 0)) break
    const size = octal(header, 124, 12)
    const type = String.fromCharCode(header[156] || 0x30)
    const bodyStart = offset + BLOCK
    const bodyEnd = bodyStart + size
    if (bodyEnd > buf.length) throw new Error('Truncated tar archive')
    const body = buf.subarray(bodyStart, bodyEnd)
    offset = bodyStart + Math.ceil(size / BLOCK) * BLOCK

    if (type === 'L') { nextName = field(body, 0, body.length); continue }
    if (type === 'x') { nextName = paxPath(body) || nextName; continue }
    if (type === 'g') continue
    const prefix = field(header, 345, 155)
    const name = nextName || (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100))
    nextName = null
    if ((type === '0' || type === '\0') && names.has(name)) found.set(name, Buffer.from(body))
  }
  return found
}

module.exports = { readTarFiles }
