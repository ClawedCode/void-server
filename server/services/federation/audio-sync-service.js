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
const walletService = require('../wallet/wallet-service');
const memorySigningService = require('./memory-signing-service');
const { writeJsonAtomic } = require('../../lib/atomic-json');
const { peerRequest } = require('./peer-http');
const { isSafeId } = require('../../lib/safe-path');
const { LIMITS } = require('../../lib/audio-render/validate');

const SYNC_STATE_PATH = dataPath('audio', 'sync-state.json');
// Tracks from peers that may wait for review at once; further ones are refused, never pushed out unseen
const MAX_PENDING_REVIEW = 200;
const CONTENT_HASH = /^[a-f0-9]{64}$/;

const isContentHash = (value) => typeof value === 'string' && CONTENT_HASH.test(value);
const list = (value) => (Array.isArray(value) ? value : []);
// An ISO timestamp for a date another server sent, or now when it is not a date
const isoDate = (value) => {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return new Date(Number.isNaN(time) ? Date.now() : time).toISOString();
};

/**
 * Generate content hash for deduplication
 * Uses SHA-256 of fingerprint data (musical structure, not raw code)
 */
function generateAudioContentHash(track) {
  const fp = track.fingerprint;
  const content = {
    mood: track.mood,
    structuralHash: fp?.structuralHash || '',
    codeLength: fp?.codeLength || 0,
    bpm: fp?.bpm || 0,
    synthTypes: list(fp?.synthTypes).map(s => s?.type || s).sort(),
    effectTypes: list(fp?.effectTypes).map(e => e?.type || e).sort()
  };
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

// The hash peers know a track by: the one it arrived with, or the hash of its own fingerprint. A track
// that goes out again keeps its hash, so the server it came from recognises it.
const contentHashOf = (track) =>
  (isContentHash(track.provenance?.contentHash) ? track.provenance.contentHash : generateAudioContentHash(track));

/**
 * Normalize track for federation export
 * Strips local fields, adds federation metadata
 */
function normalizeTrackForExport(track, audioCode, sourceServerId) {
  return {
    id: track.id,
    mood: track.mood,
    fingerprint: track.fingerprint || null,
    audioCode,
    generatedAt: track.generatedAt,
    source: track.source,
    federation: {
      sourceServerId,
      contentHash: contentHashOf(track),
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
 * Get content hashes of all local tracks for deduplication
 */
async function getExistingContentHashes() {
  return new Set((await libraryService.getAllTracks()).map(contentHashOf));
}

/**
 * Export tracks for federation sharing
 */
async function exportTracks(options = {}) {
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
  for (const track of tracks) {
    const full = await libraryService.getTrackById(track.id);
    if (!full?.audioCode || libraryService.needsReview(full)) continue;
    exportedTracks.push(normalizeTrackForExport(full, full.audioCode, sourceServerId));
  }

  // Sign if requested
  const shouldSign = options.sign !== false;
  let signingWallet = options.signingWallet;
  let signingErrors = [];

  if (shouldSign) {
    if (!signingWallet) {
      const groups = walletService.getWalletGroups();
      if (groups?.length && groups[0].addresses?.length) {
        signingWallet = groups[0].addresses[0].publicKey;
      }
    }

    if (signingWallet) {
      const signResult = memorySigningService.signMemoriesForExport(exportedTracks, signingWallet);
      // Replace tracks with signed versions
      exportedTracks.length = 0;
      exportedTracks.push(...signResult.signed);
      signingErrors = signResult.errors;
    }
  }

  // Create manifest
  const manifest = {
    version: '1.0',
    type: 'audio',
    sourceServerId,
    sourcePublicKey: federation.identity.publicKey,
    signingWallet: signingWallet || null,
    signed: shouldSign && !!signingWallet,
    exportedAt: new Date().toISOString(),
    filters: options,
    count: exportedTracks.length,
    contentHashes: exportedTracks.map(t => t.federation.contentHash)
  };

  const signature = federation.sign(manifest);

  return {
    manifest,
    signature,
    tracks: exportedTracks,
    signingErrors: signingErrors.length > 0 ? signingErrors : undefined
  };
}

/**
 * Import tracks from another server. The manifest must be signed by a known peer that is not blocked (or
 * by this server); each track must be well formed and, unless FEDERATION_REQUIRE_SIGNATURES=false, carry a
 * valid signature of its content hash, as imported memories must. Imported tracks wait for the owner's review.
 */
async function importTracks(exportData, options = {}) {
  const federation = getFederationService();
  const { manifest, signature, tracks } = exportData || {};
  if (typeof manifest?.sourceServerId !== 'string' || !Array.isArray(tracks)) {
    return { success: false, error: 'exportData needs a manifest and a list of tracks' };
  }
  const sourceServerId = manifest.sourceServerId;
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

  const library = await libraryService.getAllTracks();
  const existingHashes = new Set(library.map(contentHashOf));
  const existingIds = new Set(library.map(t => t.id));
  let pending = library.filter(libraryService.needsReview).length;
  const results = { imported: 0, skipped: 0, duplicates: [], errors: [], signatureErrors: [] };

  for (const track of tracks) {
    const problem = trackProblem(track);
    if (problem) {
      // Reported as text, clipped: the id may be anything
      results.errors.push({ id: String(track?.id).slice(0, 80), error: problem });
      continue;
    }

    const contentHash = track.federation.contentHash;
    const localId = localTrackId(sourceServerId, track.id);

    if (existingHashes.has(contentHash) || existingIds.has(localId)) {
      results.skipped++;
      results.duplicates.push({ id: track.id, contentHash, reason: 'Content already exists' });
      continue;
    }

    // An unsigned track is only an error while signatures are required
    const verdict = memorySigningService.isSigned(track)
      ? memorySigningService.verifyMemorySignature(track)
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
    const stored = options.dryRun || await libraryService.addTrack(localId, track.audioCode, metadata).catch(err => {
      results.errors.push({ id: track.id, error: err.message });
      return null;
    });

    if (stored) {
      results.imported++;
      pending++;
      existingHashes.add(contentHash);
      existingIds.add(localId);
    }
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
    timeout: 60000
  });

  if (!response.ok) {
    return { success: false, error: response.error || 'Failed to fetch from peer' };
  }

  const data = response.data;
  if (!data?.success) {
    return { success: false, error: data?.error };
  }

  return importTracks(data.data, { skipDuplicates: true });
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
  getExistingContentHashes
};
