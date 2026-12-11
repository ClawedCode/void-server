// Loads a world to validate or play: a live library map, or a staged one. Either way the assets are the
// library's, and a staged world's own new or changed entries are laid over them.
const { HttpError } = require('../lib/json-store')
const { ASSET_KINDS } = require('./world-model')

const createWorldSource = ({ content, staging }) => {
  const libraryAssets = async () => Object.fromEntries(await Promise.all(ASSET_KINDS.map(async kind => [kind, await content.keyed(kind)])))

  const withOwn = (library, own = {}) => Object.fromEntries(ASSET_KINDS.map(kind => [kind, { ...library[kind], ...(own[kind] || {}) }]))

  const live = async (mapId) => {
    const [map, assets] = await Promise.all([content.maps.get(mapId), libraryAssets()])
    return { map, assets }
  }

  const staged = async (id) => {
    const [world, assets] = await Promise.all([staging.readWorld(id), libraryAssets()])
    return { map: world.map, assets: withOwn(assets, world.assets) }
  }

  const load = async ({ source, id }) => {
    if (source === 'map') return live(id)
    if (source === 'staging') return staged(id)
    throw new HttpError(400, "source must be 'map' or 'staging'")
  }

  return { libraryAssets, withOwn, load }
}

module.exports = { createWorldSource }
