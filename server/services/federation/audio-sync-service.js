/**
 * Audio Sync Service
 *
 * Handles cross-instance audio track sharing for federation:
 * - Content hashing for deduplication (fingerprint-based)
 * - Selective export by mood or timestamp
 * - Delta sync support (only new tracks since last sync)
 * - Import with collision detection
 *
 * A track is code that runs in the owner's browser when played. What another server sends is therefore
 * checked field by field, stored under an id this server derives (never the sender's), marked with where
 * it came from and held for the owner's review (audio-library-service.js, needsReview): until approved it
 * is not played, rendered or exported again.
 */

const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');
const { dataPath } = require('../../utils/data-dir');
const { getFederationService } = require('./federation-service');
const libraryService = require('../audio-library-service');
const memorySigningService = require('./memory-signing-service');
const { isHash: isContentHash, itemDigest, sinceFilter, limitFilter, definedFilters, manifestBinding, itemMismatch } = require('./export-integrity');
const { extractAudioFingerprint } = require('../../utils/audio-fingerprint');
const { ENGINE_IDS, DEFAULT_ENGINE, engineOf, isEngineId } = require('../../lib/audio-render/engines');
const { writeJsonAtomic } = require('../../lib/atomic-json');
const { peerRequest } = require('./peer-http');
const { isSafeId } = require('../../lib/safe-path');
const { LIMITS } = require('../../lib/audio-render/validate');
const sampleShare = require('./audio-sample-share');
const { getAudioSamples } = require('../audio-samples-service');
const { withLock } = require('../../lib/atomic-json');
const { FEDERATION_MAX_BODY_SIZE } = require('../../middleware/body-parser');
const { HttpError } = require('../../lib/http-error');

const SYNC_STATE_PATH = dataPath('audio', 'sync-state.json');
// Room kept free in an export that carries its sample files, for the JSON around them
const INLINE_SAMPLE_MARGIN = 64 * 1024;
// Tracks from peers that may wait for review at once; further ones are refused, never pushed out unseen
const MAX_PENDING_REVIEW = 200;

// An ISO timestamp for a date another server sent, or now when it is not a date
const isoDate = (value) => {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return new Date(Number.isNaN(time) ? Date.now() : time).toISOString();
};

/**
 * The content hash of a track, for deduplication: SHA-256 of its mood and the musical structure of its
 * code (tempo, instruments, effects), not of the code text. Always taken from the code, on the exporting
 * and the importing server alike, never from a fingerprint that was stored or sent along.
 */
