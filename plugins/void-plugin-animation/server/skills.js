// Content-skill registry: skills/<id>/skill.json (schema below), SKILL.md (technique guidance shown in
// the UI) and an example file. Every skill is validated at load; one with problems is skipped and
// listed with all of them in `invalid`, so a bad skill never stops the plugin.
//
// SKILL.md may end with a "## Checklist" bullet list: what the visual review checks a render against.
//
// skill.json: { id, name, kind: glsl|canvas|three, version: "x.y.z", description, tags: [],
//   params: [{ name, type: float|int, min, max, default, role?: speed|density|size, label?, step? }],
//   assets: ["id@N"], example: "example.glsl" }
const fs = require('fs')
const path = require('path')
const { expandUses } = require('./assets')

const SKILLS_DIR = path.join(__dirname, '..', 'skills')
const FIELDS = new Set(['id', 'name', 'kind', 'version', 'description', 'tags', 'params', 'assets', 'example'])
const PARAM_FIELDS = new Set(['name', 'type', 'min', 'max', 'default', 'role', 'label', 'step'])
const KINDS = ['glsl', 'canvas', 'three']
const TYPES = ['float', 'int']
const ROLES = ['speed', 'density', 'size']
const LANG = { glsl: 'glsl', canvas: 'js', three: 'js' }
const EXTENSION = { glsl: '.glsl', js: '.js' }
const ID = /^[a-z][a-z0-9-]{1,39}$/
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/
// Names the composed code defines itself, and GLSL words a const cannot take
const RESERVED = new Set(['PARAMS', 'SEED', 'render', 'setup', 'main', 'mainImage', 'float', 'int', 'bool', 'vec2', 'vec3', 'vec4', 'const', 'uniform', 'in', 'out', 'inout', 'return', 'if', 'else', 'for', 'while', 'true', 'false'])
const MAX_PARAMS = 16
const MAX_DOC_BYTES = 64 * 1024
const MAX_CODE_BYTES = 200 * 1024

const MAX_CHECKLIST = 12
const MAX_CHECK_LENGTH = 200

// The bullet items under a "## Checklist" heading of SKILL.md (what the visual review checks), a
// continuation line joined to its item. -> [text]
const checklistOf = (doc) => {
  const items = []
  let inside = false
  for (const line of doc.split('\n')) {
    if (/^#{1,6}\s/.test(line)) {
      inside = /^##\s+checklist\s*$/i.test(line.trim())
      continue
    }
    if (!inside || !line.trim()) continue
    const bullet = line.match(/^\s*[-*]\s+(.*)$/)
    if (bullet) items.push(bullet[1].trim())
    else if (items.length) items[items.length - 1] += ` ${line.trim()}`
  }
  return items
}

// Runs fn -> { value } or { error }: the one place a thrown parse or expansion error becomes data
const attempt = (fn) => {
  try {
    return { value: fn() }
  } catch (error) {
    return { error }
  }
}

const isString = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)

const checkParam = (param, index, seen, errors) => {
  const at = `params[${index}]`
  if (!param || typeof param !== 'object' || Array.isArray(param)) return errors.push(`${at} must be an object`)
  const unknown = Object.keys(param).filter(k => !PARAM_FIELDS.has(k))
  if (unknown.length) errors.push(`${at}: Unknown field(s): ${unknown.join(', ')}`)
  const { name, type, min, max, role, label, step } = param
  if (typeof name !== 'string' || !PARAM_NAME.test(name)) errors.push(`${at}: name must be an identifier (letters, digits, _; at most 32)`)
  else if (RESERVED.has(name)) errors.push(`${at}: ${name} is reserved`)
  else if (seen.has(name)) errors.push(`duplicate param ${name}`)
  seen.add(name)
  if (!TYPES.includes(type)) errors.push(`${at}: type must be one of ${TYPES.join(', ')}`)
  if (!isNumber(min) || !isNumber(max)) errors.push(`${at}: min and max must be numbers`)
  else if (min >= max) errors.push(`${at}: min must be below max`)
  if (type === 'int' && (!Number.isInteger(min) || !Number.isInteger(max) || !Number.isInteger(param.default))) {
    errors.push(`${at}: an int param's min, max and default must be integers`)
  }
  if (!isNumber(param.default)) errors.push(`${at}: default must be a number`)
  else if (isNumber(min) && isNumber(max) && (param.default < min || param.default > max)) errors.push(`${at}: default must be within min and max`)
  if (role !== undefined && !ROLES.includes(role)) errors.push(`${at}: role must be one of ${ROLES.join(', ')}`)
  if (label !== undefined && !isString(label, 40)) errors.push(`${at}: label must be 1-40 characters`)
  if (step !== undefined && !(isNumber(step) && step > 0)) errors.push(`${at}: step must be a positive number`)
}

const normaliseParam = (p) => ({ name: p.name, type: p.type, min: p.min, max: p.max, default: p.default, role: p.role || null, label: p.label || p.name, step: p.step ?? null })

