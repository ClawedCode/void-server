/**
 * Audio Routes
 *
 * Handles mood management, audio library, and training endpoints.
 */

const express = require('express');
const router = express.Router();
const moodLoader = require('../services/mood-loader');
const libraryService = require('../services/audio-library-service');
const soundtrackAnalysis = require('../services/soundtrack-analysis-service');
const { extractAudioFingerprint } = require('../utils/audio-fingerprint');
const { HttpError } = require('../lib/http-error');
const audit = require('../services/audit-log');
const { getAudioSamples } = require('../services/audio-samples-service');
const { broughtFiles } = require('../services/federation/audio-sample-share');
const audioSyncService = require('../services/federation/audio-sync-service');

// Every answer is { success: true, ... }; a failure is { success: false, error } with its status
// (an HttpError thrown here reaches the app's error handler).

// ============================================================================
// MOOD ENDPOINTS
// ============================================================================

/**
 * GET /api/audio/moods - List all moods
 */
router.get('/moods', async (req, res) => {
  const moods = await moodLoader.loadMoods();

  // Return array of { value: slug, label: displayName } for UI
  res.json({
    success: true,
    moods: moods.map(m => ({
      value: m.slug,
      label: m.name
    }))
  });
});

/**
 * GET /api/audio/moods/categories - Get moods grouped by category
 */
router.get('/moods/categories', async (req, res) => {
  const categories = await moodLoader.loadCategories();
  res.json({ success: true, categories });
});

/**
 * POST /api/audio/moods/content - Get mood file content
 */
router.post('/moods/content', async (req, res) => {
  const { moodSlug } = req.body;

  if (!moodSlug) throw new HttpError(400, 'moodSlug required');

  const content = await moodLoader.getMoodContent(moodSlug);
  if (!content) throw new HttpError(404, 'Mood file not found');

  res.json({ success: true, content, slug: moodSlug });
});

/**
 * POST /api/audio/moods/update - Update mood file content
 */
router.post('/moods/update', async (req, res) => {
  const { moodSlug, content } = req.body;

  if (!moodSlug) throw new HttpError(400, 'moodSlug required');
  if (!content) throw new HttpError(400, 'content required');

  const success = await moodLoader.updateMoodContent(moodSlug, content);
  if (!success) throw new HttpError(404, 'Mood file not found');

  res.json({ success: true, slug: moodSlug });
});

/**
 * GET /api/audio/moods/:slug/preview - Get mood preview code for playback
 */
router.get('/moods/:slug/preview', async (req, res) => {
  const content = await moodLoader.getMoodContent(req.params.slug);
  if (!content) throw new HttpError(404, 'Mood file not found');

  // Extract Tone.js example code from markdown (look for initToneJsEngine pattern)
  const match = content.match(/```javascript\s*\n([\s\S]*?window\.initToneJsEngine[\s\S]*?)```/);
  if (!match) throw new HttpError(404, 'No preview code found in mood file');

  res.json({ success: true, slug: req.params.slug, previewCode: match[1].trim() });
});

// ============================================================================
// LIBRARY ENDPOINTS
// ============================================================================

/**
 * GET /api/audio/library - Get all tracks with optional filters
 */
router.get('/library', async (req, res) => {
  const { mood, rating, used, favorite } = req.query;

  const filters = {};
  if (mood) filters.mood = mood;
  if (rating) filters.rating = parseInt(rating);
  if (used !== undefined) filters.used = used === 'true';
  if (favorite !== undefined) filters.favorite = favorite === 'true';

  const tracks = await libraryService.getAllTracks(filters);

  res.json({ success: true, tracks });
});

/**
 * POST /api/audio/library - Create a track from code: { code, engine?, mood? } (engine: tone, strudel,
 * supercollider; docs/MEDIA.md "Audio rendering")
 */
router.post('/library', async (req, res) => {
  const { code, engine, mood } = req.body || {};
  const track = await libraryService.createTrack({ code, engine, mood });
  audit.record(req, 'audio.library.create', track.id, { engine: track.engine });
  res.status(201).json({ success: true, track });
});

/**
 * PUT /api/audio/library/:trackId/code - Replace a track's code: { code, engine? }
 */
