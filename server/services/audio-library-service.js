/**
 * Audio Library Service
 *
 * Manages the audio track library - CRUD operations for generated tracks.
 */

const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');
const { dataPath } = require('../utils/data-dir');
const { writeJsonAtomic, writeFileAtomic } = require('../lib/atomic-json');
const { assertSafeId, isSafeId, resolveInside } = require('../lib/safe-path');
const { HttpError } = require('../lib/http-error');
const { extractAudioFingerprint } = require('../utils/audio-fingerprint');
const { DEFAULT_ENGINE, engineOf, assertEngineId } = require('../lib/audio-render/engines');
const { LIMITS } = require('../lib/audio-render/validate');

const LIBRARY_DIR = dataPath('audio', 'library');
const INDEX_PATH = path.join(LIBRARY_DIR, 'index.json');
// Rendered audio for a track sits next to its metadata as <trackId>.<ext>
const AUDIO_EXTENSIONS = ['wav', 'flac', 'mp3', 'ogg', 'opus', 'm4a', 'aac'];
const AUDIO_CONTENT_TYPES = { wav: 'audio/wav', flac: 'audio/flac', mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac' };
const TEMPLATE_DIR = path.join(__dirname, '../../data_template/audio/library');

// Every file of a track is LIBRARY_DIR/<trackId>.<ext>, and ids arrive in request paths, request bodies and
// (for imported tracks) from other servers. So each function below that takes an id builds its paths here:
// an id that is not one plain path segment ([A-Za-z0-9_-], lib/safe-path.js) answers 400, whatever the
// caller checked.
const trackFile = (trackId, ext) => resolveInside(LIBRARY_DIR, `${assertSafeId(trackId, 'track id')}.${ext}`);

// A mood is a label (a mood slug, or free text on older tracks) and a key of index.moods, never a path
const MOOD_LABEL = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,79}$/;
const isMood = (mood) => typeof mood === 'string' && MOOD_LABEL.test(mood);
const assertMood = (mood) => {
  if (!isMood(mood)) throw new HttpError(400, 'Invalid mood');
  return mood;
};

// index.moods[slug] when the index really has that entry (a slug such as "constructor" must not find
// Object.prototype's)
const moodStats = (index, slug) => (Object.hasOwn(index.moods, slug) ? index.moods[slug] : undefined);

// Counts one more track in a mood, creating its entry when it is new
function countInMood(index, slug) {
  if (!moodStats(index, slug)) {
    index.moods[slug] = {
      slug,
      trackCount: 0,
      averageRating: 0,
      lastUpdated: new Date().toISOString(),
    };
  }
  index.moods[slug].trackCount++;
}

// A track received from a peer is code nobody here wrote. It is stored, listed and readable, but it is not
// played, rendered or exported again until the owner approves it (approveTrack). Tracks imported before
// reviews existed have no `review` and wait like the rest.
const needsReview = (track) => track?.source === 'federation' && track.review?.status !== 'approved';

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// Sources whose code was received rather than written here, and what native SuperCollider calls them
const RECEIVED_SOURCES = { federation: 'peer', training: 'ai' };

/**
 * Where a track's current code came from, from its stored metadata and the code itself: 'owner' when the
 * owner wrote the track (source 'manual') or saved code of their own (ownerCodeSha256, set by
 * updateTrackCode only when the saved code differs from every code the track received: saving received
 * code unchanged does not make it the owner's), 'peer' for a track from another server ('federation'),
 * 'ai' for generated tracks ('training'), else 'unknown' (shipped templates, older sources). Native
 * SuperCollider runs only 'owner' code (ADR 0015).
 */
const codeOrigin = (track, code) => {
  if (typeof code === 'string' && track?.ownerCodeSha256 && track.ownerCodeSha256 === sha256(code)) return 'owner';
  if (RECEIVED_SOURCES[track?.source]) return RECEIVED_SOURCES[track.source];
  if (track?.source === 'manual') return 'owner';
  return 'unknown';
};

// A track as the API shows it: `engine` always set and, with its code, where that code came from
// (codeOrigin, derived: the Audio pages explain a native SuperCollider refusal with it; never read back)
const withEngine = (track, code) => ({
  ...track,
  engine: engineOf(track),
  ...(typeof code === 'string' ? { codeOrigin: codeOrigin(track, code) } : {}),
});

// The fingerprint (tempo, instruments, effects) is read from Tone.js code; other engines' code has none
const fingerprintOf = (code, engine) => (engine === DEFAULT_ENGINE ? extractAudioFingerprint(code) : null);

