// Exported datasets under data/void-plugin-finetune/datasets/<id>/: train.jsonl, val.jsonl and manifest.json
// (format, Axolotl type, counts, sources, filters, split, rewrite counts, token estimate, and bytes, lines and
// sha256 of each file). Directories are 0700 and files 0600; JSONL files are written to a temp name, fsynced and
// renamed, the manifest last, so a dataset with a manifest is always complete.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { AXOLOTL_TYPES } = require('./dataset')
const { bad } = require('./errors')

const FILES = ['train.jsonl', 'val.jsonl', 'manifest.json']
const DATASET_ID = /^ds-[0-9]{8}-[0-9a-f]{6}$/
const MAX_NAME = 80

const newId = (prefix) => `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}`

const writeFileAtomic = async (file, text) => {
  const temp = `${file}.${process.pid}.tmp`
  const handle = await fs.promises.open(temp, 'w', 0o600)
  await handle.writeFile(text)
  await handle.sync()
  await handle.close()
  await fs.promises.rename(temp, file)
}

const jsonl = (records) => records.map(r => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '')

const describeFile = (text, lines) => ({
  bytes: Buffer.byteLength(text),
  lines,
  sha256: crypto.createHash('sha256').update(text).digest('hex')
})

const cleanName = (name) => {
  if (name === undefined || name === '') return 'Dataset'
  if (typeof name !== 'string' || name.trim().length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(name)) throw bad(`name must be text of at most ${MAX_NAME} characters`)
  return name.trim() || 'Dataset'
}

const isDatasetId = (id) => typeof id === 'string' && DATASET_ID.test(id)

const createDatasetStore = ({ dir, lib }) => {
  const { readJson, writeJsonAtomic, resolveInside } = lib
  const datasetDir = (id) => resolveInside(dir, id)

  const filePath = (id, file) => {
    if (!isDatasetId(id)) throw bad('invalid dataset id')
    if (!FILES.includes(file)) throw bad(`file must be one of ${FILES.join(', ')}`)
    return resolveInside(dir, id, file)
  }

  const save = async ({ name, spec, result }) => {
    const id = newId('ds')
    const target = datasetDir(id)
    await fs.promises.mkdir(target, { recursive: true, mode: 0o700 })
    const files = {}
    for (const [file, records] of [['train.jsonl', result.train], ['val.jsonl', result.val]]) {
      const text = jsonl(records)
      await writeFileAtomic(path.join(target, file), text)
      files[file] = describeFile(text, records.length)
    }
    const { stats } = result
    const manifest = {
      id,
      name: cleanName(name),
      createdAt: new Date().toISOString(),
      format: spec.format,
      axolotlType: AXOLOTL_TYPES[spec.format],
      systemPrompt: Boolean(spec.systemPrompt),
      counts: { train: stats.train, val: stats.val, excluded: stats.excluded ?? 0, dropped: stats.dropped, secretKinds: stats.secretKinds, untrustedSkipped: stats.untrustedSkipped },
      tokens: { estimate: stats.tokens, method: 'characters / 4 + 4 per turn' },
      sources: { chats: spec.chats, memories: spec.memories },
      filters: spec.filters,
      split: spec.split,
      rewrite: { enabled: Boolean(stats.rewrite), ...(stats.rewrite || {}) },
      files
    }
    await writeJsonAtomic(path.join(target, 'manifest.json'), manifest, { mode: 0o600 })
    return manifest
  }

  const get = async (id) => (isDatasetId(id) ? readJson(filePath(id, 'manifest.json'), null) : null)

  const list = async () => {
    if (!fs.existsSync(dir)) return []
    const ids = (await fs.promises.readdir(dir)).filter(isDatasetId)
    const manifests = (await Promise.all(ids.map(get))).filter(Boolean)
    return manifests.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  const remove = async (id) => {
    if (!(await get(id))) return false
    await fs.promises.rm(datasetDir(id), { recursive: true, force: true })
    return true
  }

  return { save, get, list, remove, filePath, isDatasetId }
}

module.exports = { createDatasetStore, newId, FILES }
