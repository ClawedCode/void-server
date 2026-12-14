// The Strudel engine (AGPL-3.0-or-later, opt-in): installed by the owner into data/vendor/strudel/
// (install.js), checked by validate.js, rendered in the same sandboxed browser as Tone.js (harness.js), and
// played live in the owner's sandboxed player frame from the same verified build. Sample files come only
// from data/audio/samples/ and travel inline with the page. See engines.js for the interface.
const fsp = require('fs').promises
const { HttpError } = require('../../http-error')
const { resolveInside } = require('../../safe-path')
const { dataPath } = require('../../../utils/data-dir')
const { checkError } = require('../validate')
const { createAudioPageRunner } = require('../runner')
const { createStrudelInstall } = require('./install')
const { checkStrudelCode } = require('./validate')
const { buildStrudelHarnessHtml, CSP } = require('./harness')

const MAX_SAMPLE_BYTES = 32 * 1024 * 1024
const INSTALL_HINT = 'install it from Settings › AI › Software'

const createStrudelEngine = ({
  installer = createStrudelInstall(),
  pageRunner = null,
  samplesDir = dataPath('audio', 'samples')
} = {}) => {
  let pages = pageRunner
  const getPages = () => pages || (pages = createAudioPageRunner())
  const { release } = installer

  const sampleFile = (name) => resolveInside(samplesDir, name)
  const sampleExists = (name) => fsp.stat(sampleFile(name)).then(s => s.isFile(), () => false)

  const status = async () => {
    const installed = await installer.status()
    return {
      ...installed,
      available: installed.installed,
      reason: installed.installed ? null : `${installed.reason}: ${INSTALL_HINT}`
    }
  }

  const check = (code) => checkStrudelCode(code, { sampleExists })

  // The code's sample files as { 'samples/<file>': base64 }, at most MAX_SAMPLE_BYTES in all
  const loadSamples = async (names) => {
    const out = {}
    let total = 0
    for (const name of names) {
      const bytes = await fsp.readFile(sampleFile(name))
      total += bytes.length
      if (total > MAX_SAMPLE_BYTES) throw new HttpError(413, `The sample files the code uses are larger than ${MAX_SAMPLE_BYTES / 1024 / 1024} MiB in all`)
      out[`samples/${name}`] = bytes.toString('base64')
    }
    return out
  }

  const requireBuild = async () => {
    const build = await installer.loadBuild()
    if (!build) throw new HttpError(503, `${(await installer.status()).reason}: ${INSTALL_HINT}`)
    return build
  }

  // What the live player needs beside the build: the checks passed (422 otherwise) and the sample files
  const previewAssets = async (code) => {
    const result = await check(code)
    if (!result.ok) throw checkError(result)
    return { version: release.version, warnings: result.warnings, samples: await loadSamples(result.samples) }
  }

  const render = async ({ code, durationSec, sampleRate, channels, signal, onProgress }) => {
    const strudel = await requireBuild()
    const result = await check(code)
    if (!result.ok) throw checkError(result)
    const samples = await loadSamples(result.samples)
    const html = buildStrudelHarnessHtml({ code, durationSec, sampleRate, channels }, { strudel, samples })
    return getPages().renderPage({ html, csp: CSP }, { onProgress, signal })
  }

  return {
    id: 'strudel',
    name: release.name,
    license: release.license,
    source: release.source,
    liveSupported: true,
    status,
    check,
    render,
    previewAssets,
    loadBuild: requireBuild,
    install: (options) => installer.install(options),
    uninstall: () => installer.uninstall(),
    // A page runner made here is this engine's own
    close: () => (pages && !pageRunner ? pages.close() : Promise.resolve())
  }
}

module.exports = { createStrudelEngine }