const assertCode = (code) => {
  if (typeof code !== 'string' || !code.trim()) throw new HttpError(400, 'code must be a non-empty string');
  if (Buffer.byteLength(code, 'utf8') > LIMITS.maxCodeBytes) throw new HttpError(400, `code must be at most ${LIMITS.maxCodeBytes / 1024} KB`);
  return code;
};

let bootstrapComplete = false;

/**
 * Bootstrap the audio library from data_template if empty
 * Copies template tracks on first access (copy-on-first-access pattern)
 */
async function ensureLibrary() {
  if (bootstrapComplete) return;
  bootstrapComplete = true;

  // If library index exists and has tracks, nothing to do
  const indexExists = await fs.access(INDEX_PATH).then(() => true).catch(() => false);
  if (indexExists) {
    const content = await fs.readFile(INDEX_PATH, 'utf-8');
    const index = JSON.parse(content);
    if (index.tracks?.length > 0) return;
  }

  // Check if template exists
  const templateIndex = path.join(TEMPLATE_DIR, 'index.json');
  const templateExists = await fs.access(templateIndex).then(() => true).catch(() => false);
  if (!templateExists) return;

  // Create library directory
  await fs.mkdir(LIBRARY_DIR, { recursive: true });

  // Read template index
  const templateContent = await fs.readFile(templateIndex, 'utf-8');
  const template = JSON.parse(templateContent);

  // Copy index
  await fs.writeFile(INDEX_PATH, templateContent, 'utf-8');

  // Copy all track files (.json and .js)
  let copied = 0;
  for (const track of template.tracks) {
    const jsonSrc = path.join(TEMPLATE_DIR, `${track.id}.json`);
    const jsSrc = path.join(TEMPLATE_DIR, `${track.id}.js`);
    const jsonDest = path.join(LIBRARY_DIR, `${track.id}.json`);
    const jsDest = path.join(LIBRARY_DIR, `${track.id}.js`);

    const jsonExists = await fs.access(jsonSrc).then(() => true).catch(() => false);
    const jsExists = await fs.access(jsSrc).then(() => true).catch(() => false);

    if (jsonExists) await fs.copyFile(jsonSrc, jsonDest);
    if (jsExists) await fs.copyFile(jsSrc, jsDest);
    copied++;
  }

  console.log(`🎵 Bootstrapped audio library with ${copied} template tracks`);
}

/**
 * Load the entire audio library index
 * @returns {Promise<object>} - { tracks: [], moods: {}, lastUpdated, version }
 */
async function loadIndex() {
  await ensureLibrary();

  const indexExists = await fs.access(INDEX_PATH).then(() => true).catch(() => false);
  if (!indexExists) {
    return {
      tracks: [],
      moods: {},
      lastUpdated: null,
      version: 2,
    };
  }

  const content = await fs.readFile(INDEX_PATH, 'utf-8');
  return JSON.parse(content);
}

/**
 * Save the audio library index
 * @param {object} index - Index object to save
 */
async function saveIndex(index) {
  index.lastUpdated = new Date().toISOString();
  await writeJsonAtomic(INDEX_PATH, index);
}

/**
 * Get all tracks with optional filtering
 * @param {object} filters - { mood, rating, used, favorite }
 * @returns {Promise<Array>} - Array of track metadata
 */
async function getAllTracks(filters = {}) {
  const index = await loadIndex();
  let tracks = index.tracks;

  if (filters.mood) {
    tracks = tracks.filter(t => t.mood === filters.mood);
  }

  if (filters.rating) {
    tracks = tracks.filter(t => t.rating >= filters.rating);
  }

  if (filters.used !== undefined) {
    if (filters.used) {
      tracks = tracks.filter(t => t.usedInPosts && t.usedInPosts.length > 0);
    } else {
      tracks = tracks.filter(t => !t.usedInPosts || t.usedInPosts.length === 0);
    }
  }

  if (filters.favorite !== undefined) {
    tracks = tracks.filter(t => t.favorite === filters.favorite);
  }

  return tracks.map(track => withEngine(track));
}

/**
 * Get a single track by ID with full metadata and audio code
 * @param {string} trackId - Track ID
 * @returns {Promise<object|null>} - Track metadata with audioCode and fingerprint
 */
