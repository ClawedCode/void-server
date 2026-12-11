// client/public/manifest.webmanifest: install metadata. Colours follow the default theme's tokens and
// every icon it names ships in client/public.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const client = path.join(__dirname, '../../client')
const manifest = JSON.parse(fs.readFileSync(path.join(client, 'public/manifest.webmanifest'), 'utf8'))
const html = fs.readFileSync(path.join(client, 'index.html'), 'utf8')

test('manifest basics', () => {
  assert.equal(manifest.name, 'void-server')
  assert.ok(manifest.short_name)
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.start_url, '/')
})

test('manifest colours come from the default theme', async () => {
  const { themes, DEFAULT_THEME } = await import('../../client/src/theme/themes.js')
  const theme = themes[DEFAULT_THEME]
  assert.equal(manifest.background_color, theme.background)
  assert.equal(manifest.theme_color, theme.surfaceSolid)
  assert.match(html, new RegExp(`<meta name="theme-color" content="${theme.surfaceSolid}"`))
})

test('icons: 192, 512 and maskable PNGs exist and are linked', () => {
  const sizes = manifest.icons.map(i => i.sizes)
  assert.ok(sizes.includes('192x192'))
  assert.ok(sizes.includes('512x512'))
  assert.ok(manifest.icons.some(i => i.purpose === 'maskable'))
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(client, 'public', icon.src)), icon.src)
  }
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"/)
  const apple = html.match(/<link rel="apple-touch-icon" href="([^"]+)"/)
  assert.ok(apple, 'apple-touch-icon linked')
  assert.ok(fs.existsSync(path.join(client, 'public', apple[1])))
})

test('no service worker caches the API', () => {
  const sw = path.join(client, 'public/sw.js')
  if (fs.existsSync(sw)) assert.doesNotMatch(fs.readFileSync(sw, 'utf8'), /caches\.open/)
  assert.doesNotMatch(html, /serviceWorker\.register/)
})
