// Turns skill (or imported) code plus params and a seed into the code the renderer runs:
//   canvas / three: "const PARAMS = Object.freeze({...})" on the first line, then the code;
//   glsl: "const float <name> = <value>;" (const int for int params) and "const float SEED", after
//   any #version line, then the code.
// "// @use id@N" lines are expanded (assets.js). mapLine(n) maps a line of the composed code (as the
// renderer reports it) back to { origin: 'code' | 'id@N' | 'generated', line }.
const { expandUses } = require('./assets')
const { LANG } = require('./skills')

// GLSL float literal: always with a decimal point
const glslFloat = (value) => (Number.isInteger(value) ? `${value}.0` : String(value))

const composeCode = ({ kind, code, params = {}, seed, library, types = {} }) => {
  const lang = LANG[kind]
  const expanded = expandUses(code, { library, lang })
  const body = expanded.code.split('\n')
  const map = [...expanded.lineMap]
  const generated = { origin: 'generated', line: null }
  let lines
  if (lang === 'js') {
    lines = [`const PARAMS = Object.freeze(${JSON.stringify(params)})`, ...body]
    map.unshift(generated)
  } else {
    const versionIndex = body.findIndex(line => line.trim() !== '')
    const keepFirst = versionIndex >= 0 && /^\s*#version\b/.test(body[versionIndex]) ? versionIndex + 1 : 0
    const consts = [
      ...Object.entries(params).map(([name, value]) =>
        types[name] === 'int' ? `const int ${name} = ${value};` : `const float ${name} = ${glslFloat(value)};`),
      `const float SEED = ${glslFloat(seed % 65536)};`
    ]
    lines = [...body.slice(0, keepFirst), ...consts, ...body.slice(keepFirst)]
    map.splice(keepFirst, 0, ...consts.map(() => generated))
  }
  const mapLine = (line) => (Number.isInteger(line) && line >= 1 && line <= map.length ? map[line - 1] : { origin: null, line: null })
  return { code: lines.join('\n'), used: expanded.used, mapLine }
}

module.exports = { composeCode }