async function getTrackById(trackId) {
  // Try to load full metadata from individual .json file
  const metaPath = trackFile(trackId, 'json');
  const metaExists = await fs.access(metaPath).then(() => true).catch(() => false);

  let track = null;

  if (metaExists) {
    const metaContent = await fs.readFile(metaPath, 'utf-8');
    track = JSON.parse(metaContent);
  } else {
    // Fall back to index
    const index = await loadIndex();
    track = index.tracks.find(t => t.id === trackId);
  }

  if (!track) {
    return null;
  }

  // Load audio code
  const audioPath = trackFile(trackId, 'js');
  const audioExists = await fs.access(audioPath).then(() => true).catch(() => false);

  if (audioExists) {
    const audioCode = await fs.readFile(audioPath, 'utf-8');
    return {
      ...withEngine(track, audioCode),
      audioCode,
    };
  }

  return withEngine(track);
}

/**
 * Find a track's rendered audio: the first <trackId>.<ext> in AUDIO_EXTENSIONS order that is a file
 * @param {string} trackId - Track ID
 * @returns {Promise<{ file: string, ext: string, size: number }|null>}
 */
async function findTrackAudio(trackId) {
  for (const ext of AUDIO_EXTENSIONS) {
    const file = trackFile(trackId, ext);
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.isFile()) return { file, ext, size: stat.size };
  }
  return null;
}

/**
 * Update track mood classification
 * @param {string} trackId - Track ID
 * @param {string} newMood - New mood slug
 * @returns {Promise<object>} - Updated track
 */
async function updateTrackMood(trackId, newMood) {
  const metaPath = trackFile(trackId, 'json');
  assertMood(newMood);
  const index = await loadIndex();
  const trackIndex = index.tracks.findIndex(t => t.id === trackId);

  if (trackIndex === -1) {
    throw new HttpError(404, 'Track not found');
  }

  const oldMood = index.tracks[trackIndex].mood;
  index.tracks[trackIndex].mood = newMood;

  // Update mood stats
  const oldStats = moodStats(index, oldMood);
  if (oldStats) oldStats.trackCount--;
  countInMood(index, newMood);

  await saveIndex(index);

  // Update individual metadata file
  await writeJsonAtomic(metaPath, index.tracks[trackIndex]);

  console.log(`✅ Reclassified track ${trackId} from ${oldMood} to ${newMood}`);

  return index.tracks[trackIndex];
}

/**
 * Update track metadata (rating, feedback, favorite)
 * @param {string} trackId - Track ID
 * @param {object} updates - Fields to update
 * @returns {Promise<object>} - Updated track
 */
async function updateTrackMetadata(trackId, updates) {
  const metaPath = trackFile(trackId, 'json');
  const index = await loadIndex();
  const trackIndex = index.tracks.findIndex(t => t.id === trackId);

  if (trackIndex === -1) {
    throw new HttpError(404, 'Track not found');
  }

  const track = index.tracks[trackIndex];

  // Update fields
  if (updates.rating !== undefined) {
    track.rating = updates.rating;
  }

  if (updates.favorite !== undefined) {
    track.favorite = updates.favorite;
  }

  if (updates.feedback) {
    track.feedback = {
      ...track.feedback,
      ...updates.feedback,
    };
  }

  if (updates.fingerprint !== undefined) {
    track.fingerprint = updates.fingerprint;
  }

  // The last offline render: file, settings and audio check result (audio-render-service.js)
  if (updates.render) {
    track.render = updates.render;
  }

  // The owner's decision on a track received from a peer (approveTrack)
  if (updates.review) {
    track.review = updates.review;
  }

  // What became of the sample files a peer's track came with, after fetching missing ones again
  if (updates.provenanceSamples && track.provenance) {
    track.provenance = { ...track.provenance, samples: updates.provenanceSamples };
  }

  // New code was saved (updateTrackCode)
  if (updates.engine) {
    track.engine = updates.engine;
  }
  if (updates.codeUpdatedAt) {
    track.codeUpdatedAt = updates.codeUpdatedAt;
  }
  // Which code the track received (federation, training) and which saved code is the owner's (codeOrigin)
  if (updates.receivedCodeSha256) {
    track.receivedCodeSha256 = updates.receivedCodeSha256;
  }
  if (updates.ownerCodeSha256 !== undefined) {
    track.ownerCodeSha256 = updates.ownerCodeSha256;
  }

  // Recalculate mood average rating if rating changed
  if (updates.rating !== undefined && moodStats(index, track.mood)) {
    const moodTracks = index.tracks.filter(t => t.mood === track.mood);
    const ratedTracks = moodTracks.filter(t => t.rating !== null);
    if (ratedTracks.length > 0) {
      const sum = ratedTracks.reduce((acc, t) => acc + t.rating, 0);
      index.moods[track.mood].averageRating = sum / ratedTracks.length;
    }
  }

  await saveIndex(index);

  // Update individual metadata file
  await writeJsonAtomic(metaPath, track);

  return track;
}

