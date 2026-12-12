// The scenes and their parameters, from blender/schema.json: the one file both this validator and the
// studio script's Python validator (blender/validate.py) read, so the two check the same types, ranges and
// allowed values. A request becomes a job only through validateJob, which builds a fresh object holding
// exactly the scene's parameters (defaults filled in); anything unknown, mistyped or out of range is a 400.
const SCHEMA = require('../blender/schema.json')
const { bad } = require('./errors')

const COLOR = /^#[0-9a-fA-F]{6}$/
const PRINTABLE = /^[\x20-\x7e]+$/
const JOB_KEYS = ['version', 'scene', 'params']
const REQUEST_KEYS = ['scene', 'params']

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)

const checkValue = (name, spec, value) => {
  switch (spec.type) {
    case 'enum':
      if (typeof value !== 'string' || !spec.values.includes(value)) throw bad(`${name} must be one of ${spec.values.join(', ')}`)
      return value
    case 'bool':
      if (typeof value !== 'boolean') throw bad(`${name} must be true or false`)
      return value
    case 'int':
    case 'number':
      if (!isNumber(value)) throw bad(`${name} must be a number`)
      if (spec.type === 'int' && !Number.isInteger(value)) throw bad(`${name} must be a whole number`)
      if (value < spec.min || value > spec.max) throw bad(`${name} must be between ${spec.min} and ${spec.max}`)
      return value
    case 'color':
      if (typeof value !== 'string' || !COLOR.test(value)) throw bad(`${name} must be a colour like #a1b2c3`)
      return value.toLowerCase()
    case 'text':
      if (typeof value !== 'string' || !PRINTABLE.test(value) || !value.trim()) throw bad(`${name} must be printable ASCII text that is not blank`)
      if (value.length > spec.maxLength) throw bad(`${name} must be at most ${spec.maxLength} characters`)
      return value
    default:
      throw new Error(`schema.json: unknown type ${spec.type} for ${name}`)
  }
}

const frameCount = ({ fps, durationSec }) => Math.max(1, Math.round(fps * durationSec))

const specsFor = (scene) => ({ ...SCHEMA.common, ...SCHEMA.scenes[scene].params })

const validateParams = (scene, params) => {
  if (!isPlainObject(params)) throw bad('params must be an object')
  const specs = specsFor(scene)
  const unknown = Object.keys(params).filter(key => !Object.hasOwn(specs, key))
  if (unknown.length) throw bad(`Unknown parameter: ${unknown.sort().join(', ')}`)
  const clean = {}
  for (const [name, spec] of Object.entries(specs)) {
    clean[name] = Object.hasOwn(params, name) ? checkValue(name, spec, params[name]) : spec.default
  }
  if (clean.width * clean.height > SCHEMA.limits.maxPixels) throw bad(`width x height must be at most ${SCHEMA.limits.maxPixels} pixels`)
  if (clean.atSec > clean.durationSec) throw bad('atSec must not be after durationSec')
  return clean
}

// { version, scene, params } -> the same, validated, with every parameter of the scene
const validateJob = (job) => {
  if (!isPlainObject(job)) throw bad('The job must be a JSON object')
  const unknown = Object.keys(job).filter(key => !JOB_KEYS.includes(key))
  if (unknown.length) throw bad(`Unknown field: ${unknown.sort().join(', ')}`)
  if (job.version !== SCHEMA.version) throw bad(`version must be ${SCHEMA.version}`)
  const { scene } = job
  if (typeof scene !== 'string' || !Object.hasOwn(SCHEMA.scenes, scene)) throw bad(`scene must be one of ${Object.keys(SCHEMA.scenes).join(', ')}`)
  return { version: SCHEMA.version, scene, params: validateParams(scene, Object.hasOwn(job, 'params') ? job.params : {}) }
}

// The body of POST /renders ({ scene, params }) -> a validated job
const parseRenderRequest = (body) => {
  if (!isPlainObject(body)) throw bad('The request body must be a JSON object')
  const unknown = Object.keys(body).filter(key => !REQUEST_KEYS.includes(key))
  if (unknown.length) throw bad(`Unknown field: ${unknown.sort().join(', ')}`)
  return validateJob({ ...body, version: SCHEMA.version })
}

// What the page needs to draw the form
const publicScenes = () => ({ common: SCHEMA.common, scenes: SCHEMA.scenes, limits: SCHEMA.limits })

module.exports = { SCHEMA, validateJob, parseRenderRequest, frameCount, publicScenes }
