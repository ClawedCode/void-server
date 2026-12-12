// The owner's plugin settings (data/void-plugin-blender/settings.json, 0600): the path of the Blender
// program, when it is not found on its own. It must be the absolute path of an existing executable file
// (checked when saved and again before each use); null clears it.
const { bad } = require('./errors')
const { checkBlenderPath } = require('./blender')

const DEFAULTS = Object.freeze({ blenderPath: null })

function createSettings ({ file, lib }) {
  const get = async () => {
    const stored = await lib.readJson(file, {})
    return { blenderPath: typeof stored.blenderPath === 'string' ? stored.blenderPath : DEFAULTS.blenderPath }
  }

  const update = async (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('The request body must be a JSON object')
    const unknown = Object.keys(input).filter(key => !Object.hasOwn(DEFAULTS, key))
    if (unknown.length) throw bad(`Unknown setting: ${unknown.join(', ')}`)
    const next = { ...(await get()) }
    if (Object.hasOwn(input, 'blenderPath')) next.blenderPath = checkBlenderPath(input.blenderPath)
    await lib.writeJsonAtomic(file, next, { mode: 0o600 })
    return next
  }

  return { get, update }
}

module.exports = { createSettings }
