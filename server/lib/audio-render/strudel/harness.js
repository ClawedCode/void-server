// The Strudel render page, built as an HTML string and served to the sandboxed browser like the Tone.js
// page (../harness.js): the owner's installed Strudel build comes in as a data: script, the render config,
// the code and the inline sample map are inert JSON blocks, Math.random is seeded and fetch answers only
// from the sample map. 'unsafe-eval' is there because Strudel evaluates the transpiled code with
// Function(); connect-src still allows nothing but data: and blob:.
const { createRandom } = require('../../media-render/page-runtime')
const { scriptJson } = require('../../media-render/harness')
const { installAudioSandbox } = require('../page-runtime')
const { installSampleFetch, planStrudelEvents, runStrudelHarness } = require('./page-runtime')

const SEED = 1
const MAX_EVENTS = 100000

const CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src data: blob:; worker-src 'none'; style-src 'unsafe-inline'; img-src data: blob:"

// params: { code, durationSec, sampleRate, channels }; strudel: { source }; samples: { 'samples/<file>': base64 }
const buildStrudelHarnessHtml = ({ code, durationSec, sampleRate, channels }, { strudel, samples = {} }) => {
  const config = { durationSec, sampleRate, channels, seed: SEED, maxEvents: MAX_EVENTS }
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<script type="application/json" id="render-config">${scriptJson(config)}</script>
<script type="application/json" id="render-code">${scriptJson(code)}</script>
<script type="application/json" id="render-samples">${scriptJson(samples)}</script>
<script>
(() => {
${createRandom.toString()}
${installAudioSandbox.toString()}
${installSampleFetch.toString()}
installAudioSandbox(window, JSON.parse(document.getElementById('render-config').textContent).seed)
installSampleFetch(window, JSON.parse(document.getElementById('render-samples').textContent))
})()
</script>
<script src="data:text/javascript;charset=utf-8;base64,${Buffer.from(strudel.source).toString('base64')}"></script>
</head><body>
<script>
(() => {
${planStrudelEvents.toString()}
${runStrudelHarness.toString()}
const config = JSON.parse(document.getElementById('render-config').textContent)
const code = JSON.parse(document.getElementById('render-code').textContent)
window.__audioReady = runStrudelHarness(config, code, window.strudel, planStrudelEvents)
})()
</script>
</body></html>
`
}

module.exports = { buildStrudelHarnessHtml, CSP, MAX_EVENTS }