// Validates one parsed skill.json for directory `dir` (its folder name). -> [error]
const checkSkillJson = (json, dirName, { library }) => {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return ['skill.json must hold a JSON object']
  const errors = []
  const unknown = Object.keys(json).filter(k => !FIELDS.has(k))
  if (unknown.length) errors.push(`Unknown field(s): ${unknown.join(', ')}`)
  if (typeof json.id !== 'string' || !ID.test(json.id)) errors.push('id must be lower-case letters, digits and -, 2-40 characters')
  if (json.id !== dirName) errors.push(`id must equal the folder name (${dirName})`)
  if (!isString(json.name, 60)) errors.push('name must be 1-60 characters')
  if (!KINDS.includes(json.kind)) errors.push(`kind must be one of ${KINDS.join(', ')}`)
  if (typeof json.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(json.version)) errors.push('version must look like 1.0.0')
  if (!isString(json.description, 300)) errors.push('description must be 1-300 characters')
  if (!Array.isArray(json.tags) || json.tags.length > 10 || !json.tags.every(tag => typeof tag === 'string' && /^[a-z0-9-]{1,24}$/.test(tag))) {
    errors.push('tags must be at most 10 lower-case words (letters, digits, -)')
  }
  if (!Array.isArray(json.params) || json.params.length > MAX_PARAMS) errors.push(`params must be a list of at most ${MAX_PARAMS}`)
  else {
    const seen = new Set()
    json.params.forEach((param, i) => checkParam(param, i, seen, errors))
  }
  const lang = LANG[json.kind]
  if (!Array.isArray(json.assets) || !json.assets.every(ref => typeof ref === 'string')) errors.push('assets must be a list of "id@N" strings')
  else {
    for (const ref of json.assets) {
      const asset = library.assets.get(ref)
      if (!asset) errors.push(`assets: unknown asset ${ref}`)
      else if (lang && asset.lang !== lang) errors.push(`assets: ${ref} is ${asset.lang === 'glsl' ? 'GLSL' : 'JavaScript'}, not usable in ${json.kind} code`)
    }
  }
  if (typeof json.example !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(json.example) || json.example.startsWith('.') ||
      (lang && !json.example.endsWith(EXTENSION[lang]))) {
    errors.push(`example must be a file name in the skill folder ending in ${lang ? EXTENSION[lang] : '.glsl or .js'}`)
  }
  return errors
}

// One skill folder -> { skill } or { errors }
const readSkill = (root, dirName, { library }) => {
  const dir = path.join(root, dirName)
  const jsonFile = path.join(dir, 'skill.json')
  if (!fs.existsSync(jsonFile)) return { errors: ['skill.json is missing'] }
  const parsed = attempt(() => JSON.parse(fs.readFileSync(jsonFile, 'utf8')))
  if (parsed.error) return { errors: [`skill.json is not valid JSON: ${parsed.error.message}`] }
  return checkSkill(parsed.value, dir, dirName, { library })
}

const checkSkill = (parsed, dir, dirName, { library }) => {
  const errors = checkSkillJson(parsed, dirName, { library })
  const docFile = path.join(dir, 'SKILL.md')
  const doc = fs.existsSync(docFile) ? fs.readFileSync(docFile, 'utf8') : null
  if (!doc || !doc.trim()) errors.push('SKILL.md is missing or empty')
  else if (Buffer.byteLength(doc) > MAX_DOC_BYTES) errors.push(`SKILL.md must be at most ${MAX_DOC_BYTES / 1024} KB`)
  const checklist = doc ? checklistOf(doc) : []
  if (checklist.length > MAX_CHECKLIST) errors.push(`SKILL.md checklist must have at most ${MAX_CHECKLIST} items`)
  if (checklist.some(item => item.length > MAX_CHECK_LENGTH)) errors.push(`SKILL.md checklist items must be at most ${MAX_CHECK_LENGTH} characters`)
  const exampleFile = typeof parsed?.example === 'string' && /^[A-Za-z0-9_.-]+$/.test(parsed.example) ? path.join(dir, parsed.example) : null
  const code = exampleFile && fs.existsSync(exampleFile) ? fs.readFileSync(exampleFile, 'utf8') : null
  if (exampleFile && code === null) errors.push(`example file ${parsed.example} is missing`)
  if (code !== null && Buffer.byteLength(code) > MAX_CODE_BYTES) errors.push(`example must be at most ${MAX_CODE_BYTES / 1024} KB`)
  if (code !== null && LANG[parsed.kind] && Array.isArray(parsed.assets)) {
    const expanded = attempt(() => expandUses(code, { library, lang: LANG[parsed.kind] }))
    if (expanded.error) errors.push(`example: ${expanded.error.message}`)
    else expanded.value.used.filter(ref => !parsed.assets.includes(ref)).forEach(ref => errors.push(`example uses ${ref} without listing it in assets`))
  }
  if (errors.length) return { errors }
  return {
    skill: {
      id: parsed.id,
      name: parsed.name.trim(),
      kind: parsed.kind,
      lang: LANG[parsed.kind],
      version: parsed.version,
      description: parsed.description.trim(),
      tags: parsed.tags,
      params: parsed.params.map(normaliseParam),
      assets: parsed.assets,
      example: parsed.example,
      checklist,
      doc,
      code
    }
  }
}

// -> { skills: Map<id, skill>, invalid: [{ dir, errors }] }
const loadSkills = (root = SKILLS_DIR, { library }) => {
  const skills = new Map()
  const invalid = []
  const dirs = fs.existsSync(root)
    ? fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name).sort()
    : []
  for (const dirName of dirs) {
    const { skill, errors } = readSkill(root, dirName, { library })
    if (skill) skills.set(skill.id, skill)
    else invalid.push({ dir: dirName, errors })
  }
  return { skills, invalid }
}

module.exports = { loadSkills, LANG }
