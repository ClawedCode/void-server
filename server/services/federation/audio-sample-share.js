// Sample files that travel with shared Strudel tracks (docs/FEDERATION.md "Sample files").
//
// The exporting server lists, in its signed manifest, each sample file an exported track names as
// 'samples/<file>' and has here: { track, name, sha256, size }. The files themselves are not in the export
// (it would pass the federation body caps): the importing server fetches each one it does not already have
// by its hash from the exporter's GET /api/federation/audio/samples/:sha256, which serves only files that a
// track it would export uses. Bytes are content-addressed: a file is kept only when its sha256 is the one
// the signed manifest lists.
//
// On arrival a file is checked like an upload (name rule, size cap, audio sniffing; audio-samples-service)
// and never takes a name of the owner's: it is stored as <stem>-<first 12 hex of its sha256>.<ext>, and the
// peer track's code is rewritten to that name, unless the owner already has the same bytes under the name
// the code uses. A file that does not arrive is still renamed in the code, so the track fails its checks
// (sample-missing) instead of playing a file of the owner's. What happened to each file is kept in the
// track's provenance.samples.
const crypto = require('crypto')
const { getAudioSamples, nameProblem, MAX_SAMPLE_FILE_BYTES } = require('../audio-samples-service')
const { sampleNamesIn } = require('../../lib/audio-render/strudel/validate')
const { isSafeId } = require('../../lib/safe-path')
const { isHash } = require('./export-integrity')

// At most this many sample files per track and in one export, and these many bytes per track (what one
// render page can carry, lib/audio-render/strudel/engine.js) and per import
const MAX_SAMPLES_PER_TRACK = 32
const MAX_SAMPLES_PER_EXPORT = 256
const MAX_TRACK_SAMPLE_BYTES = 32 * 1024 * 1024
const MAX_IMPORT_SAMPLE_BYTES = 128 * 1024 * 1024

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')

// The name a peer's file is stored under: never one the owner would choose, the same for the same bytes
const contentName = (name, hash) => {
  const dot = name.lastIndexOf('.')
  const suffix = `-${hash.slice(0, 12)}${name.slice(dot)}`
  return `${name.slice(0, Math.min(dot, 127 - suffix.length))}${suffix}`
}

// The code with every quoted 'samples/<from>' made 'samples/<to>' (names are plain: no escaping needed)
const rewriteSampleRefs = (code, renames) => Object.entries(renames).reduce(
  (out, [from, to]) => out.replace(new RegExp(`(['"\`])samples/${from.replace(/\./g, '\\.')}\\1`, 'g'), `$1samples/${to}$1`),
  code
)

/**
 * The manifest entries for exported tracks: [{ track, name, sha256, size }] for each sample file a Strudel
 * track's code names and this server has (files past the cap, not audio or not here are left out).
 */
const exportSampleRefs = async (tracks, { samples = getAudioSamples() } = {}) => {
  const refs = []
  const seen = new Map()
  for (const track of tracks) {
    if (track.engine !== 'strudel') continue
    let total = 0
    for (const name of [...sampleNamesIn(track.audioCode)].slice(0, MAX_SAMPLES_PER_TRACK)) {
      if (!seen.has(name)) {
        const file = await samples.read(name)
        seen.set(name, file && { sha256: sha256(file.bytes), size: file.size })
      }
      const file = seen.get(name)
      if (!file || (total += file.size) > MAX_TRACK_SAMPLE_BYTES || refs.length >= MAX_SAMPLES_PER_EXPORT) continue
      refs.push({ track: track.id, name, ...file })
    }
  }
  return refs
}

/** The manifest's entries for one track, the well-formed ones only */
const manifestSampleRefs = (manifest, trackId) => {
  const list = Array.isArray(manifest?.samples) ? manifest.samples.slice(0, MAX_SAMPLES_PER_EXPORT) : []
  return list.filter(ref => ref && ref.track === trackId && isSafeId(ref.track) && !nameProblem(ref.name) && isHash(ref.sha256) &&
    Number.isInteger(ref.size) && ref.size > 0 && ref.size <= MAX_SAMPLE_FILE_BYTES).slice(0, MAX_SAMPLES_PER_TRACK)
}

/**
 * The file an exportable track uses whose sha256 is `hash` -> { bytes, name } or null. tracks(): the
 * tracks this server would export, with their code.
 */
const findExportableSample = async (hash, tracks, { samples = getAudioSamples() } = {}) => {
  if (!isHash(hash)) return null
  for (const track of await tracks()) {
    if (track.engine !== 'strudel' || typeof track.audioCode !== 'string') continue
    for (const name of sampleNamesIn(track.audioCode)) {
      const file = await samples.read(name)
      if (file && sha256(file.bytes) === hash) return { bytes: file.bytes, name: file.name }
    }
  }
  return null
}

/**
 * Brings in the sample files a peer track uses. refs: from manifestSampleRefs; fetchBytes(sha256) ->
 * { bytes } or { error }; budget: { bytes } left for this import (decremented). Resolves { code, samples }:
 * the code with its references rewritten to where each file is kept, and per file
 * { name, sha256, size, storedAs, error } (storedAs null when it could not be had: the code names its
 * content name all the same, so the track fails its checks with sample-missing).
 */
const receiveSamples = async (code, refs, { fetchBytes, budget, samples = getAudioSamples() }) => {
  const renames = {}
  const results = []
  let trackBytes = 0
  // Only files the code names: a manifest cannot use a track to place other files here
  const named = sampleNamesIn(code)
  for (const ref of refs.filter(r => named.has(r.name))) {
    const result = { name: ref.name, sha256: ref.sha256, size: ref.size, storedAs: null, error: null }
    results.push(result)
    const own = await samples.read(ref.name)
    if (own && own.name === ref.name && sha256(own.bytes) === ref.sha256) {
      // The owner has these bytes under this name already: nothing to store or rewrite
      result.storedAs = ref.name
      continue
    }
    // Anything else is the peer's file under its own name, whether or not it arrives: a reference to a
    // file that did not come fails its checks rather than playing the owner's file of that name
    const stored = renames[ref.name] = contentName(ref.name, ref.sha256)
    const kept = await samples.read(stored)
    if (kept && kept.name === stored && sha256(kept.bytes) === ref.sha256) {
      result.storedAs = stored
      continue
    }
    if ((trackBytes += ref.size) > MAX_TRACK_SAMPLE_BYTES || ref.size > budget.bytes) {
      result.error = 'More sample data than one import takes'
      continue
    }
    const got = await fetchBytes(ref.sha256)
    if (!got.bytes) {
      result.error = got.error || 'Not received'
      continue
    }
    if (got.bytes.length !== ref.size || sha256(got.bytes) !== ref.sha256) {
      result.error = 'The file received is not the one the signed manifest lists'
      continue
    }
    budget.bytes -= got.bytes.length
    const problem = await samples.add(stored, got.bytes).then(() => null, err => err.message)
    if (problem) result.error = problem
    else result.storedAs = stored
  }
  return { code: rewriteSampleRefs(code, renames), samples: results }
}

module.exports = {
  exportSampleRefs,
  manifestSampleRefs,
  findExportableSample,
  receiveSamples,
  rewriteSampleRefs,
  contentName,
  MAX_IMPORT_SAMPLE_BYTES,
  MAX_SAMPLE_FILE_BYTES
}
