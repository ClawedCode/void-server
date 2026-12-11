// Generated images: <dir>/<id>.<png|jpg|webp> holding the bytes exactly as the backend returned them (nothing is
// re-encoded or stripped), and <id>.json, our own sidecar: generator, model, parameters, prompt, seed, createdAt and
// the sha256 of the bytes. Both are written through a temp file, fsynced and renamed; the image goes first, so a
// sidecar never names a missing file. Only PNG, JPEG and WebP (by magic bytes) up to 25 MiB are stored.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { readJson, writeJsonAtomic, writeFileAtomic } = require('../../lib/atomic-json')
const { assertSafeId, resolveInside } = require('../../lib/safe-path')
const { HttpError } = require('../../lib/http-error')
const { sniffImageType } = require('../ai/images')
const { MAX_IMAGE_BYTES } = require('./http')

const fsp = fs.promises
const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const DEFAULT_LIMIT = 60

const ignoreMissing = (err) => {
  if (err.code === 'ENOENT') return null
  throw err
}

const createImageStore = ({ dir, maxBytes = MAX_IMAGE_BYTES, now = () => new Date() }) => {
  const sidecarPath = (id) => resolveInside(dir, `${assertSafeId(id, 'image id')}.json`)
  const newId = (at) => `${at.getTime().toString(36)}-${crypto.randomBytes(5).toString('hex')}`

  // Stores the bytes as given; sidecar fields are added to the record. Resolves the record.
  const save = async (buffer, sidecar = {}) => {
    const mime = sniffImageType(buffer)
    if (!EXTENSIONS[mime]) throw new HttpError(502, 'The image is not a PNG, JPEG or WebP file')
    if (buffer.length > maxBytes) throw new HttpError(502, `The image is larger than ${Math.round(maxBytes / (1024 * 1024))} MiB`)
    const at = now()
    const id = newId(at)
    const record = {
      ...sidecar,
      id,
      file: `${id}.${EXTENSIONS[mime]}`,
      mime,
      bytes: buffer.length,
      sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
      createdAt: at.toISOString()
    }
    await writeFileAtomic(resolveInside(dir, record.file), buffer)
    await writeJsonAtomic(sidecarPath(id), record)
    return record
  }

  const get = async (id) => readJson(sidecarPath(id), null)

  // Newest first. A sidecar that does not parse is skipped.
  const list = async ({ limit = DEFAULT_LIMIT } = {}) => {
    const names = await fsp.readdir(dir).catch(err => (err.code === 'ENOENT' ? [] : Promise.reject(err)))
    const records = await Promise.all(names.filter(n => n.endsWith('.json'))
      .map(n => readJson(path.join(dir, n), null).catch(() => null)))
    return records.filter(r => r?.id && r.createdAt)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .slice(0, limit)
  }

  const fileOf = (record) => resolveInside(dir, `${record.id}.${EXTENSIONS[record.mime]}`)

  // { buffer, mime, path } or null.
  const read = async (id) => {
    const record = await get(id)
    if (!record || !EXTENSIONS[record.mime]) return null
    const file = fileOf(record)
    const buffer = await fsp.readFile(file).catch(ignoreMissing)
    return buffer && { buffer, mime: record.mime, path: file }
  }

  const remove = async (id) => {
    const record = await get(id)
    if (!record) return false
    if (EXTENSIONS[record.mime]) await fsp.rm(fileOf(record), { force: true })
    await fsp.rm(sidecarPath(id), { force: true })
    return true
  }

  return { save, get, list, read, remove, pathOf: fileOf }
}

module.exports = { createImageStore }