router.put('/library/:trackId/code', async (req, res) => {
  const { code, engine } = req.body || {};
  const track = await libraryService.updateTrackCode(req.params.trackId, { code, engine });
  audit.record(req, 'audio.library.code', track.id, { engine: track.engine });
  res.json({ success: true, track });
});

/**
 * GET /api/audio/library/:trackId - Get specific track with audio code
 */
router.get('/library/:trackId', async (req, res) => {
  const { trackId } = req.params;

  const track = await libraryService.getTrackById(trackId);

  if (!track) throw new HttpError(404, 'Track not found');

  res.json({ success: true, track });
});

/**
 * GET /api/audio/library/:trackId/analysis - Per-frame level, waveform and band energy of the
 * track's audio file, for audio-reactive visuals (format: docs/DATA.md, Soundtrack analysis)
 */
router.get('/library/:trackId/analysis', async (req, res) => {
  const { cached, analysis } = await soundtrackAnalysis.analyzeTrack(req.params.trackId);
  res.json({ success: true, cached, analysis });
});

/**
 * POST /api/audio/library/:trackId/reclassify - Change track mood
 */
router.post('/library/:trackId/reclassify', async (req, res) => {
  const { trackId } = req.params;
  const { mood } = req.body;

  if (!mood) throw new HttpError(400, 'mood is required');

  const track = await libraryService.updateTrackMood(trackId, mood);

  res.json({ success: true, track });
});

/**
 * POST /api/audio/library/:trackId/update - Update track metadata
 */
router.post('/library/:trackId/update', async (req, res) => {
  const { trackId } = req.params;
  const { rating, feedback, favorite } = req.body;

  const updates = {};
  if (rating !== undefined) updates.rating = rating;
  if (feedback !== undefined) updates.feedback = feedback;
  if (favorite !== undefined) updates.favorite = favorite;

  const track = await libraryService.updateTrackMetadata(trackId, updates);

  res.json({ success: true, track });
});

/**
 * POST /api/audio/library/:trackId/approve - Approve a track received from a peer. Until then its code
 * is shown but not played, rendered or exported (docs/FEDERATION.md, Sharing Audio)
 */
router.post('/library/:trackId/approve', async (req, res) => {
  const track = await libraryService.approveTrack(req.params.trackId);
  audit.record(req, 'audio.library.approve', track.id, { sourceServerId: track.provenance?.sourceServerId });

  res.json({ success: true, track });
});

/**
 * POST /api/audio/library/:trackId/samples/fetch - Fetch again, from the server it came from, the sample
 * files a peer's track did not get (docs/FEDERATION.md, Sample files)
 */
router.post('/library/:trackId/samples/fetch', async (req, res) => {
  const result = await audioSyncService.refetchTrackSamples(req.params.trackId);
  audit.record(req, 'audio.library.samples.fetch', req.params.trackId, { filled: result.filled });

  res.json(result);
});

/**
 * DELETE /api/audio/library/:trackId - Delete track
 */
router.delete('/library/:trackId', async (req, res) => {
  const { trackId } = req.params;

  // Not while an import fetches files for it; sample files a peer's track brought go with it, unless
  // another track uses them
  const removedSamples = await audioSyncService.withImportLock(async () => {
    const track = await libraryService.deleteTrack(trackId);
    return getAudioSamples().removeUnused(broughtFiles(track));
  });
  if (removedSamples.length) console.log(`🗑️ Removed ${removedSamples.length} sample files track ${trackId} brought`);

  res.json({ success: true, removedSamples });
});

// ============================================================================
// TRAINING ENDPOINTS
// ============================================================================

/**
 * POST /api/audio/training/generate-batch - Start batch generation
 */
router.post('/training/generate-batch', async (req, res) => {
  const { moodSlug, count = 3 } = req.body;

  if (!moodSlug) throw new HttpError(400, 'moodSlug is required');
  if (count < 2 || count > 5) throw new HttpError(400, 'count must be between 2 and 5');

  const sessionId = libraryService.generateSessionId();
  const tracks = [];

  for (let i = 0; i < count; i++) {
    const trackId = libraryService.generateTrackId(sessionId, i);
    tracks.push({
      id: trackId,
      status: 'pending',
      sessionId,
    });
  }

  res.json({
    success: true,
    sessionId,
    tracks,
    message: 'Training batch initiated. Use /generate-track endpoint to generate each track.',
  });
});

