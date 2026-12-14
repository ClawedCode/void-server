// Audio engines: what a library track's code is written for, and how it is checked, rendered and previewed.
// A track's `engine` is one of ENGINE_IDS ('tone' when it has none: every track from before engines
// existed is Tone.js). The render service dispatches on it; everything after the audio exists (sample
// checks, the 16-bit WAV, analysis, `render` metadata, progress, the queue) is shared. ADR 0015.
//
// An engine is a plain object:
//
//   id            one of ENGINE_IDS
//   name          shown to the owner ('Strudel')
//   license       SPDX id of the engine's own license ('AGPL-3.0-or-later')
//   source        URL of the engine's source code, shown wherever the engine is offered
//   liveSupported true when the Audio pages can play the code live in the sandboxed player frame
//   status()      -> Promise<{ installed, available, version, reason, state?, details? }>: `available`
//                 means a render can start now; `reason` says why not (shown as is). state: for engines
//                 installed from Software ('installed', 'outdated', 'damaged', 'not-installed'); details:
//                 an engine's own facts for its Software card and render panel (no host paths)
//   check(code, options?)
//                 -> Promise<{ ok, errors, warnings }>: static checks that never run the code, each problem
//                 { line, column, code, message } (line/column null when the problem has no one place).
//                 Allowed while the engine is not installed.
//   render({ code, durationSec, sampleRate, channels, signal, onProgress, origin })
//                 -> Promise<{ sampleRate, channelData: Float32Array[], pageErrors? }> or
//                    Promise<{ wavPath, pageErrors? }>: a WAV file the service reads and then deletes (the
//                 engine removes anything else it made). onProgress(0..1); stop when `signal` aborts.
//                 Problems with the code are RenderCodeErrors (422); a missing install is a 503.
//                 origin: where the track's code came from ('owner', 'ai', 'peer' or 'unknown'; read from
//                 the stored track metadata, audio-library-service codeOrigin, never from a request)
//   refusal?(origin)
//                 -> Promise<message | null>: why this engine will not run code of that origin now (the
//                 render service answers 403 before queueing). SuperCollider's native mode uses it.
//   close?()      releases what the engine holds (browsers, containers)
//
// Engines may add more (the Strudel engine has install(), uninstall(), loadBuild() and previewAssets();
// SuperCollider has install(), uninstall(), getSettings(), updateSettings() and cleanup()).
const { HttpError } = require('../http-error')

const ENGINE_IDS = Object.freeze(['tone', 'strudel', 'supercollider'])
const DEFAULT_ENGINE = 'tone'
const ENGINE_NAMES = Object.freeze({ tone: 'Tone.js', strudel: 'Strudel', supercollider: 'SuperCollider' })

const isEngineId = (id) => typeof id === 'string' && ENGINE_IDS.includes(id)
const engineOf = (track) => (isEngineId(track?.engine) ? track.engine : DEFAULT_ENGINE)

// An engine id from a request, or a 400
const assertEngineId = (id) => {
  if (!isEngineId(id)) throw new HttpError(400, `engine must be one of ${ENGINE_IDS.join(', ')}`)
  return id
}

// engines: the engine objects of this server; any id in ENGINE_IDS without one is listed as not available
const createEngineRegistry = (engines, { close = () => Promise.resolve() } = {}) => {
  const byId = new Map(engines.map(engine => [engine.id, engine]))

  // The engine for an id, a 400 for an unknown id, or a 503 for an engine this server does not have
  const get = (id) => {
    assertEngineId(id)
    const engine = byId.get(id)
    if (!engine) throw new HttpError(503, `${ENGINE_NAMES[id]} is not available in this version of Void Server`)
    return engine
  }

  // What GET /api/audio/engines answers, one entry per id in ENGINE_IDS
  const list = () => Promise.all(ENGINE_IDS.map(async (id) => {
    const engine = byId.get(id)
    if (!engine) {
      return { id, name: ENGINE_NAMES[id], license: null, source: null, version: null, installed: false, available: false, reason: `${ENGINE_NAMES[id]} is not available in this version of Void Server`, liveSupported: false }
    }
    const status = await engine.status()
    return {
      id,
      name: engine.name,
      license: engine.license,
      source: engine.source || null,
      version: status.version || null,
      installed: !!status.installed,
      available: !!status.available,
      reason: status.reason || null,
      liveSupported: !!engine.liveSupported,
      ...(status.state ? { state: status.state } : {}),
      ...(status.details ? { details: status.details } : {})
    }
  }))

  const closeAll = () => Promise.all([...byId.values()].map(engine => engine.close?.())).then(close)

  return { get, has: (id) => byId.has(id), list, close: closeAll }
}

module.exports = { ENGINE_IDS, ENGINE_NAMES, DEFAULT_ENGINE, isEngineId, engineOf, assertEngineId, createEngineRegistry }
