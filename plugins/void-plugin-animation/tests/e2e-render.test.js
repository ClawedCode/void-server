// End to end through the real renderer: each shipped skill's example (default params) renders a PNG
// still that is neither black nor blank, and an imported draw(t) sketch renders too. With ffmpeg
// installed, each skill also renders a short video that passes the quality gates (score >= 70,
// flash-safe). Skipped cleanly without Chromium; the video part is skipped without ffmpeg.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { findChrome } = require('../../../server/services/chrome-finder')
const ffmpeg = require('../../../server/services/ffmpeg-service')
const quality = require('../../../server/lib/media-quality')
const { createMediaRenderService } = require('../../../server/services/media-render-service')
const { createHarnessRunner, createMediaBrowser } = require('../../../server/lib/media-render/runner')
const { loadAssetLibrary } = require('../server/assets')
const { loadSkills } = require('../server/skills')
const { composeCode } = require('../server/compose')
const { resolveParams } = require('../server/variation')
const { importHtml } = require('../server/html-import')

const chromiumAvailable = !!findChrome()
const library = loadAssetLibrary()
const { skills } = loadSkills(undefined, { library })
let root = null
let browser = null
let service = null

const inputFor = (skill, extra) => {
  const types = Object.fromEntries(skill.params.map(p => [p.name, p.type]))
  const { code } = composeCode({ kind: skill.kind, code: skill.code, params: resolveParams(skill, {}), seed: 1, library, types })
  return { kind: skill.kind, code, width: 240, height: 135, fps: 15, seed: 1, ...extra }
}

const assertNotBlank = (png, label) => {
  const frame = quality.decodePng(png)
  const { issues } = quality.assessFrameSequence([frame], { requireMotion: false })
  const blank = issues.filter(i => i.code === 'black_screen' || i.code === 'blank_screen')
  assert.deepEqual(blank, [], `${label}: ${JSON.stringify(quality.analyzeFrame(frame))}`)
}

test.before(() => {
  if (!chromiumAvailable) return
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'animation-e2e-'))
  browser = createMediaBrowser()
  service = createMediaRenderService({
    dataDir: root,
    runner: createHarnessRunner({ browser, frameTimeoutMs: 15000, readyTimeoutMs: 30000 }),
    broadcast: () => {}
  })
})

test.after(async () => {
  if (browser) await browser.close()
  if (root) fs.rmSync(root, { recursive: true, force: true })
})

test('all four skills ship', () => assert.equal(skills.size, 4))

for (const id of ['shader-flow', 'risograph', 'watercolour', 'hand-drawn']) {
  test(`${id}: the example renders a still that is neither black nor blank`, async (t) => {
    if (!chromiumAvailable) return t.skip('Chromium is not installed')
    t.mock.method(console, 'log', () => {})
    const png = await service.still(inputFor(skills.get(id), { format: 'png', atSec: 1 }))
    assertNotBlank(png, id)
  })

  test(`${id}: a short video passes the quality gates`, async (t) => {
    if (!chromiumAvailable) return t.skip('Chromium is not installed')
    if (!(await ffmpeg.isFfmpegAvailable())) return t.skip('ffmpeg is not installed')
    t.mock.method(console, 'log', () => {})
    const { id: renderId } = await service.start(inputFor(skills.get(id), { format: 'mp4', durationSec: 2 }))
    await service.idle()
    const render = await service.get(renderId)
    assert.equal(render.status, 'done', render.error)
    assert.equal(render.flashSafe, true)
    assert.ok(render.quality.score.score >= 70, `${id} scored ${render.quality.score.score}: ${render.quality.score.issues.join('; ')}`)
  })
}

test('an imported draw(t) sketch renders through its prelude', async (t) => {
  if (!chromiumAvailable) return t.skip('Chromium is not installed')
  t.mock.method(console, 'log', () => {})
  const html = `<canvas id="art" width="200" height="100"></canvas><script>
const canvas = document.getElementById('art')
canvas.width = window.innerWidth
const g = canvas.getContext('2d')
function draw (t) {
  g.fillStyle = 'hsl(' + Math.round(t * 90) + ', 70%, 50%)'
  g.fillRect(0, 0, canvas.width, canvas.height)
  g.fillStyle = '#fff'
  g.fillRect(20 + t * 40, 30, 40, 40)
}
requestAnimationFrame(function loop (ms) { draw(ms); requestAnimationFrame(loop) })
</script>`
  const { code, width, height } = importHtml(html)
  const png = await service.still({ kind: 'canvas', code, width, height, fps: 15, format: 'png', atSec: 1 })
  const frame = quality.decodePng(png)
  assert.equal(frame.width, 200, 'the sketch cannot resize the render canvas')
  assertNotBlank(png, 'import')
})
