// Append-only event archive (data/void-plugin-discord/archive.jsonl, 0600): one JSON line per event with
// a decision code and ids, lengths and hashes. Only ARCHIVE_FIELDS are written, so a caller cannot slip a
// message body in by accident; `text` and `replyText` are filled only when the operator turned on
// storeText. Lines are only appended; at maxBytes the file is renamed to archive.1.jsonl (replacing the
// previous one) and a new file starts.
const fs = require('fs')
const path = require('path')

const fsp = fs.promises
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024
const MAX_RECENT = 500

const ARCHIVE_FIELDS = [
  'code', 'messageId', 'channelId', 'userId', 'tier', 'posture', 'reason', 'signals', 'outcome',
  'length', 'hash', 'replyLength', 'replyHash', 'dryRun', 'text', 'replyText'
]

const parseLine = (line) => {
  if (!line) return null
  try {
    const entry = JSON.parse(line)
    return entry && typeof entry.code === 'string' && typeof entry.at === 'string' ? entry : null
  } catch {
    return null
  }
}

function createArchive ({ dir, now = Date.now, maxBytes = DEFAULT_MAX_BYTES, log = () => {} }) {
  const file = path.join(dir, 'archive.jsonl')
  const rotated = path.join(dir, 'archive.1.jsonl')
  let queue = Promise.resolve()

  const sizeOf = (f) => fsp.stat(f).then(s => s.size, err => { if (err.code === 'ENOENT') return 0; throw err })

  // Never rejects: a failed write is logged and the bot carries on.
  const append = (event) => {
    const entry = { at: new Date(now()).toISOString() }
    for (const key of ARCHIVE_FIELDS) if (event[key] !== undefined && event[key] !== null) entry[key] = event[key]
    const line = `${JSON.stringify(entry)}\n`
    queue = queue.then(async () => {
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
      const size = await sizeOf(file)
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) await fsp.rename(file, rotated)
      await fsp.appendFile(file, line, { mode: 0o600 })
    }).catch(err => log(`⚠️ Archive write failed (${err.code || err.name})`))
    return queue
  }

  const readAll = async () => {
    await queue
    const read = (f) => fsp.readFile(f, 'utf8').catch(err => { if (err.code === 'ENOENT') return ''; throw err })
    return [...(await read(rotated)).split('\n'), ...(await read(file)).split('\n')].map(parseLine).filter(Boolean)
  }

  /** Newest first; `code` keeps events whose code starts with it. */
  const recent = async ({ limit = 100, code } = {}) => (await readAll())
    .filter(e => !code || e.code.startsWith(code))
    .reverse()
    .slice(0, Math.min(Math.max(1, limit), MAX_RECENT))

  /** { [code]: count } for events in the last sinceMs. */
  const counts = async ({ sinceMs }) => {
    const from = now() - sinceMs
    const out = {}
    for (const e of await readAll()) if (Date.parse(e.at) >= from) out[e.code] = (out[e.code] || 0) + 1
    return out
  }

  return { append, recent, counts }
}

module.exports = { createArchive, ARCHIVE_FIELDS }