/**
 * Approve a track received from a peer, so it can be played, rendered and exported like the owner's own.
 * Its fingerprint is taken from its code here, as for a track saved locally, never from the sender.
 * @param {string} trackId - Track ID
 * @returns {Promise<object>} - Updated track
 */
async function approveTrack(trackId) {
  const track = await getTrackById(trackId);
  if (!track) throw new HttpError(404, 'Track not found');
  if (!needsReview(track)) throw new HttpError(409, 'This track is not waiting for review');

  const approved = await updateTrackMetadata(trackId, {
    review: { status: 'approved', approvedAt: new Date().toISOString() },
    fingerprint: fingerprintOf(track.audioCode, track.engine),
  });
  console.log(`✅ Approved track ${trackId} from ${track.provenance?.sourceServerId || 'a peer'}`);
  return approved;
}

/**
 * Delete a track from the library
 * @param {string} trackId - Track ID
 */
async function deleteTrack(trackId) {
  const index = await loadIndex();
  const trackIndex = index.tracks.findIndex(t => t.id === trackId);

  if (trackIndex === -1) {
    assertSafeId(trackId, 'track id');
    throw new HttpError(404, 'Track not found');
  }

  // An index entry whose id is not a safe file name (left by an import from before ids were checked) can
  // still be removed: only the entry goes, no path is built from its id
  const files = isSafeId(trackId) ? ['json', 'js', ...AUDIO_EXTENSIONS].map(ext => trackFile(trackId, ext)) : [];

  const track = index.tracks[trackIndex];

  // Update mood stats
  const stats = moodStats(index, track.mood);
  if (stats) stats.trackCount--;

  // Remove from index
  index.tracks.splice(trackIndex, 1);

  await saveIndex(index);

  // Delete files
  await Promise.all(files.map(file => fs.rm(file, { force: true })));

  console.log(`🗑️ Deleted track ${trackId}`);
  return track;
}

// A new track's metadata, with the defaults for anything metadata leaves out
function newTrack(trackId, metadata) {
  return {
    id: assertSafeId(trackId, 'track id'),
    engine: assertEngineId(metadata.engine || DEFAULT_ENGINE),
    mood: assertMood(metadata.mood || 'content-aware'),
    fingerprint: metadata.fingerprint || null,
    rating: metadata.rating || null,
    feedback: metadata.feedback || {
      winner: null,
      text: '',
      criteria: {
        vibeAccuracy: null,
        mixingQuality: null,
        arrangement: null,
        instrumentation: null,
      },
    },
    usedInPosts: metadata.usedInPosts || [],
    generatedAt: metadata.generatedAt || new Date().toISOString(),
    source: metadata.source || 'manual',
    favorite: metadata.favorite || false,
    ...(metadata.render ? { render: metadata.render } : {}),
    // Where a track from another server came from, and whether the owner has approved it
    ...(metadata.provenance ? { provenance: metadata.provenance } : {}),
    ...(metadata.review ? { review: metadata.review } : {}),
    // The hash of the code as received (codeOrigin), set by addTrack for federation and training tracks
    ...(metadata.receivedCodeSha256 ? { receivedCodeSha256: metadata.receivedCodeSha256 } : {}),
  };
}

// Adds the track to the index (refusing a duplicate id), counts it in its mood, then writes its own files
// with writeFiles() and its metadata file
async function insertTrack(track, writeFiles) {
  const index = await loadIndex();
  if (index.tracks.find(t => t.id === track.id)) {
    throw new Error(`Track ${track.id} already exists`);
  }

  await fs.mkdir(LIBRARY_DIR, { recursive: true });
  await writeFiles();

  index.tracks.push(track);
  countInMood(index, track.mood);

  await saveIndex(index);
  await writeJsonAtomic(trackFile(track.id, 'json'), track);
  return track;
}

/**
 * Add a new track to the library
 * @param {string} trackId - Track ID
 * @param {string} audioCode - Tone.js code
 * @param {object} metadata - Track metadata
 * @returns {Promise<object>} - Created track
 */
