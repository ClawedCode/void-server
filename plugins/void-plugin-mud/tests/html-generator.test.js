const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { HttpError } = require('../server/lib/json-store')
const { createHtmlGenerator } = require('../server/services/html-generator')
const { createFixture, TINY_PNG } = require('./support/render-fixture')
require('./support/core-lib')

const IMG = '<img src=x onerror=alert(1)>'
const BREAKOUT = '"><script>alert(2)</script>'
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const quietLog = { info () {}, warn () {}, error () {} }

const assertNoRawPayload = (html) => {
  assert.ok(!html.includes('<img src=x'), 'raw <img> payload in card')
  assert.ok(!html.includes('onerror=alert(1)>'), 'raw onerror payload in card')
  assert.ok(!html.includes(BREAKOUT), 'raw attribute breakout in card')
  assert.ok(!html.includes('<script>alert'), 'raw <script> payload in card')
}

const generatorFor = (fx, render = { htmlToPng: async () => PNG_BYTES }) =>
  createHtmlGenerator({ repo: fx.repo, content: fx.content, players: fx.players, dirs: fx.dirs, render, log: quietLog })

test('narration XSS payloads are escaped', async (t) => {
  const fx = await createFixture(t, { playerName: `Hero ${IMG}${BREAKOUT}` })
  await fx.repo.updateArea(fx.gameId, 'R2', { name: `Hall ${IMG}${BREAKOUT}` })
  await fx.saveTurn(1)
  await fx.saveTurn(2, {
    areaId: 'R2',
    action: `I shout ${IMG} and ${BREAKOUT}`,
    narration: `The wall reads ${IMG}\n[[${BREAKOUT}]] and **${IMG}**`,
    rolls: [{ type: `Player Attack ${IMG}`, dice: `1d20${BREAKOUT}`, rolls: [12], result: 12, success: true }],
    stateChanges: {
      hpChange: 0,
      xpGained: 5,
      itemsGained: [{ id: 'mystery', name: `Orb ${IMG}`, description: BREAKOUT, type: 'treasure' }],
      itemsUsed: []
    },
    discoveryState: { encounters: {}, items: {}, visited: ['R1', 'R2'] }
  })
  const html = await generatorFor(fx).turnHtml(fx.gameId, 2)

  assertNoRawPayload(html)
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'escaped payload is shown as text')
  assert.ok(html.includes('&quot;&gt;&lt;script&gt;alert(2)&lt;/script&gt;'))
  assert.ok(html.includes('Hero &lt;img'), 'hero (player) name is escaped')
  assert.ok(html.includes('Hall &lt;img'), 'area name is escaped')
  assert.ok(html.includes('Orb &lt;img'), 'item name is escaped')
})

test('markup applies after escaping', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1, { narration: 'A [[brass key]] glints. {{{SYSTEM <ONLINE>}}} **Run!**' })
  const html = await generatorFor(fx).turnHtml(fx.gameId, 1)
  assert.ok(html.includes('<span class="glow-base">brass key</span>'))
  assert.ok(html.includes('<span class="phosphor-glow">SYSTEM &lt;ONLINE&gt;</span>'))
  assert.ok(html.includes('<strong>Run!</strong>'))
})

test('item ids in [[...]] resolve to library item names', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1, { narration: 'You spot a [[rusty_sword]].' })
  const html = await generatorFor(fx).turnHtml(fx.gameId, 1)
  assert.ok(html.includes('<span class="glow-base">Rusty Sword</span>'))
})

test('no file:// in output and avatar embedded as data URI', async (t) => {
  const fx = await createFixture(t)
  await fx.players.setAvatar('adventurer', { dataBase64: TINY_PNG, mimeType: 'image/png' })
  await fx.saveTurn(1)
  const html = await generatorFor(fx).turnHtml(fx.gameId, 1)
  assert.ok(!html.includes('file://'))
  assert.ok(html.includes(`<img src="data:image/png;base64,${TINY_PNG}"`), 'avatar data URI')
})

test('cards are self-contained: no external URLs, theme css and animation inlined', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  const html = await generatorFor(fx).turnHtml(fx.gameId, 1)
  assert.ok(!/(src|href)="(?!data:)/.test(html), 'only data: URLs are referenced')
  assert.ok(html.includes('/* Theme: terminal */'))
  assert.ok(html.includes('<canvas id="theme-animation"'))
  assert.ok(html.includes('MudAnimation'), 'shared animation helpers inlined')
})

test('theme without css falls back to shared', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  await fx.repo.updateMetadata(fx.gameId, m => ({ ...m, theme: 'void' }))
  const html = await generatorFor(fx).turnHtml(fx.gameId, 1)
  const shared = fs.readFileSync(path.join(fx.dirs.themeCssDir, 'shared.css'), 'utf8')
  assert.ok(html.includes(shared.split('\n').find(line => line.includes('--mud-bg'))))
  assert.ok(!html.includes('/* Theme:'), 'no theme css appended')
  assert.ok(html.includes('class="template-void"'))
})

test('an unsafe animation script name is ignored', async (t) => {
  const fx = await createFixture(t)
  const terminal = await fx.content.themes.get('terminal')
  await fx.content.themes.update('terminal', { ...terminal, animation: { ...terminal.animation, script: '../../players/adventurer.json' } })
  await fx.saveTurn(1)
  const html = await generatorFor(fx).turnHtml(fx.gameId, 1)
  assert.ok(!html.includes('<canvas'))
  assert.ok(!html.includes('personaPrompt'))
})