function contentHashOfCode(mood, audioCode, engine = DEFAULT_ENGINE) {
  // Code for another engine has no Tone.js structure to compare: its hash is of the code itself
  if (engine !== DEFAULT_ENGINE) {
    return crypto.createHash('sha256').update(JSON.stringify({ mood, engine, code: audioCode })).digest('hex');
  }
  const fp = extractAudioFingerprint(audioCode);
  const content = {
    mood,
    structuralHash: fp.structuralHash,
    codeLength: 0, // not part of a fingerprint taken from code; kept so the hash is the one 0.17.5 gave such a track
    bpm: fp.bpm,
    synthTypes: fp.synthTypes.map(s => s.type).sort(),
    effectTypes: fp.effectTypes.map(e => e.type).sort()
  };
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/**
 * Digest of every field of an exported track that an importer keeps (see export-integrity.js), the
 * code included: listed in the signed manifest and signed by the wallet, recomputed by the importer. The
 * engine is part of it unless it is Tone.js, so a Tone.js track's digest is the one older servers compute
 * and a track for another engine cannot be passed off as Tone.js code.
 */
const trackDigest = (track, sourceServerId) =>
  itemDigest('audio', [
    sourceServerId, track.id, track.mood, track.audioCode, track.generatedAt, track.federation?.contentHash,
    ...(engineOf(track) !== DEFAULT_ENGINE ? [engineOf(track)] : [])
  ]);

/**
 * The filters of an audio export, from a request body or a peer's message: the documented fields and
 * nothing else. Whether and with which wallet an export is signed is never among them.
 */
function audioExportFilters(input) {
  const { mood, since, limit } = input && typeof input === 'object' ? input : {};
  return definedFilters({
    mood: typeof mood === 'string' && mood ? mood : undefined,
    since: sinceFilter(since),
    limit: limitFilter(limit)
  });
}

/**
 * Normalize track for federation export
 * Strips local fields, adds federation metadata
 */
function normalizeTrackForExport(track, audioCode, sourceServerId) {
  const engine = engineOf(track);
  return {
    id: track.id,
    engine,
    mood: track.mood,
    fingerprint: track.fingerprint || null,
    audioCode,
    generatedAt: track.generatedAt,
    source: track.source,
    federation: {
      sourceServerId,
      contentHash: contentHashOfCode(track.mood, audioCode, engine),
      exportedAt: new Date().toISOString(),
      version: '1.0'
    }
  };
}

// The local id of a track from another server: a hash of the server and its id there. Nothing the sender
// wrote becomes part of a file name, and the same remote track always gets the same local id.
const localTrackId = (sourceServerId, originalId) =>
  `fed_${crypto.createHash('sha256').update(JSON.stringify([sourceServerId, originalId])).digest('hex').slice(0, 24)}`;

// Why a track from another server cannot be stored, or null. Its id is that server's library id, so it has
// the plain form ours have; the code is capped like code sent to the renderer.
function trackProblem(track) {
  if (!track || typeof track !== 'object') return 'Not a track';
  if (!isSafeId(track.id)) return 'Invalid track id';
  if (typeof track.audioCode !== 'string' || !track.audioCode.trim()) return 'Track has no code';
  if (Buffer.byteLength(track.audioCode, 'utf8') > LIMITS.maxCodeBytes) return `Code is larger than ${LIMITS.maxCodeBytes / 1024} KB`;
  if (track.mood != null && !libraryService.isMood(track.mood)) return 'Invalid mood';
  if (track.engine !== undefined && !isEngineId(track.engine)) return `Unknown audio engine (expected one of ${ENGINE_IDS.join(', ')})`;
  if (!isContentHash(track.federation?.contentHash)) return 'Invalid content hash';
  return null;
}

/**
 * The library metadata of a track from `sourceServerId` (the server that signed the manifest): marked with
 * where it came from (and the wallet whose signature was verified, if any) and waiting for review. The
 * sender's fingerprint is not kept: approval takes one from the code.
 */
function importMetadata(track, { sourceServerId, importedBy, signer }) {
  return {
    engine: engineOf(track),
    mood: track.mood,
    generatedAt: isoDate(track.generatedAt),
    source: 'federation',
    provenance: {
      sourceServerId,
      originalId: track.id,
      contentHash: track.federation.contentHash,
      importedAt: new Date().toISOString(),
      importedBy,
      ...(signer ? { signer } : {})
    },
    review: { status: 'pending' }
  };
}

// federation.verify throws on a signature or key that is not base58 or has the wrong size
function manifestIsSigned(federation, manifest, signature, publicKey) {
  try {
    return typeof signature === 'string' && federation.verify(manifest, signature, publicKey);
  } catch {
    return false;
  }
}

// ---- Sync State (file-based) ----

async function loadSyncState() {
  const exists = await fs.access(SYNC_STATE_PATH).then(() => true).catch(() => false);
  if (!exists) return {};
  const content = await fs.readFile(SYNC_STATE_PATH, 'utf-8');
  return JSON.parse(content);
}

async function saveSyncState(state) {
  const dir = path.dirname(SYNC_STATE_PATH);
  await fs.mkdir(dir, { recursive: true });
  await writeJsonAtomic(SYNC_STATE_PATH, state);
}

async function getSyncState(peerId) {
  const state = await loadSyncState();
  return state[peerId] || null;
}

async function updateSyncState(peerId, data) {
  const state = await loadSyncState();
  state[peerId] = {
    ...(state[peerId] || {}),
    ...data,
    updatedAt: new Date().toISOString()
  };
  await saveSyncState(state);
}

// ---- Core Service ----

/**
 * The content hashes of the library's tracks, for deduplication: the hash a track was imported under
 * and the hash of its code (what an export of it carries). A track without code has no code hash, and
 * one waiting for review is known by the hash it arrived under alone (it is not exported).
 */
async function libraryContentHashes(library) {
  const hashes = new Set();
  for (const track of library) {
    if (isContentHash(track.provenance?.contentHash)) hashes.add(track.provenance.contentHash);
    // An index entry with an unsafe id (left by an older import, see deleteTrack) has no files to read
    if (libraryService.needsReview(track) || !isSafeId(track.id)) continue;
    const full = await libraryService.getTrackById(track.id);
    if (full?.audioCode) hashes.add(contentHashOfCode(full.mood, full.audioCode, full.engine));
  }
  return hashes;
}

/**
 * Get content hashes of all local tracks for deduplication
 */
async function getExistingContentHashes() {
  return libraryContentHashes(await libraryService.getAllTracks());
}

/**
 * Export tracks for federation sharing
 * @param {object} filters - { mood, since, limit }; may come straight from a peer (see audioExportFilters).
 *   Tracks are always signed with the default wallet when there is one: no filter changes that.
 */
async function exportTracks(filters = {}, { includeSampleFiles = false } = {}) {
  const options = audioExportFilters(filters);
  const federation = getFederationService();
  const sourceServerId = federation.identity.serverId;

  // Get tracks with filters
  let tracks = await libraryService.getAllTracks(
    options.mood ? { mood: options.mood } : {}
  );

  // A track from a peer is not passed on before the owner approves it, and an index entry with an unsafe
  // id (left by an older import, see deleteTrack) has no files to read
  tracks = tracks.filter(t => isSafeId(t.id) && !libraryService.needsReview(t));

  // Delta sync - only tracks since timestamp
  if (options.since) {
    const sinceDate = new Date(options.since);
    tracks = tracks.filter(t => new Date(t.generatedAt) > sinceDate);
  }

  // Limit
  if (options.limit) {
    tracks = tracks.slice(0, options.limit);
  }

  // Load full track data and normalize
  const exportedTracks = [];
  const fullTracks = [];
  for (const track of tracks) {
    const full = await libraryService.getTrackById(track.id);
    if (!full?.audioCode || libraryService.needsReview(full)) continue;
    fullTracks.push(full);
    exportedTracks.push(normalizeTrackForExport(full, full.audioCode, sourceServerId));
  }

  // Sign with the default wallet, if there is one
  const signingWallet = memorySigningService.defaultSigningWallet();
  const digestOf = (track) => trackDigest(track, sourceServerId);
  let signingErrors = [];

  if (signingWallet) {
    const signResult = memorySigningService.signMemoriesForExport(exportedTracks, signingWallet, digestOf);
    // Replace tracks with signed versions
    exportedTracks.length = 0;
    exportedTracks.push(...signResult.signed);
    signingErrors = signResult.errors;
  }

  // The sample files the tracks use, by hash: peers fetch the ones they lack (audio-sample-share.js)
  const samples = await sampleShare.exportSampleRefs(fullTracks);

  // Create manifest
  const manifest = {
    version: '1.0',
    type: 'audio',
    sourceServerId,
    sourcePublicKey: federation.identity.publicKey,
    signingWallet,
    signed: !!signingWallet,
    exportedAt: new Date().toISOString(),
    filters: options,
    count: exportedTracks.length,
    contentHashes: exportedTracks.map(t => t.federation.contentHash),
    itemHashes: exportedTracks.map(digestOf),
    ...(samples.length ? { samples } : {})
  };

  const signature = federation.sign(manifest);
  const exportData = {
    manifest,
    signature,
    tracks: exportedTracks,
    signingErrors: signingErrors.length > 0 ? signingErrors : undefined
  };

  // For a server that cannot fetch them (one that reaches this one only through the relay, or by hand):
  // the files themselves, as many as keep the export within the federation body cap
  if (includeSampleFiles && samples.length) {
    const room = FEDERATION_MAX_BODY_SIZE - Buffer.byteLength(JSON.stringify(exportData)) - INLINE_SAMPLE_MARGIN;
    const { files, leftOut } = await sampleShare.embedSampleFiles(samples, { maxBytes: room });
    exportData.sampleFiles = files;
    if (leftOut) exportData.sampleFilesLeftOut = leftOut;
  }
  return exportData;
}

// The tracks an export may include, with their code: approved and with a plain id
async function exportableTracks() {
  const out = [];
  for (const track of await libraryService.getAllTracks()) {
    if (!isSafeId(track.id) || libraryService.needsReview(track)) continue;
    const full = await libraryService.getTrackById(track.id);
    if (full?.audioCode && !libraryService.needsReview(full)) out.push(full);
  }
  return out;
}

/**
 * The bytes of a sample file, by its sha256, that a track this server would export uses, or null: what
 * GET /api/federation/audio/samples/:sha256 serves a peer
 */
async function exportableSample(hash) {
  return sampleShare.findExportableSample(hash, exportableTracks);
}

// Fetches a sample file by hash: from the files the export carries (inline, a Map sha256 -> bytes), else
// over HTTP from the server that made the export (a relay-only peer has no address to fetch from)
// -> { bytes } or { error }
function sampleFetcher(federation, sourceServerId, isSelfImport, inline = new Map()) {
  return async (hash, { timeout = 60000 } = {}) => {
    if (inline.has(hash)) return { bytes: inline.get(hash) };
    if (isSelfImport) return { error: 'This server no longer has the file' };
    const peer = federation.getPeer(sourceServerId);
    if (!peer?.endpoint || peer.endpoint.startsWith('relay://')) {
      return { error: 'Not in the export, and the peer has no address to fetch sample files from' };
    }
    const res = await peerRequest(peer.endpoint, `/api/federation/audio/samples/${hash}`, {
      signedBy: federation,
      audience: sourceServerId,
      raw: true,
      maxBytes: sampleShare.MAX_SAMPLE_FILE_BYTES,
      timeout
    });
    return res.ok ? { bytes: res.bytes } : { error: res.error || 'Not received' };
  };
}

/**
 * Import tracks from another server. The manifest must be signed by a known peer that is not blocked (or
 * by this server), and by `options.expectedSource` when the export was asked from or arrived from a peer.
 * Each track must be well formed and be one the manifest lists: its content hash (from its code) and its
 * digest are recomputed here and looked up in the manifest. Unless FEDERATION_REQUIRE_SIGNATURES=false it
 * must carry a valid wallet signature of that digest, as imported memories must. Imported tracks wait for
 * the owner's review.
 */
async function importTracksNow(exportData, options = {}) {
  const federation = getFederationService();
  const { manifest, signature, tracks } = exportData || {};
  if (typeof manifest?.sourceServerId !== 'string' || !Array.isArray(tracks)) {
    return { success: false, error: 'exportData needs a manifest and a list of tracks' };
  }
  const sourceServerId = manifest.sourceServerId;
  if (options.expectedSource && sourceServerId !== options.expectedSource) {
    return { success: false, error: `This export was made by ${sourceServerId}, not by ${options.expectedSource}, the peer it came from` };
  }
  const requireSignatures = options.requireSignatures ?? (process.env.FEDERATION_REQUIRE_SIGNATURES !== 'false');

  // Verify manifest signature
  const isSelfImport = sourceServerId === federation.identity.serverId;

  if (!isSelfImport) {
    const peer = federation.getPeer(sourceServerId);
    if (!peer) {
      return { success: false, error: `Unknown source server: ${sourceServerId}. Add as peer first.` };
    }
    if (peer.trustLevel === 'blocked') {
      return { success: false, error: `Peer ${sourceServerId} is blocked` };
    }
    // The owner's switch for memory imports holds for audio too
    if (process.env.FEDERATION_REQUIRE_VERIFIED_PEERS === 'true' && !['verified', 'trusted'].includes(peer.trustLevel)) {
      return { success: false, error: `Peer ${sourceServerId} is not verified or trusted` };
    }
    if (!manifestIsSigned(federation, manifest, signature, peer.publicKey)) {
      return { success: false, error: 'Invalid signature - manifest may have been tampered with' };
    }
  } else if (!manifestIsSigned(federation, manifest, signature, federation.identity.publicKey)) {
    return { success: false, error: 'Invalid signature on self-import' };
  }

  const binding = manifestBinding(manifest);
  if (binding.error) return { success: false, error: binding.error };

  const library = await libraryService.getAllTracks();
  const existingHashes = await libraryContentHashes(library);
  const existingIds = new Set(library.map(t => t.id));
  let pending = library.filter(libraryService.needsReview).length;
  const results = { imported: 0, skipped: 0, duplicates: [], errors: [], signatureErrors: [] };
  // Sample files: fetched by hash from the exporter (options.fetchSample in tests), within one budget
  const fetchSample = options.fetchSample ||
    sampleFetcher(federation, sourceServerId, isSelfImport, sampleShare.inlineSampleFiles(exportData.sampleFiles));
  const sampleBudget = sampleShare.importBudget({
    pendingPeerBytes: sampleShare.pendingSampleBytes(library, sourceServerId, libraryService.needsReview)
  });

  for (const track of tracks) {
    const problem = trackProblem(track);
    if (problem) {
      // Reported as text, clipped: the id may be anything
      results.errors.push({ id: String(track?.id).slice(0, 80), error: problem });
      continue;
    }

    // Worked out here from the code; the track's own claims only have to agree
    const contentHash = contentHashOfCode(track.mood, track.audioCode, engineOf(track));
    const digest = trackDigest(track, sourceServerId);
    const mismatch = itemMismatch(binding, track, { sourceServerId, contentHash, digest });
    if (mismatch) {
      results.errors.push({ id: track.id, error: mismatch });
      continue;
    }

    const localId = localTrackId(sourceServerId, track.id);

    if (existingHashes.has(contentHash) || existingIds.has(localId)) {
      results.skipped++;
      results.duplicates.push({ id: track.id, contentHash, reason: 'Content already exists' });
      continue;
    }

    // A Strudel track may name only the sample files the signed manifest lists for it: any other reference
    // would play whatever file of that name is here
    const unlisted = engineOf(track) === 'strudel' && sampleShare.unlistedSamples(track.audioCode, sampleShare.manifestSampleRefs(manifest, track.id));
    if (unlisted) {
      results.errors.push({ id: track.id, error: unlisted });
      continue;
    }

    // An unsigned track is only an error while signatures are required
    const verdict = memorySigningService.isSigned(track)
      ? memorySigningService.verifyMemorySignature(track, {
        contentHash,
        digest: binding.itemHashes && digest,
        signingWallet: manifest.signingWallet
      })
      : { valid: !requireSignatures, error: 'Track not signed' };
    if (!verdict.valid) {
      results.signatureErrors.push({ id: track.id, error: verdict.error || 'Invalid signature' });
      if (requireSignatures) continue;
    }

    if (pending >= MAX_PENDING_REVIEW) {
      results.errors.push({ id: track.id, error: `${MAX_PENDING_REVIEW} tracks are already waiting for review: approve or delete some first` });
      continue;
    }

    const metadata = importMetadata(track, {
      sourceServerId,
      importedBy: federation.identity.serverId,
      signer: verdict.valid ? verdict.signer : null
    });
    // The sample files the code uses come along; the code then names them where they were kept
    let code = track.audioCode;
    let addedSamples = [];
    const sampleRefs = sampleShare.manifestSampleRefs(manifest, track.id);
    if (sampleRefs.length && !options.dryRun) {
      const received = await sampleShare.receiveSamples(code, sampleRefs, { fetchBytes: fetchSample, budget: sampleBudget });
      if (received.refused) {
        results.errors.push({ id: track.id, error: received.refused });
        await getAudioSamples().removeUnused(received.added);
        continue;
      }
      code = received.code;
      addedSamples = received.added;
      if (received.samples.length) metadata.provenance.samples = received.samples;
    }

    const stored = options.dryRun || await libraryService.addTrack(localId, code, metadata).catch(async err => {
      results.errors.push({ id: track.id, error: err.message });
      await getAudioSamples().removeUnused(addedSamples);
      return null;
    });

    if (stored) {
      results.imported++;
      pending++;
      existingHashes.add(contentHash);
      existingIds.add(localId);
    }
  }

  // Files earlier tracks from this server did not get: from this export's files or the server itself
  if (!options.dryRun) {
    results.samplesFilled = await fillMissingFrom(sourceServerId, { fetchSample, budget: sampleBudget });
  }

  // Update sync state
  if (!options.dryRun && results.imported > 0) {
    const previous = await getSyncState(sourceServerId);
    await updateSyncState(sourceServerId, {
      lastSync: new Date().toISOString(),
      tracksImported: (previous?.tracksImported || 0) + results.imported,
      lastManifest: { count: tracks.length, exportedAt: isoDate(manifest.exportedAt) }
    });
  }

  return {
    success: true,
    dryRun: options.dryRun || false,
    source: sourceServerId,
    ...results,
    signatureErrors: results.signatureErrors.length > 0 ? results.signatureErrors : undefined
  };
}

// Runs fn when no import runs (and holds imports off meanwhile): deleting a track must not pull it from
// under an import that is fetching its files
const withImportLock = (fn) => withLock('federation:audio-import', fn);

// Fills in the sample files the tracks from `sourceServerId` lack (provenance.samples entries without
// storedAs), within the budget -> how many files arrived
async function fillMissingFrom(sourceServerId, { fetchSample, budget, trackIds = null }) {
  let filled = 0;
  const tracks = (await libraryService.getAllTracks()).filter(t => t.provenance?.sourceServerId === sourceServerId &&
    (!trackIds || trackIds.includes(t.id)) && sampleShare.missingSamples(t).length);
  for (const entry of tracks) {
    if (Date.now() >= budget.deadline) break;
    // Gone since the list was read (deleted outside the import lock): nothing to fill
    const track = await libraryService.getTrackById(entry.id);
    if (!track?.provenance?.samples) continue;
    const result = await sampleShare.fillMissingSamples(track, { fetchBytes: fetchSample, budget });
    if (!result.added.length && result.samples.every((s, i) => s.error === track.provenance.samples[i].error)) continue;
    // A track that went while its files were fetched takes them with it, as a deleted track's would
    const saved = await libraryService.updateTrackMetadata(track.id, { provenanceSamples: result.samples }).then(() => true, () => false);
    if (!saved) {
      await getAudioSamples().removeUnused(result.added);
      continue;
    }
    filled += result.filled;
  }
  return filled;
}

/**
 * Fetches again, from the server it came from, the sample files a peer's track did not get (the owner's
 * button on the track's page) -> { success, filled, samples }
 */
const refetchTrackSamples = (trackId) => withImportLock(async () => {
  const track = await libraryService.getTrackById(trackId);
  if (!track) throw new HttpError(404, 'Track not found');
  const sourceServerId = track.provenance?.sourceServerId;
  if (track.source !== 'federation' || !sampleShare.missingSamples(track).length) {
    throw new HttpError(409, 'This track lacks no sample files a peer could send');
  }
  const federation = getFederationService();
  const peer = federation.getPeer(sourceServerId);
  if (!peer || peer.trustLevel === 'blocked') throw new HttpError(409, `${sourceServerId} is not a peer this server fetches from`);
  // The owner's switch for imports holds for fetching their files too
  if (process.env.FEDERATION_REQUIRE_VERIFIED_PEERS === 'true' && !['verified', 'trusted'].includes(peer.trustLevel)) {
    throw new HttpError(409, `Peer ${sourceServerId} is not verified or trusted`);
  }
  const library = await libraryService.getAllTracks();
  const budget = sampleShare.importBudget({
    pendingPeerBytes: sampleShare.pendingSampleBytes(library, sourceServerId, libraryService.needsReview)
  });
  const fetchSample = sampleFetcher(federation, sourceServerId, false);
  const filled = await fillMissingFrom(sourceServerId, { fetchSample, budget, trackIds: [trackId] });
  const updated = await libraryService.getTrackById(trackId);
  return { success: true, filled, samples: updated.provenance.samples };
});

// Imports run one at a time, however they arrive (sync, relayed push, upload): a peer cannot make this
// server fetch for many imports at once, and the review-queue and sample quotas are counted once each
const importTracks = (exportData, options) => withImportLock(() => importTracksNow(exportData, options));

/**
 * Delta sync with a specific peer
 */
async function deltaSync(peerId) {
  const federation = getFederationService();
  const { peer, error } = federation.syncSource(peerId);
  if (error) return { success: false, error };

  const syncState = await getSyncState(peerId);
  const since = syncState?.lastSync || null;

  // Request export from peer with signed identity proof
  const response = await peerRequest(peer.endpoint, '/api/federation/audio/export', {
    body: { since, requesterId: federation.identity.serverId },
    signedBy: federation,
    audience: peer.serverId,
    timeout: 60000
  });

  if (!response.ok) {
    return { success: false, error: response.error || 'Failed to fetch from peer' };
  }

  const data = response.data;
  if (!data?.success) {
    return { success: false, error: data?.error };
  }

  // The export must be the one this peer made
  return importTracks(data.data, { skipDuplicates: true, expectedSource: peerId });
}

/**
 * Get sync statistics
 */
async function getStats() {
  const allTracks = await libraryService.getAllTracks();
  const federatedTracks = allTracks.filter(t => t.source === 'federation');

  const bySource = {};
  for (const t of federatedTracks) {
    const src = t.provenance?.sourceServerId || 'unknown';
    bySource[src] = (bySource[src] || 0) + 1;
  }

  const syncStates = await loadSyncState();

  return {
    totalLocal: allTracks.length,
    totalFederated: federatedTracks.length,
    bySource,
    syncStates
  };
}

module.exports = {
  exportTracks,
  importTracks,
  deltaSync,
  getStats,
  getSyncState,
  updateSyncState,
  getExistingContentHashes,
  exportableSample,
  refetchTrackSamples,
  withImportLock,
  contentHashOfCode,
  trackDigest
};
