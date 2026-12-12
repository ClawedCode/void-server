// Submitter ids for audience suggestions: issued by the server as an HttpOnly cookie
// "<24 hex id>.<issue time, base36 ms>.<HMAC>", so a client cannot choose or backdate an id. Blocks name the
// id; the issue time lets a block also refuse ids issued later from the blocked address (cleared cookies)
// without refusing people there who already had their own. Addresses are only kept as keyed hashes.
const crypto = require('crypto')

const COOKIE = 'livecode_sid'
const ID_BYTES = 12
const VALUE = /^([0-9a-f]{24})\.([0-9a-z]{1,11})\.([A-Za-z0-9_-]{22})$/

function createSubmitterIds ({ secret, now = Date.now }) {
  const mac = (text) => crypto.createHmac('sha256', secret).update(text).digest()
  const sign = (body) => mac(`sid:${body}`).subarray(0, 16).toString('base64url')

  const issue = () => {
    const id = crypto.randomBytes(ID_BYTES).toString('hex')
    const issuedAt = now()
    const body = `${id}.${issuedAt.toString(36)}`
    return { id, issuedAt, value: `${body}.${sign(body)}` }
  }

  // { id, issuedAt } for a value this install issued, else null
  const read = (value) => {
    const match = typeof value === 'string' ? VALUE.exec(value) : null
    if (!match) return null
    const expected = Buffer.from(sign(`${match[1]}.${match[2]}`))
    const given = Buffer.from(match[3])
    if (!crypto.timingSafeEqual(expected, given)) return null
    return { id: match[1], issuedAt: Number.parseInt(match[2], 36) }
  }

  const ipHash = (ip) => mac(`ip:${ip}`).subarray(0, 8).toString('hex')

  return { issue, read, ipHash }
}

// The value of one cookie in a Cookie header, or null
const readCookie = (header, name) => {
  for (const part of String(header ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at !== -1 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim()
  }
  return null
}

module.exports = { createSubmitterIds, readCookie, COOKIE }