test('final turn uses the summary layout without deposit or treasure sections', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  await fx.saveTurn(2, { areaId: 'R7', stateChanges: { hpChange: 0, xpGained: 0, itemsGained: [], itemsUsed: [], adventureComplete: true } },
    { outcome: 'victory', stopReason: 'Adventure complete - Victory!', summary: `You won. ${IMG}` })
  const generator = generatorFor(fx)

  const final = await generator.turnHtml(fx.gameId, 2)
  assert.ok(final.includes('adventure-summary'))
  assert.ok(final.includes('ADVENTURE COMPLETE'))
  assert.ok(final.includes('You won. &lt;img'), 'adventure summary shown, escaped')
  assertNoRawPayload(final)
  assert.ok(!/deposit|treasure reward|token reward|txid/i.test(final))

  const opening = await generator.turnHtml(fx.gameId, 1)
  assert.ok(!opening.includes('adventure-summary'), 'earlier turns keep the turn layout')
  assert.ok(opening.includes('mud-actions'))
})

test('death ending uses the summary layout without a summary text', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  const dead = { ...structuredClone(fx.hero), hp: { current: 0, max: fx.hero.hp.max } }
  await fx.saveTurn(2, { heroStateAfter: dead }, { outcome: 'death', stopReason: 'Hero died', summary: null })
  const html = await generatorFor(fx).turnHtml(fx.gameId, 2)
  assert.ok(html.includes('adventure-summary'))
  assert.ok(html.includes('ADVENTURE OVER'))
  assert.ok(!html.includes('mud-adventure-summary'))
})

test('turnHtml rejects a missing turn with 404', async (t) => {
  const fx = await createFixture(t)
  await assert.rejects(generatorFor(fx).turnHtml(fx.gameId, 3), { status: 404 })
})

test('saveTurn writes html and png and passes the theme screenshot delay', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  const calls = []
  const generator = generatorFor(fx, { htmlToPng: async (html, options) => { calls.push(options); return PNG_BYTES } })
  const result = await generator.saveTurn(fx.gameId, 1)
  assert.equal(result.renderError, undefined)
  assert.ok(fs.readFileSync(result.htmlPath, 'utf8').startsWith('<!DOCTYPE html>'))
  assert.deepEqual(fs.readFileSync(result.pngPath), PNG_BYTES)
  assert.equal(path.dirname(result.htmlPath), path.join(fx.repo.gameDir(fx.gameId), 'renders'))
  assert.deepEqual(calls, [{ width: 1080, height: 1350, delayMs: 6000 }])
})

test('render failure keeps html and reports the error', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  const ok = await generatorFor(fx).saveTurn(fx.gameId, 1)
  assert.ok(fs.existsSync(ok.pngPath))

  const failing = generatorFor(fx, { htmlToPng: async () => { throw new HttpError(503, 'Renderer unavailable: no chromium') } })
  const result = await failing.saveTurn(fx.gameId, 1)
  assert.ok(fs.existsSync(result.htmlPath))
  assert.equal(result.pngPath, null)
  assert.equal(result.renderError, 'Renderer unavailable: no chromium')
  assert.ok(!fs.existsSync(ok.pngPath), 'a stale png from an earlier render is removed')

  const missing = await createHtmlGenerator({ repo: fx.repo, content: fx.content, players: fx.players, dirs: fx.dirs, log: quietLog })
    .saveTurn(fx.gameId, 1)
  assert.equal(missing.pngPath, null)
  assert.match(missing.renderError, /^Renderer unavailable/)
})

test('saveAll renders every turn and stops trying png once the renderer is unavailable', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  await fx.saveTurn(2)
  await fx.saveTurn(3)
  let attempts = 0
  const generator = generatorFor(fx, { htmlToPng: async () => { attempts++; throw new HttpError(503, 'Renderer unavailable: down') } })
  const result = await generator.saveAll(fx.gameId)
  assert.equal(result.count, 3)
  assert.deepEqual(result.turns.map(r => [r.turn, r.png]), [[1, false], [2, false], [3, false]])
  assert.equal(result.renderError, 'Renderer unavailable: down')
  assert.equal(attempts, 1)
  for (const n of [1, 2, 3]) assert.ok(fs.existsSync(path.join(fx.repo.gameDir(fx.gameId), 'renders', `turn-${n}.html`)))
})

test('render errors from core keep their message and status', async (t) => {
  const fx = await createFixture(t)
  await fx.saveTurn(1)
  const failWith = (status, message) => generatorFor(fx, {
    htmlToPng: async () => { throw Object.assign(new Error(message), { status }) }
  })

  const unavailable = await failWith(503, 'Renderer unavailable: x').saveTurn(fx.gameId, 1)
  assert.equal(unavailable.renderError, 'Renderer unavailable: x')

  await assert.rejects(failWith(400, 'bad html').readPng(fx.gameId, 1), { status: 400, message: 'bad html' })

  const crashed = await generatorFor(fx, { htmlToPng: async () => { throw new Error('browser crashed\nstack') } }).saveTurn(fx.gameId, 1)
  assert.equal(crashed.renderError, 'Renderer unavailable: browser crashed')
})