/**
 * POST /api/audio/training/generate-track - Generate single track (LLM)
 */
router.post('/training/generate-track', async (req, res) => {
  const { moodSlug, trackId, sessionId } = req.body;

  if (!moodSlug || !trackId) throw new HttpError(400, 'moodSlug and trackId are required');

  // Get prompt executor for LLM generation
  const promptExecutor = require('../services/prompt-executor');
  const moodContent = await moodLoader.getMoodContent(moodSlug);

  if (!moodContent) throw new HttpError(404, 'Mood file not found');

  // Load moods to get display name
  const moods = await moodLoader.loadMoods();
  const moodData = moods.find(m => m.slug === moodSlug);
  const moodDisplayName = moodData ? moodData.name : moodSlug;

  // Generate audio with the audio-freeform template
  const result = await promptExecutor.executePrompt('audio-freeform', {
    plan: `Generate a training sample for the ${moodDisplayName} mood. Focus on exploring the characteristic elements and vibe of this style.`,
    moodContent: moodContent,
    videoDuration: 60
  }, { feature: 'audio' });

  // The provider's reason is shown as it is (a thrown 500 would be replaced by a generic message)
  if (!result.success) {
    return res.status(500).json({ success: false, error: result.error || 'Failed to generate audio' });
  }

  // Extract Tone.js code from response
  const codeMatch = result.content.match(/```(?:javascript)?\s*\n([\s\S]*?)```/);
  const audioCode = codeMatch ? codeMatch[1].trim() : result.content;

  res.json({
    success: true,
    trackId,
    sessionId,
    audioCode,
  });
});

/**
 * POST /api/audio/training/save-track - Save generated track to library
 */
router.post('/training/save-track', async (req, res) => {
  const { moodSlug, trackId, audioCode } = req.body;

  if (!moodSlug || !trackId || !audioCode) throw new HttpError(400, 'moodSlug, trackId, and audioCode are required');

  const fingerprint = extractAudioFingerprint(audioCode);

  const track = await libraryService.addTrack(trackId, audioCode, {
    mood: moodSlug,
    fingerprint,
    generatedAt: new Date().toISOString(),
    source: 'training',
  });

  res.json({
    success: true,
    track,
  });
});

/**
 * POST /api/audio/training/feedback - Save rating/feedback
 */
router.post('/training/feedback', async (req, res) => {
  const { moodSlug, trackId, rating, feedback } = req.body;

  if (!moodSlug || !trackId) throw new HttpError(400, 'moodSlug and trackId are required');

  const updates = {};
  if (rating !== undefined) updates.rating = rating;
  if (feedback) {
    updates.feedback = typeof feedback === 'string' ? { text: feedback } : feedback;
  }

  const track = await libraryService.updateTrackMetadata(trackId, updates);

  res.json({
    success: true,
    track,
  });
});

/**
 * POST /api/audio/training/analyze - Analyze feedback for refinements
 */
router.post('/training/analyze', async (req, res) => {
  const { moodSlug, trackIds } = req.body;

  if (!moodSlug) throw new HttpError(400, 'moodSlug is required');

  // Get tracks for analysis
  let tracks;
  if (trackIds && trackIds.length > 0) {
    tracks = await Promise.all(trackIds.map(id => libraryService.getTrackById(id)));
    tracks = tracks.filter(t => t !== null);
  } else {
    tracks = await libraryService.getAllTracks({ mood: moodSlug });
  }

  // Filter to only tracks with ratings
  const ratedTracks = tracks.filter(t => t.rating);

  if (ratedTracks.length === 0) throw new HttpError(400, 'No rated tracks found for analysis');

  // Generate suggestions based on feedback patterns
  const suggestions = generateRefinementSuggestions(ratedTracks);

  res.json({
    success: true,
    totalTracks: tracks.length,
    ratedTracks: ratedTracks.length,
    averageRating: ratedTracks.reduce((sum, t) => sum + t.rating, 0) / ratedTracks.length,
    suggestions,
  });
});

/**
 * POST /api/audio/training/apply-suggestions - Apply refinement suggestions
 */
