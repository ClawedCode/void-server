// The audio render page, built as an HTML string and served to the sandboxed browser at HARNESS_URL by a
// page route (an https URL makes it a secure context, which AudioWorklet-based Tone nodes need). Tone.js
// comes from the local install as a data: script; the render config and the user code are inert JSON
// blocks; the page runtime lives inside one function scope so none of its names meet the user's globals.
const fs = require('fs')
const path = require('path')
const { createRandom } = require('../media-render/page-runtime')
const { scriptJson } = require('../media-render/harness')
const { installAudioSandbox, runAudioHarness } = require('./page-runtime')
const { WRAP_PREFIX, USER_FILE } = require('./validate')

const REPO_ROOT = path.join(__dirname, '../../..')
const HARNESS_URL = 'https://audio-render.invalid/'
const SEED = 1

// No network: nothing but inline and data: scripts, blob: for Tone's AudioWorklet modules, no workers
const CSP = "default-src 'none'; script-src 'unsafe-inline' data: blob:; connect-src blob:; worker-src 'none'; style-src 'unsafe-inline'; img-src data: blob:"

// The installed Tone.js UMD build (window.Tone) -> { version, source } | null
const loadToneSource = ({ roots = [REPO_ROOT, path.join(REPO_ROOT, 'client')] } = {}) => {
  const dir = roots.map(root => path.join(root, 'node_modules', 'tone')).find(d => fs.existsSync(path.join(d, 'build', 'Tone.js')))
  if (!dir) return null
  const source = fs.readFileSync(path.join(dir, 'build', 'Tone.js'), 'utf8').replace(/\n\/\/# sourceMappingURL=\S*\s*$/, '\n')
  const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  return { version, source }
}

let toneCache
const loadInstalledTone = () => {
  if (toneCache === undefined) toneCache = loadToneSource()
  return toneCache
}

// params: { code, durationSec, sampleRate, channels }; tone: loadToneSource() result
const buildAudioHarnessHtml = ({ code, durationSec, sampleRate, channels }, { tone }) => {
  const config = { durationSec, sampleRate, channels, seed: SEED, userFile: USER_FILE, wrapPrefix: WRAP_PREFIX }
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<script type="application/json" id="render-config">${scriptJson(config)}</script>
<script type="application/json" id="render-code">${scriptJson(code)}</script>
<script>
(() => {
${createRandom.toString()}
${installAudioSandbox.toString()}
installAudioSandbox(window, JSON.parse(document.getElementById('render-config').textContent).seed)
})()
</script>
<script src="data:text/javascript;base64,${Buffer.from(tone.source).toString('base64')}"></script>
</head><body>
<script>
(() => {
${runAudioHarness.toString()}
const config = JSON.parse(document.getElementById('render-config').textContent)
const code = JSON.parse(document.getElementById('render-code').textContent)
window.__audioReady = runAudioHarness(config, code, window.Tone)
})()
</script>
</body></html>
`
}

module.exports = { buildAudioHarnessHtml, loadToneSource, loadInstalledTone, HARNESS_URL, CSP }
