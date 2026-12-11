const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createArchive, ARCHIVE_FIELDS } = require('../server/archive')

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'discord-archive-'))
const T0 = Date.parse('2026-12-11T10:00:00Z')

test('append writes one JSON line per event with a timestamp, file 0600', async () => {
  const dir = tmpDir()
  const archive = createArchive({ dir, now: () => T0 })
  await archive.append({ code: 'seen', messageId: '1', channelId: '2', userId: '3', length: 5, hash: 'abcd' })
  await archive.append({ code: 'reply.dry-run', messageId: '4' })
  const lines = fs.readFileSync(path.join(dir, 'archive.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.deepEqual(lines[0], { at: '2026-12-11T10:00:00.000Z', code: 'seen', messageId: '1', channelId: '2', userId: '3', length: 5, hash: 'abcd' })
  assert.equal(lines[1].code, 'reply.dry-run')
  assert.equal(fs.statSync(path.join(dir, 'archive.jsonl')).mode & 0o777, 0o600)
})

test('only known fields are written; anything else (a stray message body) is dropped', async () => {
  const dir = tmpDir()
  const archive = createArchive({ dir, now: () => T0 })
  await archive.append({ code: 'seen', content: 'secret message body', author: { name: 'someone' }, signals: ['ignore-instructions'] })
  const raw = fs.readFileSync(path.join(dir, 'archive.jsonl'), 'utf8')
  assert.doesNotMatch(raw, /secret message body|someone/)
  assert.match(raw, /ignore-instructions/)
  assert.ok(ARCHIVE_FIELDS.includes('text'), 'text is a field, written only when the operator turned it on')
})

test('recent lists newest first across a rotation, filtered by code prefix', async () => {
  const dir = tmpDir()
  let t = T0
  const archive = createArchive({ dir, now: () => t, maxBytes: 300 })
  for (let i = 0; i < 8; i++) {
    t += 1000
    await archive.append({ code: i % 2 ? 'reply.sent' : 'seen', messageId: String(i) })
  }
  assert.ok(fs.existsSync(path.join(dir, 'archive.1.jsonl')), 'rotated')
  const recent = await archive.recent({ limit: 3 })
  assert.deepEqual(recent.map(e => e.messageId), ['7', '6', '5'])
  const replies = await archive.recent({ limit: 50, code: 'reply.' })
  assert.ok(replies.length > 0 && replies.every(e => e.code === 'reply.sent'))
})

test('counts by code over a window, and a missing archive is empty', async () => {
  const dir = tmpDir()
  let t = T0
  const archive = createArchive({ dir, now: () => t })
  assert.deepEqual(await archive.recent({}), [])
  await archive.append({ code: 'guard.in.deny' })
  await archive.append({ code: 'guard.in.deny' })
  await archive.append({ code: 'seen' })
  t += 2 * 24 * 60 * 60 * 1000
  await archive.append({ code: 'seen' })
  assert.deepEqual(await archive.counts({ sinceMs: 24 * 60 * 60 * 1000 }), { seen: 1 })
  assert.deepEqual(await archive.counts({ sinceMs: 7 * 24 * 60 * 60 * 1000 }), { 'guard.in.deny': 2, seen: 2 })
})