router.post('/training/apply-suggestions', async (req, res) => {
  const { moodSlug, suggestions } = req.body;

  if (!moodSlug || !suggestions || suggestions.length === 0) throw new HttpError(400, 'moodSlug and suggestions are required');

  let moodContent = await moodLoader.getMoodContent(moodSlug);
  if (!moodContent) throw new HttpError(404, 'Mood file not found');

  // Apply each suggestion
  for (const suggestion of suggestions) {
    moodContent = applySuggestionToContent(moodContent, suggestion);
  }

  // Write updated content
  await moodLoader.updateMoodContent(moodSlug, moodContent);

  console.log(`✅ Applied ${suggestions.length} suggestions to ${moodSlug}.md`);

  res.json({
    success: true,
    moodSlug,
    appliedCount: suggestions.length,
  });
});

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Generate refinement suggestions from rated tracks
 */
function generateRefinementSuggestions(ratedTracks) {
  const suggestions = [];

  // Analyze high-rated tracks (4-5 stars)
  const highRated = ratedTracks.filter(t => t.rating >= 4);
  const lowRated = ratedTracks.filter(t => t.rating <= 2);

  // Analyze BPM patterns in high-rated tracks
  if (highRated.length >= 2) {
    const bpms = highRated
      .filter(t => t.fingerprint?.bpm)
      .map(t => t.fingerprint.bpm);

    if (bpms.length >= 2) {
      const avgBpm = Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length);
      const minBpm = Math.min(...bpms);
      const maxBpm = Math.max(...bpms);

      suggestions.push({
        type: 'add_characteristics',
        title: 'BPM Range from High-Rated Tracks',
        section: 'Key Characteristics',
        content: `- **Optimal BPM Range**: ${minBpm}-${maxBpm} BPM (avg: ${avgBpm})`,
        reasoning: `Based on ${highRated.length} high-rated tracks, this BPM range works well.`,
      });
    }

    // Analyze common synth patterns
    const synthCounts = {};
    highRated.forEach(t => {
      (t.fingerprint?.synthTypes || []).forEach(s => {
        synthCounts[s.type] = (synthCounts[s.type] || 0) + 1;
      });
    });

    const commonSynths = Object.entries(synthCounts)
      .filter(([_, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);

    if (commonSynths.length > 0) {
      suggestions.push({
        type: 'add_examples',
        title: 'Common Synths in High-Rated Tracks',
        section: 'Sound Design Details',
        content: `**Recommended Synths**: ${commonSynths.map(([type]) => type).join(', ')}`,
        reasoning: `These synth types appear frequently in successful tracks.`,
        data: { commonPatterns: { commonSynths: commonSynths.map(([type, count]) => ({ type, frequency: count / highRated.length })) } }
      });
    }
  }

  // Analyze feedback from low-rated tracks
  if (lowRated.length >= 1) {
    const feedbackTexts = lowRated
      .filter(t => t.feedback?.text)
      .map(t => ({ text: t.feedback.text, rating: t.rating }));

    if (feedbackTexts.length > 0) {
      suggestions.push({
        type: 'update_mistakes',
        title: 'Common Issues from Low-Rated Tracks',
        section: 'Common Mistakes to Avoid',
        content: feedbackTexts.map(f => `- ${f.text}`).join('\n'),
        reasoning: `Based on feedback from ${lowRated.length} low-rated tracks.`,
        data: { feedback: feedbackTexts }
      });
    }
  }

  return suggestions;
}

/**
 * Apply a suggestion to mood content
 */
function applySuggestionToContent(content, suggestion) {
  const { section, content: suggestionContent } = suggestion;

  // Find the section in the content
  const sectionRegex = new RegExp(`(###? ${section}[\\s\\S]*?)(\\n###|$)`, 'i');
  const match = content.match(sectionRegex);

  if (match) {
    // Append to existing section
    const sectionContent = match[1];
    const updatedSection = sectionContent.trimEnd() + '\n\n' + suggestionContent;
    content = content.replace(sectionContent, updatedSection);
  } else {
    // Section doesn't exist, add it before "Example Tone.js Code"
    const exampleRegex = /(### Example Tone\.js Code)/i;
    if (exampleRegex.test(content)) {
      content = content.replace(
        exampleRegex,
        `### ${section}\n\n${suggestionContent}\n\n$1`
      );
    } else {
      // Add at the end
      content += `\n\n### ${section}\n\n${suggestionContent}\n`;
    }
  }

  return content;
}

module.exports = router;
