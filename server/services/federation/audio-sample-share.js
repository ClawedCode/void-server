// Sample files that travel with shared Strudel tracks (docs/FEDERATION.md "Sample files", ADR 0020).
//
// The exporting server lists, in its signed manifest, each sample file an exported track names as
// 'samples/<file>' and has here: { track, name, sha256, size }. A peer's track (source 'federation')
// shares only the files it came with (provenance.samples), never other files of the owner's. The files
// themselves are not in the export (it would pass the federation body caps): the importing server fetches
// each one it does not already have by its hash from the exporter's GET /api/federation/audio/samples/:sha256,
// which serves only files that a track it would export may share. Bytes are content-addressed: a file is
// kept only when its sha256 is the one the signed manifest lists.
//
// On arrival a file is checked like an upload (name rule, size cap, audio sniffing; audio-samples-service)
// and never takes a name of the owner's: it is stored as <stem>-<first 12 hex of its sha256>.<ext>, and the
// peer track's code is rewritten to that name, at the positions the renderer's own scanner reads the
// references at (sampleRefsIn), unless the owner already has the same bytes under the name the code uses.
// A file that does not arrive is still renamed, so the track fails its checks (sample-missing) instead of
// playing a file of the owner's. A Strudel track whose code names a file the manifest does not list for it
// is refused. What happened to each file is kept in the track's provenance.samples.
const crypto = require('crypto')
const { getAudioSamples, nameProblem, MAX_SAMPLE_FILE_BYTES } = require('../audio-samples-service')
const { sampleNamesIn, sampleRefsIn } = require('../../lib/audio-render/strudel/validate')
const { isSafeId } = require('../../lib/safe-path')
const { isHash } = require('./export-integrity')

// At most this many sample files per track and in one export, and these many bytes per track (what one
// render page can carry, lib/audio-render/strudel/engine.js), per import, and stored for one peer's tracks
// that wait for review
const MAX_SAMPLES_PER_TRACK = 32
const MAX_SAMPLES_PER_EXPORT = 256
const MAX_TRACK_SAMPLE_BYTES = 32 * 1024 * 1024
const MAX_IMPORT_SAMPLE_BYTES = 128 * 1024 * 1024
const MAX_PENDING_SAMPLE_BYTES_PER_PEER = 256 * 1024 * 1024
// One import spends at most this long fetching sample files, each fetch at most FETCH_TIMEOUT_MS
const IMPORT_SAMPLE_DEADLINE_MS = 5 * 60 * 1000
const FETCH_TIMEOUT_MS = 60 * 1000

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')

// The name a peer's file is stored under: never one the owner would choose, the same for the same bytes
const contentName = (name, hash) => {
  const dot = name.lastIndexOf('.')
  const suffix = `-${hash.slice(0, 12)}${name.slice(dot)}`
  return `${name.slice(0, Math.min(dot, 127 - suffix.length))}${suffix}`
}

// The code with each reference to a renamed file rewritten where the scanner found it (escapes and all)
const rewriteSampleRefs = (code, renames) => sampleRefsIn(code)
  .filter(ref => Object.hasOwn(renames, ref.name))
  .sort((a, b) => b.start - a.start)
  .reduce((out, ref) => `${out.slice(0, ref.start)}samples/${renames[ref.name]}${out.slice(ref.end)}`, code)

// The sample files a track may share: for a peer's track only those it came with, by name and hash
// (Map name -> sha256), else null (any of the owner's)
const shareableFiles = (track) => (track.source === 'federation'
  ? new Map((track.provenance?.samples || []).filter(s => s.storedAs && isHash(s.sha256)).map(s => [s.storedAs, s.sha256]))
  : null)

// Each sample file a Strudel track names that it may share and this server has -> [{ name, sha256, size }]
const trackSampleFiles = async (track, samples) => {
  if (track.engine !== 'strudel' || typeof track.audioCode !== 'string') return []
  const allowed = shareableFiles(track)
  const files = []
  let total = 0
  for (const name of [...sampleNamesIn(track.audioCode)].slice(0, MAX_SAMPLES_PER_TRACK)) {
    if (allowed && !allowed.has(name)) continue
    const file = await samples.fingerprint(name)
    if (!file || (allowed && (file.name !== name || file.sha256 !== allowed.get(name)))) continue
    if ((total += file.size) > MAX_TRACK_SAMPLE_BYTES) continue
    files.push({ name, sha256: file.sha256, size: file.size })
  }
  return files
}

/**
 * The manifest entries for exported tracks (as the library has them: code, source, provenance):
 * [{ track, name, sha256, size }]
 */
