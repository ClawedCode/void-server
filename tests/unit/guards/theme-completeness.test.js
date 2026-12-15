// Guard: every theme sets every themed CSS variable, and every var(--x) the client uses without a
// fallback is declared somewhere (a theme, a stylesheet or an inline custom property).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '../../..')
const SOURCE_DIRS = ['client/src', 'plugins/void-plugin-mud/client', 'plugins/void-plugin-discord/client', 'plugins/void-plugin-finetune/client', 'plugins/void-plugin-animation/client', 'plugins/void-plugin-cards/client', 'plugins/void-plugin-vocals/client', 'plugins/void-plugin-livecode/client', 'plugins/void-plugin-devtools/client', 'plugins/void-plugin-blender/client', 'plugins/void-plugin-chat/client', 'plugins/void-plugin-knowledge/client', 'plugins/void-plugin-calendar/client'].map(d => path.join(ROOT, d))

const sourceFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name)
  if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'dist' ? [] : sourceFiles(full)
  return /\.(css|jsx?|tsx?)$/.test(entry.name) ? [full] : []
})

test('every theme defines every themed CSS variable', async () => {
  const { CSS_VARS, themes, DEFAULT_THEME } = await import('../../../client/src/theme/themes.js')
  assert.ok(themes[DEFAULT_THEME], 'default theme exists')
  for (const [name, theme] of Object.entries(themes)) {
    assert.ok(theme.name && theme.description, `${name}: name and description`)
    const missing = Object.keys(CSS_VARS).filter(key => typeof theme[key] !== 'string' || theme[key] === '')
    assert.deepEqual(missing, [], `${name} is missing ${missing.join(', ')}`)
  }
})

test('every CSS variable used without a fallback is declared', async () => {
  const { CSS_VARS } = await import('../../../client/src/theme/themes.js')
  const files = SOURCE_DIRS.filter(d => fs.existsSync(d)).flatMap(sourceFiles)
  const declared = new Set(Object.values(CSS_VARS))
  const used = new Map()
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8')
    // Declarations: `--x:` in stylesheets, and '--x' keys or setProperty('--x') in scripts
    for (const m of text.matchAll(/(?:^|[\s{;'"`])(--[a-z0-9-]+)\s*['"`]?\s*[:,)]/gm)) declared.add(m[1])
    for (const m of text.matchAll(/var\(\s*(--[a-z0-9-]+)\s*(,)?/g)) {
      if (!m[2] && !used.has(m[1])) used.set(m[1], path.relative(ROOT, file))
    }
  }
  const undeclared = [...used].filter(([name]) => !declared.has(name)).map(([name, file]) => `${name} (${file})`)
  assert.deepEqual(undeclared, [])
})
