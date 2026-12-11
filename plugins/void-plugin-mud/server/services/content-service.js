// Library content: assets (items/clues/encounters/locations), themes, templates,
// invitations and saved maps. LLM generation goes through the injected `generate`.
const fs = require('fs')
const path = require('path')
const MapGenerator = require('../mapgen/MapGenerator')
const GamePipelineAdapter = require('../mapgen/adapters/GamePipelineAdapter')
const AreaEnricher = require('../mapgen/enrichment/area-enricher')
const { createSeededRNG } = require('../mapgen/core/rng')
const { reloadTemplates } = require('../mapgen/placement/template-loader')
const { HttpError, assertSafeId, readJson, writeJsonAtomic, updateJson } = require('../lib/json-store')

const fsp = fs.promises

const KINDS = {
  items: {
    singular: 'item',
    required: 'id, name, type, description',
    guidance: [
      'Common types: weapon, consumable, treasure, key_item, material, light_source, armor, tool',
      'Optional fields: effect, value, damage, bonus, duration',
      'Affinity fields: preferredLocations (location ids), preferredEncounters (encounter ids that drop it), preferredRoomRoles (boss, treasure, normal), preferredDepth (early, mid, late, any)'
    ],
    context: ['locations', 'encounters']
  },
  clues: {
    singular: 'clue',
    required: 'id, name, type, description',
    guidance: [
      'Common types: object, marking, writing, sound, smell, environmental',
      'description is what players see before inspecting; optional reveal_condition and reveal_text add detail on inspection',
      'Clues should hint at lore, dangers, or secrets and may reference the listed encounters and items',
      'Affinity fields: preferredLocations, avoidLocations (location ids)'
    ],
    context: ['locations', 'encounters', 'items']
  },
  encounters: {
    singular: 'encounter',
    required: 'id, name, type, description, hp, ac, damage, attacks',
    guidance: [
      'Common types: monster, boss, environmental; HP 8-50 (bosses higher); AC 10-18',
      'damage format like "1d6" or "2d8+2"; attacks is an array of 2-4 attack names',
      'Affinity fields: preferredLocations, avoidLocations, preferredRoomRoles, preferredDepth (early, mid, late, any), loot (item ids)'
    ],
    context: ['locations', 'items']
  },
  locations: {
    singular: 'location',
    required: 'id, name, type, description, isDark',
    guidance: [
      'Locations are aesthetic templates: describe what is IN the room (sight, sound, smell), never its encounters or loot',
      'type is a descriptive aesthetic such as chamber, corridor, vault, tunnel, sanctum; isDark is a boolean',
      'Optional: atmosphericTags (array), adjacencyHints ({visual, auditory, olfactory} arrays)',
      'Affinity fields: preferredEncounters, preferredRoomRoles (boss, treasure, normal, start, exit), preferredClues, size (small, medium, large, xl)'
    ],
    context: ['encounters', 'items', 'clues']
  }
}

const GRID_SIZES = {
  small: { w: 40, h: 30 },
  medium: { w: 60, h: 40 },
  large: { w: 80, h: 60 },
  xl: { w: 100, h: 80 }
}

const AFFINITY_KINDS = ['locations', 'items', 'encounters', 'clues']

// Encounter xp reward bounds (HP 8-50, bosses higher; generated xp defaults to 2x HP)
const MAX_ENCOUNTER_XP = 10000

// Map generator bounds: the ranges the maps and templates generator forms offer
const MAP_LIMITS = {
  roomCount: { min: 3, max: 30, fallback: 15 },
  floors: { min: 1, max: 3, fallback: 1 },
  loops: { min: 0, max: 6, fallback: 3 },
  secretChance: { min: 0, max: 30, fallback: 10 },
  verticalConnectionChance: { min: 5, max: 30, fallback: 15 },
  difficulty: { min: 1, max: 5, fallback: null }
}

