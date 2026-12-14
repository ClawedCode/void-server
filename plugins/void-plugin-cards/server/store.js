// Rendered cards on disk: data/void-plugin-cards/renders/<id>.png and <id>.json (the card's settings, owner
// text, size and sha256), both written atomically (0600). Ids are "<base36 time>-<12 hex>"; every id from a
// request passes assertSafeId and every path is built with resolveInside.
const crypto = require('crypto')
const fs = require('fs')

const MAX_RENDERS = 500
const notFound = () => Object.assign(new Error('Render not found'), { status: 404 })

const createRenderStore = ({ dir, lib }) => {
  const { assertSafeId, resolveInside, readJson, writeJsonAtomic, writeFileAtomic } = lib
  const fileOf = (id, ext) => resolveInside(dir, `${assertSafeId(id)}.${ext}`)

  const recordNames = async () => (await fs.promises.readdir(dir).catch(err => (err.code === 'ENOENT' ? [] : Promise.reject(err))))
    .filter(n => n.endsWith('.json'))

  const list = async () => {
    const metas = await Promise.all((await recordNames()).map(n => readJson(resolveInside(dir, n), null)))
    return metas.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
  }

  // requestedBy: the short name of the plugin that asked for the render over the bus, kept on the record
  const save = async ({ card, width, height, png, requestedBy }) => {
    if ((await recordNames()).length >= MAX_RENDERS) {
      throw Object.assign(new Error(`At most ${MAX_RENDERS} renders are kept; delete some first`), { status: 409 })
    }
    const id = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`
    const meta = {
      id,
      template: card.template,
      theme: card.theme,
      size: card.size,
      width,
      height,
      fields: card.fields,
      bytes: png.length,
      sha256: crypto.createHash('sha256').update(png).digest('hex'),
      createdAt: new Date().toISOString(),
      ...(requestedBy && { requestedBy })
    }
    await writeFileAtomic(fileOf(id, 'png'), png, { mode: 0o600 })
    await writeJsonAtomic(fileOf(id, 'json'), meta, { mode: 0o600 })
    return meta
  }

  // The PNG's path, after checking the render exists
  const pngPath = async (id) => {
    const file = fileOf(id, 'png')
    if (!(await readJson(fileOf(id, 'json'), null)) || !fs.existsSync(file)) throw notFound()
    return file
  }

  const remove = async (id) => {
    const meta = fileOf(id, 'json')
    if (!fs.existsSync(meta)) throw notFound()
    await fs.promises.rm(fileOf(id, 'png'), { force: true })
    await fs.promises.rm(meta, { force: true })
  }

  return { list, save, pngPath, remove }
}

module.exports = { createRenderStore }
