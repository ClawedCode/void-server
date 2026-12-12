// The owner's plugin settings (data/void-plugin-vocals/settings.json, 0600): the piper voice model path.
// A model path must be absolute, end in .onnx and name an existing file; null clears it.
const fs = require('fs')
const path = require('path')
const { bad } = require('./errors')

const DEFAULTS = Object.freeze({ piperModel: null })
const CONTROL = /[\u0000-\u001f\u007f]/ // eslint-disable-line no-control-regex

const checkModel = (value) => {
  if (value === null || value === '') return null
  if (typeof value !== 'string' || value.length > 1024 || CONTROL.test(value) || !path.isAbsolute(value) || !value.endsWith('.onnx')) {
    throw bad('piperModel must be the absolute path of a piper voice model (.onnx), or null')
  }
  if (!fs.statSync(value, { throwIfNoEntry: false })?.isFile()) throw bad('piperModel: no model file at that path')
  return value
}

function createSettings ({ file, lib }) {
  const get = async () => {
    const stored = await lib.readJson(file, {})
    return { piperModel: typeof stored.piperModel === 'string' ? stored.piperModel : DEFAULTS.piperModel }
  }

  const update = async (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('The request body must be a JSON object')
    const unknown = Object.keys(input).filter(key => !Object.hasOwn(DEFAULTS, key))
    if (unknown.length) throw bad(`Unknown setting: ${unknown.join(', ')}`)
    const next = { ...(await get()) }
    if (Object.hasOwn(input, 'piperModel')) next.piperModel = checkModel(input.piperModel)
    await lib.writeJsonAtomic(file, next, { mode: 0o600 })
    return next
  }

  return { get, update }
}

module.exports = { createSettings }
