/**
 * Audio engine service
 *
 * The audio engines of this server (lib/audio-render/engines.js), made once: Tone.js and Strudel render in
 * one sandboxed Chromium (launched at the first render) through a shared page runner. A new engine (such as
 * SuperCollider) is added to the list below. See ADR 0015 and docs/MEDIA.md "Audio rendering".
 */
const { createEngineRegistry } = require('../lib/audio-render/engines')
const { createAudioPageRunner } = require('../lib/audio-render/runner')
const { createToneEngine } = require('../lib/audio-render/tone-engine')
const { createStrudelEngine } = require('../lib/audio-render/strudel/engine')

const createAudioEngines = ({ pageRunner = createAudioPageRunner() } = {}) => createEngineRegistry([
  createToneEngine({ pageRunner }),
  createStrudelEngine({ pageRunner })
], { close: () => pageRunner.close() })

let instance = null
const getAudioEngines = () => instance || (instance = createAudioEngines())

module.exports = { createAudioEngines, getAudioEngines }