// Integer within [min, max]; fallback when absent or not a number
const clampInt = (value, { min, max, fallback }) => {
  const n = Number(value)
  if (value === undefined || value === null || value === '' || !Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

const clampXp = (value) => clampInt(value, { min: 0, max: MAX_ENCOUNTER_XP, fallback: 0 })

// Ids that can never be stored as plain-object keys: _meta is the file header, and
// assigning __proto__ would replace the object's prototype instead of adding an entry
const RESERVED_KEYS = new Set(['_meta', '__proto__'])
const has = (obj, id) => !RESERVED_KEYS.has(id) && Object.hasOwn(obj, id)

const notFound = (label, id) => new HttpError(404, `${label} not found: ${id}`)

const entriesOf = (data) => Object.entries(data).filter(([key]) => key !== '_meta').map(([, value]) => value)

const truncate = (text, max) => (text || '').slice(0, max) + ((text || '').length > max ? '...' : '')

const themeContext = (theme) => theme
  ? `Theme: ${theme.name}\nDescription: ${theme.description}\nAtmosphere: ${theme.atmospherePrompt}\nTone: ${theme.narrationStyle?.tone || 'varied'}\n`
  : ''

// Entries matching the theme (or 'any'); everything when the theme has no entries
const forTheme = (entries, themeId) => {
  if (!themeId) return entries
  const matching = entries.filter(entry => entry.theme === themeId || entry.theme === 'any')
  return matching.length ? matching : entries
}

const briefEntry = (entry, max) => ({ ...entry, description: truncate(entry.description, max) })

// Reduce a model reply to parsed JSON of the wanted shape; anything else is a 502
const parseModelJson = (text, open, close) => {
  const stripped = String(text ?? '').replace(/```(?:json)?/gi, '')
  const start = stripped.indexOf(open)
  const end = stripped.lastIndexOf(close)
  const parsed = start === -1 || end < start ? null : (() => {
    try { return JSON.parse(stripped.slice(start, end + 1)) } catch { return null }
  })()
  if (parsed === null) throw new HttpError(502, `AI reply was not a valid JSON ${open === '[' ? 'array' : 'object'}`)
  return parsed
}

const uniqueId = (baseId, taken) => {
  let id = baseId
  for (let n = 1; taken.has(id); n++) id = `${baseId}_${n}`
  return id
}

// Encounters carry a clamped xp reward; other kinds pass through
const withClampedXp = (kind, entry) =>
  kind === 'encounters' && Object.hasOwn(entry, 'xp') ? { ...entry, xp: clampXp(entry.xp) } : entry

// A safe id that may also become a new plain-object key
const assertStorableId = (id, label) => {
  assertSafeId(id, label)
  if (RESERVED_KEYS.has(id)) throw new HttpError(400, `Invalid ${label}: ${id} is reserved`)
  return id
}

// Map stats and the auto difficulty rating, as stored in the maps index
const calculateStats = (map) => {
  const areas = Object.values(map.level.areas)
  const sumOf = (pick) => areas.reduce((sum, area) => sum + pick(area).length, 0)
  return {
    gridSize: map.level.gridSize ? map.level.gridSize.w * map.level.gridSize.h : null,
    areaCount: areas.length,
    encounterCount: sumOf(a => a.metadata?.encounters || []),
    itemCount: sumOf(a => a.metadata?.items || []),
    corridorCount: Object.keys(map.level.corridors || {}).length,
    darkAreaCount: areas.filter(a => a.metadata?.features?.isDark).length,
    hazardCount: areas.filter(a => (a.metadata?.features?.hazards || []).length > 0).length
  }
}

const calculateDifficulty = ({ stats }) => {
  const areaCount = stats.areaCount || 1
  const encounterDensity = (stats.encounterCount || 0) / areaCount
  const score = Math.min(areaCount / 20, 1) * 0.3 +
    Math.min(encounterDensity, 1) * 0.4 +
    ((stats.darkAreaCount || 0) / areaCount) * 0.15 +
    ((stats.hazardCount || 0) / areaCount) * 0.15
  return {
    rating: Math.max(1, Math.min(5, Math.ceil(score * 5))),
    autoCalculated: true,
    factors: {
      areaCount: stats.areaCount,
      encounterDensity: Math.round(encounterDensity * 100),
      hazardCount: stats.hazardCount,
      darkAreaCount: stats.darkAreaCount
    }
  }
}

const createContentService = ({ dirs, generate }) => {
  const assetFile = (kind) => {
    if (!KINDS[kind]) throw new HttpError(400, `Unknown content kind: ${kind}`)
    return path.join(dirs.assetsDir, `${kind}.json`)
  }
  const readAssets = (kind) => readJson(assetFile(kind), { _meta: {} })
  const touch = (data) => { data._meta = { ...data._meta, lastUpdated: new Date().toISOString() } }

  // ===== themes =====
  const readThemes = () => readJson(dirs.themesFile, { themes: {} })
  const loadThemeMap = async () => (await readThemes()).themes || {}
  const withTheme = (id, theme) => ({ ...theme, id, editable: true })

  const requireTheme = async (id) => {
    assertSafeId(id, 'theme id')
    const map = await loadThemeMap()
    if (!has(map, id)) throw notFound('Theme', id)
    return map[id]
  }

  const mutateThemes = (fn) => updateJson(dirs.themesFile, { themes: {} }, async (data) => {
    data.themes = data.themes || {}
    const result = await fn(data.themes)
    return [data, result]
  })

  const themes = {
    list: async () => Object.entries(await loadThemeMap()).map(([id, theme]) => withTheme(id, theme)),
    get: async (id) => withTheme(id, await requireTheme(id)),
    create: async (body) => {
      const id = assertStorableId(body?.id, 'theme id')
      return mutateThemes((map) => {
        if (has(map, id)) throw new HttpError(409, `Theme ${id} already exists`)
        map[id] = { ...body, id }
        return withTheme(id, map[id])
      })
    },
    update: async (id, body) => {
      assertSafeId(id, 'theme id')
      return mutateThemes((map) => {
        if (!has(map, id)) throw notFound('Theme', id)
        map[id] = { ...body, id }
        return withTheme(id, map[id])
      })
    },
    remove: async (id) => {
      assertSafeId(id, 'theme id')
      return mutateThemes((map) => {
        if (!has(map, id)) throw notFound('Theme', id)
        delete map[id]
        return { success: true }
      })
    },

    // Ask the model to improve affinity fields across all four content kinds
    enrichAffinity: async (themeId) => {
      const theme = themeId ? await requireTheme(themeId) : null
      const content = Object.fromEntries(await Promise.all(AFFINITY_KINDS.map(async (kind) =>
        [kind, forTheme(entriesOf(await readAssets(kind)), themeId).map(entry => briefEntry(entry, 150))])))

      const prompt = `Analyze this MUD dungeon crawler content and enrich affinity relationships across all content types.
${themeContext(theme)}
${AFFINITY_KINDS.map(kind => `=== CURRENT ${kind.toUpperCase()} ===\n${JSON.stringify(content[kind], null, 2)}`).join('\n\n')}

TASK: Improve affinity fields so content is placed where it makes thematic sense.
- items: preferredLocations, preferredEncounters, preferredRoomRoles, preferredDepth
- encounters: preferredLocations, avoidLocations, preferredRoomRoles, preferredDepth, loot
- locations: preferredEncounters, preferredRoomRoles, preferredClues
- clues: preferredLocations, avoidLocations
Only suggest changes where the relationship is clear and thematic. Only reference ids that appear above.

Return ONLY a valid JSON object of this shape, nothing else:
{ "items": [{ "id": "...", "preferredLocations": [] }], "encounters": [], "locations": [], "clues": [] }
Omit entries that need no change.`

      const enriched = parseModelJson(await generate({ stage: 'library-enrich-affinity', prompt }), '{', '}')

      const summary = {}
      for (const kind of AFFINITY_KINDS) {
        const changes = Array.isArray(enriched[kind]) ? enriched[kind] : []
        summary[kind] = await updateJson(assetFile(kind), { _meta: {} }, (data) => {
          let applied = 0
          for (const change of changes) {
            if (change && typeof change.id === 'string' && has(data, change.id)) {
              data[change.id] = withClampedXp(kind, { ...data[change.id], ...change, id: change.id })
              applied++
            }
          }
          if (applied) touch(data)
          return [data, applied]
        })
      }
      const total = Object.values(summary).reduce((sum, n) => sum + n, 0)
      return { success: true, theme: themeId || 'all', summary, total }
    }
  }

  // ===== assets: items | clues | encounters | locations =====
  const list = async (kind) => entriesOf(await readAssets(kind))

  // Entries keyed by their stored key, as the engine reads them
  const keyed = async (kind) => Object.fromEntries(Object.entries(await readAssets(kind)).filter(([key]) => key !== '_meta'))

  const get = async (kind, id) => {
    assertSafeId(id)
    const data = await readAssets(kind)
    if (!has(data, id)) throw notFound(KINDS[kind].singular, id)
    return data[id]
  }

  const create = async (kind, body) => {
    const id = assertSafeId(body?.id || (kind === 'locations' && body?.type) || `${KINDS[kind].singular}_${Date.now()}`)
    return updateJson(assetFile(kind), { _meta: {} }, (data) => {
      if (RESERVED_KEYS.has(id) || Object.hasOwn(data, id)) throw new HttpError(409, `${KINDS[kind].singular} ${id} already exists`)
      data[id] = withClampedXp(kind, { ...body, id, theme: body?.theme || 'any' })
      touch(data)
      return [data, data[id]]
    })
  }

  const update = async (kind, id, body) => {
    assertSafeId(id)
    return updateJson(assetFile(kind), { _meta: {} }, (data) => {
      if (!has(data, id)) throw notFound(KINDS[kind].singular, id)
      data[id] = withClampedXp(kind, { ...data[id], ...body, id })
      touch(data)
      return [data, data[id]]
    })
  }

  const remove = async (kind, id) => {
    assertSafeId(id)
    return updateJson(assetFile(kind), { _meta: {} }, (data) => {
      if (!has(data, id)) throw notFound(KINDS[kind].singular, id)
      delete data[id]
      touch(data)
      return [data, { success: true }]
    })
  }

  const generateEntries = async (kind, { theme: themeId = null, count = 3, prompt: extra = '' } = {}) => {
    const spec = KINDS[kind]
    if (!spec) throw new HttpError(400, `Unknown content kind: ${kind}`)
    const wanted = Math.min(Math.max(parseInt(count, 10) || 3, 1), 20)
    const theme = themeId ? await requireTheme(themeId) : null

    const existing = await list(kind)
    const context = await Promise.all(spec.context.map(async (other) =>
      `=== AVAILABLE ${other.toUpperCase()} (use their ids in affinity fields) ===\n${JSON.stringify(
        forTheme(await list(other), themeId).slice(0, 15).map(entry => briefEntry(entry, 120)), null, 2)}`))

    const prompt = `Generate ${wanted} new ${spec.singular} entries for a MUD dungeon crawler game.
${themeContext(theme)}
Existing ${kind} for reference (create NEW entries distinct from these):
${JSON.stringify(forTheme(existing, themeId).slice(0, 10).map(entry => briefEntry(entry, 100)), null, 2)}

${context.join('\n\n')}

Requirements:
- Each entry needs: ${spec.required}
- IDs are lowercase_with_underscores
- Descriptions are vivid and atmospheric
${spec.guidance.map(line => `- ${line}`).join('\n')}
${extra ? `\nAdditional direction from the game master: ${extra}\n` : ''}
Return ONLY a valid JSON array of ${wanted} ${spec.singular} objects, nothing else.`

    const generated = parseModelJson(await generate({ stage: `library-${kind}`, prompt }), '[', ']')

    return updateJson(assetFile(kind), { _meta: {} }, (data) => {
      const taken = new Set(Object.keys(data))
      const saved = []
      for (const entry of generated) {
        const name = entry?.name
        if (typeof name !== 'string' || !name.trim() || typeof entry.id !== 'string') continue
        const base = entry.id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 70)
        if (!base || RESERVED_KEYS.has(base)) continue
        const id = uniqueId(base, taken)
        taken.add(id)
        data[id] = { ...entry, id, theme: themeId || 'any' }
        if (kind === 'encounters') {
          data[id].xp = clampXp(entry.xp || (Number.isFinite(entry.hp) ? Math.floor(entry.hp * 2) : 0))
          data[id].loot = entry.loot || []
        }
        saved.push(data[id])
      }
      if (!saved.length) throw new HttpError(502, `AI reply contained no usable ${kind}`)
      data._meta = {
        ...data._meta,
        lastUpdated: new Date().toISOString(),
        generationCount: (data._meta?.generationCount || 0) + saved.length
      }
      return [data, saved]
    })
  }

  // ===== templates =====
  const readTemplates = () => readJson(dirs.templatesFile, { templates: {} })

  const mutateTemplates = async (fn) => {
    const result = await updateJson(dirs.templatesFile, { templates: {} }, async (data) => {
      data.templates = data.templates || {}
      return [data, await fn(data.templates)]
    })
    reloadTemplates(dirs.templatesFile)
    return result
  }

  const templates = {
    list: async () => (await readTemplates()).templates || {},
    get: async (id) => {
      assertSafeId(id, 'template id')
      const map = await templates.list()
      if (!has(map, id)) throw notFound('Template', id)
      return map[id]
    },
    create: async (body) => {
      const id = assertStorableId(body?.id, 'template id')
      return mutateTemplates((map) => {
        if (has(map, id)) throw new HttpError(409, `Template ${id} already exists`)
        map[id] = { ...body, id }
        return map[id]
      })
    },
    update: async (id, body) => {
      assertSafeId(id, 'template id')
      return mutateTemplates((map) => {
        if (!has(map, id)) throw notFound('Template', id)
        map[id] = { ...map[id], ...body, id }
        return map[id]
      })
    },
    remove: async (id) => {
      assertSafeId(id, 'template id')
      return mutateTemplates((map) => {
        if (!has(map, id)) throw notFound('Template', id)
        delete map[id]
        return { success: true }
      })
    }
  }

  // ===== invitations =====
  const INVITATIONS_EMPTY = { _meta: {}, invitations: [] }

  const mutateInvitations = (fn) => updateJson(dirs.invitationsFile, INVITATIONS_EMPTY, async (data) => {
    data.invitations = data.invitations || []
    const result = await fn(data.invitations, data)
    data._meta = { ...data._meta, lastUpdated: new Date().toISOString() }
    return [data, result]
  })

  const findInvitation = (all, id) => {
    const found = all.find(inv => inv.id === id)
    if (!found) throw notFound('Invitation', id)
    return found
  }

  const invitations = {
    list: async () => (await readJson(dirs.invitationsFile, INVITATIONS_EMPTY)).invitations || [],
    get: async (id) => {
      assertSafeId(id, 'invitation id')
      return findInvitation(await invitations.list(), id)
    },
    byTheme: async (themeId) => (await invitations.list()).filter(inv => inv.theme === themeId),
    create: async (body) => {
      const id = assertSafeId(body?.id || `inv_${Date.now()}`, 'invitation id')
      if (typeof body?.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'Invitation text is required')
      return mutateInvitations((all) => {
        if (all.some(inv => inv.id === id)) throw new HttpError(409, `Invitation ${id} already exists`)
        const invitation = {
          id,
          text: body.text,
          theme: body.theme || 'glitch',
          createdAt: new Date().toISOString(),
          source: body.source || 'manual',
          timesUsed: 0
        }
        all.push(invitation)
        return invitation
      })
    },
    update: async (id, body) => {
      assertSafeId(id, 'invitation id')
      return mutateInvitations((all) => {
        const existing = findInvitation(all, id)
        Object.assign(existing, body, { id, createdAt: existing.createdAt, timesUsed: existing.timesUsed })
        return existing
      })
    },
    remove: async (id) => {
      assertSafeId(id, 'invitation id')
      return mutateInvitations((all) => {
        all.splice(all.indexOf(findInvitation(all, id)), 1)
        return { success: true }
      })
    },
    use: async (id) => {
      assertSafeId(id, 'invitation id')
      return mutateInvitations((all) => {
        const existing = findInvitation(all, id)
        existing.timesUsed = (existing.timesUsed || 0) + 1
        return existing
      })
    },
    generate: async ({ theme: themeId = null, count = 3, prompt: extra = '' } = {}) => {
      const wanted = Math.min(Math.max(parseInt(count, 10) || 3, 1), 20)
      const theme = themeId ? await requireTheme(themeId) : null
      const examples = (await invitations.list()).slice(0, 10).map(({ text, theme: t }) => ({ text, theme: t }))
      const prompt = `Generate ${wanted} new invitation posts that invite players into a text-based MUD dungeon crawler.
${themeContext(theme)}
Existing invitations for reference (create NEW ones distinct from these):
${JSON.stringify([...examples, ...(theme?.invitations || [])].slice(0, 15), null, 2)}

Requirements:
- Each invitation is an object with a text string
- Mysterious and intriguing; end with a call to action such as "Reply 'yes' to enter"
- Under 280 characters; may use ASCII art or special characters
- Match the theme's atmosphere and tone
${extra ? `\nAdditional direction from the game master: ${extra}\n` : ''}
Return ONLY a valid JSON array of ${wanted} objects shaped {"text": "..."}, nothing else.`

      const generated = parseModelJson(await generate({ stage: 'library-invitations', prompt }), '[', ']')
      const texts = generated.map(entry => entry?.text).filter(text => typeof text === 'string' && text.trim())
      if (!texts.length) throw new HttpError(502, 'AI reply contained no usable invitations')

      return mutateInvitations((all, data) => {
        const added = texts.map((text, n) => ({
          id: `inv_${Date.now()}_${n}_${Math.random().toString(36).slice(2, 8)}`,
          text,
          theme: themeId || 'any',
          source: 'generated',
          timesUsed: 0,
          createdAt: new Date().toISOString()
        }))
        all.push(...added)
        data._meta = { ...data._meta, generationCount: (data._meta?.generationCount || 0) + added.length }
        return added
      })
    }
  }

  // ===== maps =====
  const readMapsIndex = () => readJson(dirs.mapsIndex, { _meta: {}, maps: [] })

  // Both path segments come from index/body data, so each is checked before use
  const mapFile = (theme, id) => path.join(dirs.mapsDir, assertSafeId(theme, 'map theme'), `${assertSafeId(id, 'map id')}.json`)

  const mutateMapsIndex = (fn) => updateJson(dirs.mapsIndex, { _meta: {}, maps: [] }, async (index) => {
    index.maps = index.maps || []
    const result = await fn(index.maps)
    index._meta = { ...index._meta, lastUpdated: new Date().toISOString() }
    return [index, result]
  })

  const findMapMeta = (index, id) => {
    assertSafeId(id, 'map id')
    const meta = index.maps.find(m => m.id === id)
    if (!meta) throw notFound('Map', id)
    return meta
  }

  const withLocationNames = (mapData, locations) => {
    for (const area of Object.values(mapData.level?.areas || {})) {
      if (typeof area.location === 'string' && has(locations, area.location)) area.locationName = locations[area.location].name
    }
    return mapData
  }

  // Index metadata wins over what the map file carries
  const mergeMeta = (mapData, meta) => ({
    ...mapData,
    id: meta.id,
    name: meta.name,
    theme: meta.theme,
    source: meta.source,
    seed: meta.seed,
    timesUsed: meta.timesUsed || 0,
    createdAt: meta.createdAt,
    tags: meta.tags || [],
    description: meta.description || '',
    notes: meta.notes || '',
    difficulty: meta.difficulty || { rating: 3, autoCalculated: true },
    stats: meta.stats || calculateStats(mapData)
  })

  const readMap = async (meta, locations) => {
    const mapData = await readJson(mapFile(meta.theme, meta.id))
    return mergeMeta(withLocationNames(mapData, locations), meta)
  }

  const enrichMap = async (mapData, themeId, seed) => {
    const [encounters, items, locations, clues] = await Promise.all(
      ['encounters', 'items', 'locations', 'clues'].map(readAssets))
    const theme = (await loadThemeMap())[themeId] || { id: themeId, name: themeId }
    const enricher = new AreaEnricher(theme, { encounters, items, locations, clues }, createSeededRNG(seed))
    const areas = mapData.level.areas
    for (const [areaId, area] of Object.entries(areas)) {
      const connectedAreas = Object.entries(area.connections || {})
        .filter(([, targetId]) => areas[targetId])
        .map(([direction, targetId]) => ({ direction, area: areas[targetId] }))
      enricher.enrichArea(area, {
        areaType: area.type,
        isStart: area.type === 'start',
        isBoss: area.type === 'boss',
        isTreasure: area.type === 'treasure',
        isExit: area.type === 'exit',
        areaNumber: parseInt(areaId.substring(1), 10),
        totalAreas: Object.keys(areas).length,
        connectedAreas
      })
    }
    return mapData
  }

  const maps = {
    // Lightweight metadata only
    index: async () => (await readMapsIndex()).maps || [],

    // Every map with full level data
    list: async () => {
      const [index, locations] = await Promise.all([readMapsIndex(), readAssets('locations')])
      return Promise.all((index.maps || []).map(meta => readMap(meta, locations)))
    },

    get: async (id) => {
      const [index, locations] = await Promise.all([readMapsIndex(), readAssets('locations')])
      return readMap(findMapMeta({ maps: index.maps || [] }, id), locations)
    },

    // Enrich with encounters/items/clues (unless it came from a template) and store
    save: async ({ mapData, source = 'manual', sourceGameId = null } = {}) => {
      if (!mapData?.level?.areas) throw new HttpError(400, 'mapData.level is required')
      const theme = assertSafeId(mapData.theme || mapData.metadata?.theme || 'terminal', 'map theme')
      const stamp = Date.now()
      const id = assertSafeId(mapData.id || `map_${theme}_${stamp}`, 'map id')
      const seed = mapData.metadata?.seed || mapData.level.seed || stamp

      const prepared = { ...mapData, theme }
      const enriched = mapData.metadata?.loadedFromTemplate ? prepared : await enrichMap(prepared, theme, seed)
      const stats = calculateStats(enriched)
      const difficulty = enriched.difficulty && !enriched.difficulty.autoCalculated
        ? enriched.difficulty
        : calculateDifficulty({ stats })

      const saved = {
        ...enriched,
        id,
        name: mapData.name || `${theme} Map ${stamp}`,
        description: mapData.description || '',
        notes: mapData.notes || '',
        tags: mapData.tags || [],
        source,
        sourceGameId,
        seed,
        stats,
        difficulty,
        createdAt: new Date().toISOString(),
        timesUsed: 0,
        averageRating: null
      }
      const file = mapFile(theme, id)

      return mutateMapsIndex(async (all) => {
        if (all.some(m => m.id === id)) throw new HttpError(409, `Map ${id} already exists`)
        await writeJsonAtomic(file, saved)
        const { level, ...meta } = saved
        all.push({ ...meta, filepath: `${theme}/${id}.json` })
        return saved
      })
    },

    // Edit metadata (name, tags, notes, difficulty...); id, theme and counters are preserved
    update: (id, updates) => mutateMapsIndex(async (all) => {
      const meta = findMapMeta({ maps: all }, id)
      const file = mapFile(meta.theme, id)
      const current = await readJson(file)
      const next = {
        ...current,
        ...updates,
        id,
        theme: meta.theme,
        createdAt: current.createdAt,
        timesUsed: current.timesUsed
      }
      await writeJsonAtomic(file, next)
      Object.assign(meta, {
        name: next.name,
        tags: next.tags || [],
        difficulty: next.difficulty,
        stats: next.stats,
        description: next.description || '',
        notes: next.notes || ''
      })
      return next
    }),

    remove: (id) => mutateMapsIndex(async (all) => {
      const meta = findMapMeta({ maps: all }, id)
      await fsp.unlink(mapFile(meta.theme, id))
      all.splice(all.indexOf(meta), 1)
      return { success: true }
    }),

    // Count one more game started from this map
    use: (id) => mutateMapsIndex(async (all) => {
      const meta = findMapMeta({ maps: all }, id)
      const file = mapFile(meta.theme, id)
      const current = await readJson(file)
      current.timesUsed = (current.timesUsed || 0) + 1
      await writeJsonAtomic(file, current)
      meta.timesUsed = current.timesUsed
      return current
    }),

    // Places library encounters, items and clues in the rooms of a generated map (seeded, in place)
    enrich: (mapData, themeId, seed) => enrichMap(mapData, themeId, seed),

    // Procedural generation: returns the raw level and the library-ready gameMap (not saved)
    generate: async ({ theme: themeId, seed, templateId, size, config = {} } = {}) => {
      if (!themeId) throw new HttpError(400, 'theme is required')
      const theme = await requireTheme(themeId)
      const layoutTemplate = templateId || config.layoutTemplate
      if (layoutTemplate) await templates.get(layoutTemplate)

      const mapSeed = seed === undefined || seed === null || seed === '' ? Date.now() : Number(seed)
      if (!Number.isInteger(mapSeed)) throw new HttpError(400, 'seed must be an integer')

      const sizeName = size || config.gridSize
      const gridSize = Object.hasOwn(GRID_SIZES, sizeName) ? GRID_SIZES[sizeName] : GRID_SIZES.medium
      const areaCount = clampInt(config.roomCount, MAP_LIMITS.roomCount)
      const floors = clampInt(config.floors, MAP_LIMITS.floors)
      if (floors > 1 && areaCount < floors * 3) {
        throw new HttpError(400, `Multi-floor maps need at least ${floors * 3} rooms (3 per floor x ${floors} floors). Got ${areaCount} rooms.`)
      }
      const difficulty = clampInt(config.difficulty, MAP_LIMITS.difficulty)

      const params = {
        gridSize,
        placementStrategy: layoutTemplate ? 'template' : (config.placementStrategy || 'organic'),
        layoutTemplate,
        areaConfig: { count: areaCount, minSize: 4, maxSize: 8, padding: 1 },
        corridorConfig: {
          loops: clampInt(config.loops, MAP_LIMITS.loops),
          secretChance: clampInt(config.secretChance, MAP_LIMITS.secretChance) / 100,
          meanderChance: 0.3
        },
        floorConfig: floors > 1
          ? { floors, verticalConnectionChance: clampInt(config.verticalConnectionChance, MAP_LIMITS.verticalConnectionChance) / 100 }
          : null
      }

      const level = new MapGenerator(theme, mapSeed, params, { templatesFile: dirs.templatesFile }).generateWithRetries()
      const gameMap = GamePipelineAdapter.toGameMap(level, { ...theme, id: themeId })
      if (difficulty) gameMap.difficulty = { rating: difficulty, autoCalculated: false }
      return { level, gameMap, theme: themeId, seed: mapSeed }
    }
  }

  return { list, keyed, get, create, update, remove, generateEntries, themes, maps, templates, invitations }
}

module.exports = { createContentService, calculateStats, calculateDifficulty, KINDS }
