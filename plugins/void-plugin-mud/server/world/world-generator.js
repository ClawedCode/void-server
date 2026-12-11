// One batch request to one staged world: a procedural map from the plugin's map generator, library
// encounters and items placed by the enricher (both seeded), then the mudWorldDress AI stage to name and
// describe the rooms and add a few new items and NPCs. The model's reply is untrusted (world-dresser.js).
const { HttpError } = require('../lib/json-store')
const { parseDressing, applyDressing, dressingVars } = require('./world-dresser')

/**
 * @param {object} deps
 * @param {object} deps.content - content service (themes, maps.generate, maps.enrich)
 * @param {object} deps.worlds - world source (library assets)
 * @param {Function} deps.runStage - MUD AI stage runner
 * @param {(text: string) => { ok: boolean, value?: unknown }} deps.parseJson - ctx.lib.parseJsonFromModel
 * @returns {(entry: object) => Promise<{ map: object, assets: object }>}
 */
const createWorldGenerator = ({ content, worlds, runStage, parseJson }) => async (entry) => {
  const { theme, size, seed, roomCount } = entry.request
  const themeData = await content.themes.get(theme)
  const { gameMap } = await content.maps.generate({ theme, seed, size, config: { roomCount } })
  const map = await content.maps.enrich(gameMap, theme, seed)
  const library = await worlds.libraryAssets()

  const reply = await runStage('mudWorldDress', dressingVars({ theme: themeData, map, library }))
  const dressing = parseDressing(parseJson(reply), { roomIds: Object.keys(map.level.areas) })
  const staged = applyDressing({ map, library, dressing, theme })
  return {
    ...staged,
    map: {
      ...staged.map,
      id: entry.mapId,
      theme,
      name: `${themeData.name || theme} ${size} world (seed ${seed})`,
      description: `Generated ${roomCount}-room ${size} world`
    }
  }
}

const isGameInstance = map => Boolean(map.tags?.includes('game-instance'))

// Before queueing: the theme must exist, and a map to replace must be a library map (not a game's copy) of that theme
const createRequestCheck = (content) => async ({ theme, replaceMapId }) => {
  await content.themes.get(theme).catch(err => {
    throw err.status === 404 ? new HttpError(400, `Unknown theme: ${theme}`) : err
  })
  if (!replaceMapId) return
  const target = (await content.maps.index()).find(m => m.id === replaceMapId)
  if (!target || isGameInstance(target)) throw new HttpError(400, `Library map to replace not found: ${replaceMapId}`)
  if (target.theme !== theme) throw new HttpError(400, `Map ${replaceMapId} is a ${target.theme} map; generate its replacement with that theme`)
}

module.exports = { createWorldGenerator, createRequestCheck, isGameInstance }