async function addTrack(trackId, audioCode, metadata) {
  const received = RECEIVED_SOURCES[metadata.source] ? { receivedCodeSha256: [sha256(audioCode)] } : {};
  const track = await insertTrack(newTrack(trackId, { ...metadata, ...received }), () =>
    fs.writeFile(trackFile(trackId, 'js'), audioCode, 'utf-8')
  );
  console.log(`✅ Added track ${trackId} to library`);
  return track;
}

/**
 * Create a track from code the owner wrote (Audio › Library, New track)
 * @param {object} input - { code, engine, mood }
 * @returns {Promise<object>} - Created track
 */
async function createTrack({ code, engine = DEFAULT_ENGINE, mood } = {}) {
  assertCode(code);
  assertEngineId(engine);
  const date = new Date().toISOString().slice(0, 10);
  const trackId = `${engine}-${date}-${crypto.randomBytes(3).toString('hex')}`;
  return withEngine(await addTrack(trackId, code, {
    engine,
    mood: mood || 'content-aware',
    fingerprint: fingerprintOf(code, engine),
    source: 'manual',
  }), code);
}

/**
 * Replace a track's code (and engine). A track waiting for review, or an audio-only one, has no code to
 * edit here. The last render stays, with the hash of the code it came from (render.codeSha256).
 * @param {string} trackId - Track ID
 * @param {object} input - { code, engine? }
 * @returns {Promise<object>} - Updated track
 */
async function updateTrackCode(trackId, { code, engine } = {}) {
  assertCode(code);
  const track = await getTrackById(trackId);
  if (!track) throw new HttpError(404, 'Track not found');
  if (needsReview(track)) throw new HttpError(409, 'This track came from a peer and is waiting for review: approve it first');
  if (typeof track.audioCode !== 'string') throw new HttpError(409, 'This track has audio but no code to edit');
  const nextEngine = engine === undefined ? track.engine : assertEngineId(engine);
  // The code a received track came with; a track received before these hashes were kept counts the code it
  // has now as received (its first save may have been the owner's, but nothing can tell)
  const received = track.receivedCodeSha256 || (RECEIVED_SOURCES[track.source] ? [sha256(track.audioCode)] : []);
  const hash = sha256(code);
  await writeFileAtomic(trackFile(trackId, 'js'), code);
  const updated = await updateTrackMetadata(trackId, {
    engine: nextEngine,
    fingerprint: fingerprintOf(code, nextEngine),
    codeUpdatedAt: new Date().toISOString(),
    ...(received.length ? { receivedCodeSha256: received } : {}),
    // Saving received code unchanged does not make it the owner's
    ownerCodeSha256: received.includes(hash) ? null : hash,
  });
  console.log(`✏️ Saved new code for track ${trackId} (${nextEngine})`);
  return { ...withEngine(updated, code), audioCode: code };
}

/**
 * Add an audio-only track (no Tone.js code): the WAV is written atomically as <trackId>.wav
 * @param {string} trackId - Track ID
 * @param {Buffer} wav - WAV bytes
 * @param {object} metadata - Track metadata (source, render, ...)
 * @returns {Promise<object>} - Created track
 */
async function addAudioTrack(trackId, wav, metadata) {
  const track = await insertTrack(newTrack(trackId, metadata), () =>
    writeFileAtomic(trackFile(trackId, 'wav'), wav)
  );
  console.log(`✅ Added audio track ${trackId} to library (${wav.length} bytes)`);
  return track;
}

/**
 * Generate a unique track ID
 * @param {string} sessionId - Training session ID
 * @param {number} index - Track index in batch
 * @returns {string} - Track ID
 */
function generateTrackId(sessionId, index) {
  const date = new Date().toISOString().slice(0, 10);
  return `training-${date}-${sessionId}-${String(index).padStart(3, '0')}`;
}

/**
 * Generate a session ID
 * @returns {string} - Session ID (6 char hex)
 */
function generateSessionId() {
  return Math.random().toString(16).slice(2, 8);
}

module.exports = {
  getAllTracks,
  getTrackById,
  findTrackAudio,
  updateTrackMood,
  updateTrackMetadata,
  approveTrack,
  needsReview,
  codeOrigin,
  isMood,
  deleteTrack,
  addTrack,
  addAudioTrack,
  createTrack,
  updateTrackCode,
  generateTrackId,
  generateSessionId,
  LIBRARY_DIR,
  AUDIO_CONTENT_TYPES,
};
