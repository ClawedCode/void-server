// Seeded variation profiles. deriveParams(skill, { seed, profile }) picks a value for every param from
// a PRNG seeded by the skill id, the profile and the seed, so the same three always give the same
// params. A profile narrows the range of params whose role it names (as fractions of min..max);
// params without a role, or a role the profile leaves alone, use their whole range.
const crypto = require('crypto')
const { bad } = require('./errors')

const PROFILES = Object.freeze({
  balanced: {},
  calm: { speed: [0, 0.3], density: [0.15, 0.55] },
  lively: { speed: [0.65, 1], density: [0.4, 0.85] },
  dense: { density: [0.7, 1], size: [0, 0.4] },
  sparse: { density: [0, 0.3], size: [0.6, 1] }
})
const DEFAULT_PROFILE = 'balanced'
const MAX_SEED = 2 ** 32 - 1

// mulberry32 seeded from sha256(skill id, profile, seed)
const createRandom = (key) => {
  let state = crypto.createHash('sha256').update(key).digest().readUInt32LE(0)
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const assertSeed = (seed) => {
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) throw bad(`seed must be an integer from 0 to ${MAX_SEED}`)
  return seed
}

const assertProfile = (profile = DEFAULT_PROFILE) => {
  if (typeof profile !== 'string' || !Object.hasOwn(PROFILES, profile)) throw bad(`profile must be one of ${Object.keys(PROFILES).join(', ')}`)
  return profile
}

// A value inside the param's bounds: integers for int params, on the step grid when there is one
const snap = (param, value) => {
  const stepped = param.type === 'int'
    ? Math.round(value)
    : param.step ? param.min + Math.round((value - param.min) / param.step) * param.step : value
  const clamped = Math.min(param.max, Math.max(param.min, stepped))
  return param.type === 'int' ? clamped : Number(clamped.toFixed(4))
}

// -> { [param name]: value }
const deriveParams = (skill, { seed, profile } = {}) => {
  assertSeed(seed)
  const bias = PROFILES[assertProfile(profile)]
  const random = createRandom(`${skill.id}\n${profile || DEFAULT_PROFILE}\n${seed}`)
  return Object.fromEntries(skill.params.map((param) => {
    const [lo, hi] = (param.role && bias[param.role]) || [0, 1]
    const fraction = lo + (hi - lo) * random()
    return [param.name, snap(param, param.min + (param.max - param.min) * fraction)]
  }))
}

// Explicit values (all optional) checked against the skill; missing ones take their default
const resolveParams = (skill, given = {}) => {
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw bad('params must be an object')
  const known = new Set(skill.params.map(p => p.name))
  const unknown = Object.keys(given).filter(name => !known.has(name))
  if (unknown.length) throw bad(`Unknown param(s) for ${skill.id}: ${unknown.join(', ')}`)
  return Object.fromEntries(skill.params.map((param) => {
    if (!Object.hasOwn(given, param.name)) return [param.name, param.default]
    const value = given[param.name]
    if (typeof value !== 'number' || !Number.isFinite(value)) throw bad(`${param.name} must be a number`)
    if (param.type === 'int' && !Number.isInteger(value)) throw bad(`${param.name} must be an integer`)
    if (value < param.min || value > param.max) throw bad(`${param.name} must be from ${param.min} to ${param.max}`)
    return [param.name, value]
  }))
}

module.exports = { deriveParams, resolveParams, assertSeed, assertProfile, PROFILES, DEFAULT_PROFILE }