const exportSampleRefs = async (tracks, { samples = getAudioSamples() } = {}) => {
  const refs = []
  for (const track of tracks) {
    for (const file of await trackSampleFiles(track, samples)) {
      if (refs.length < MAX_SAMPLES_PER_EXPORT) refs.push({ track: track.id, ...file })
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
 * The file an exportable track may share whose sha256 is `hash` -> { bytes, name } or null. tracks(): the
 * tracks this server would export. Hashes come from the samples service's cache, so an unknown hash costs
 * a stat per referenced file, not a read.
 */
const findExportableSample = async (hash, tracks, { samples = getAudioSamples() } = {}) => {
  if (!isHash(hash)) return null
  for (const track of await tracks()) {
    const file = (await trackSampleFiles(track, samples)).find(f => f.sha256 === hash)
    if (file) {
      const read = await samples.read(file.name)
      if (read && read.sha256 === hash) return { bytes: read.bytes, name: read.name }
    }
  }
  return null
}

/**
 * Why a Strudel track's code cannot be taken with these manifest entries, or null: it names a sample file
 * the manifest does not list for it (that reference would play whatever file of that name is here).
 */
const unlistedSamples = (code, refs) => {
  const listed = new Set(refs.map(ref => ref.name))
  const unlisted = [...sampleNamesIn(code)].filter(name => !listed.has(name))
  return unlisted.length ? `Names sample files the export does not list: ${unlisted.slice(0, 5).join(', ')}` : null
}

/** A budget for one import: bytes and time for fetching sample files, and the peer's storage quota */
const importBudget = ({ pendingPeerBytes = 0 } = {}) => ({
  bytes: MAX_IMPORT_SAMPLE_BYTES,
  peerBytes: MAX_PENDING_SAMPLE_BYTES_PER_PEER - pendingPeerBytes,
  deadline: Date.now() + IMPORT_SAMPLE_DEADLINE_MS
})

/**
 * Brings in the sample files a peer track uses. refs: from manifestSampleRefs (the caller has refused the
 * track when unlistedSamples found anything); fetchBytes(sha256, { timeout }) -> { bytes } or { error };
 * budget: from importBudget, shared by the import's tracks (decremented). Resolves
 * { code, samples, added, refused }: the code with its references rewritten to where each file is kept, per
 * file { name, sha256, size, storedAs, error } (storedAs null when it could not be had: the code names its
 * content name all the same), the names of the files this call wrote, and why the track must be refused
 * (its code would still play a file it did not bring), or null.
 */
const receiveSamples = async (code, refs, { fetchBytes, budget, samples = getAudioSamples() }) => {
  const renames = {}
  const results = []
  const added = []
  let trackBytes = 0
  const named = sampleNamesIn(code)
  for (const ref of refs.filter(r => named.has(r.name))) {
    const result = { name: ref.name, sha256: ref.sha256, size: ref.size, storedAs: null, error: null }
    results.push(result)
    const own = await samples.fingerprint(ref.name)
    if (own && own.name === ref.name && own.sha256 === ref.sha256) {
      // The owner has these bytes under this name already: nothing to store or rewrite
      result.storedAs = ref.name
      continue
    }
    const stored = renames[ref.name] = contentName(ref.name, ref.sha256)
    const kept = await samples.fingerprint(stored)
    if (kept && kept.name === stored && kept.sha256 === ref.sha256) {
      result.storedAs = stored
      continue
    }
    const left = budget.deadline - Date.now()
    if (left <= 0) {
      result.error = 'The import ran out of time for sample files'
      continue
    }
    if ((trackBytes += ref.size) > MAX_TRACK_SAMPLE_BYTES || ref.size > budget.bytes) {
      result.error = 'More sample data than one import takes'
      continue
    }
    if (ref.size > budget.peerBytes) {
      result.error = 'This peer\'s tracks waiting for review already hold as much sample data as one peer may'
      continue
    }
    const got = await fetchBytes(ref.sha256, { timeout: Math.min(FETCH_TIMEOUT_MS, left) })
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
    if (problem) {
      result.error = problem
      continue
    }
    budget.peerBytes -= got.bytes.length
    result.storedAs = stored
    added.push(stored)
  }
  const rewritten = rewriteSampleRefs(code, renames)
  return { code: rewritten, samples: results, added, refused: await strayReference(rewritten, results, samples) }
}

// Why rewritten peer code would play a file it did not bring, or null. Each name it uses must be one a file
// was stored under (or the owner's byte-identical file), or the content name of one that did not arrive and
// that nothing here answers to (a case-insensitive disk opens a name differing only in case).
const strayReference = async (code, results, samples) => {
  const stored = new Set(results.filter(r => r.storedAs).map(r => r.storedAs))
  const missing = new Set(results.filter(r => !r.storedAs).map(r => contentName(r.name, r.sha256)))
  for (const name of sampleNamesIn(code)) {
    if (stored.has(name)) continue
    if (!missing.has(name) || await samples.fingerprint(name)) return `Would play a sample file it did not bring: ${name}`
  }
  return null
}

/**
 * Bytes of sample files stored for a peer's tracks that wait for review: the files they brought under
 * content names (not ones the owner already had)
 */
const pendingSampleBytes = (tracks, sourceServerId, needsReview) => tracks
  .filter(t => t.source === 'federation' && t.provenance?.sourceServerId === sourceServerId && needsReview(t))
  .flatMap(t => t.provenance?.samples || [])
  .filter(s => s.storedAs && s.storedAs !== s.name && Number.isInteger(s.size))
  .reduce((sum, s) => sum + s.size, 0)

/** The files a peer track brought under content names: what can go when the track goes */
const broughtFiles = (track) => (track?.source === 'federation' ? (track.provenance?.samples || []) : [])
  .filter(s => s.storedAs && s.storedAs !== s.name)
  .map(s => s.storedAs)

module.exports = {
  exportSampleRefs,
  manifestSampleRefs,
  findExportableSample,
  unlistedSamples,
  importBudget,
  receiveSamples,
  pendingSampleBytes,
  broughtFiles,
  rewriteSampleRefs,
  contentName,
  MAX_SAMPLE_FILE_BYTES
}
