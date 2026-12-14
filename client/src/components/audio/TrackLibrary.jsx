import { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  Library,
  Trash2,
  ChevronRight,
  Heart,
  Copy,
  Check,
  ArrowLeft,
  X,
  ShieldAlert,
  Plus,
  Pencil,
  RefreshCw,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import AudioPreviewPlayer from './AudioPreviewPlayer';
import AudioTimeline from './AudioTimeline';
import SoundtrackAnalysis from './SoundtrackAnalysis';
import TrackRender from './TrackRender';
import TrackEditor, { EngineLicense } from './TrackEditor';
import { formatDate } from '../../utils/format';
import { copyText } from '../../utils/clipboard';
import { useAudioEngines } from '../../hooks/useAudioEngines';
import {
  DEFAULT_ENGINE,
  engineEntry,
  engineLabel,
  engineNeeds,
  engineOf,
  engineProblem,
  hasLivePreview,
} from '../../lib/audioEngines.js';

// "Needs Strudel" when the track's engine is missing here
const EngineBadge = ({ track, engines }) => {
  const needs = engineNeeds(engines, engineOf(track));
  if (!needs) return null;
  return (
    <span
      className="badge badge-warning whitespace-nowrap"
      title={engineProblem(engines, engineOf(track)) || undefined}
      data-testid="track-engine-needs"
    >
      {needs}
    </span>
  );
};

// The sample files a peer's track came with (provenance.samples): where each was kept, or why it was not.
// A file kept under another name than the code had is named in the code that way now.
const PeerSamples = ({ samples, trackId, onFetched }) => {
  const [fetching, setFetching] = useState(false);
  if (!samples?.length) return null;
  const missing = samples.filter(sample => !sample.storedAs).length;

  // Asks the server the track came from again for the files that did not arrive
  const fetchAgain = async () => {
    setFetching(true);
    const data = await apiJson(`/api/audio/library/${encodeURIComponent(trackId)}/samples/fetch`, {
      method: 'POST',
    }).catch(err => {
      toast.error(`Could not fetch the sample files: ${err.message}`);
      return null;
    });
    setFetching(false);
    if (!data) return;
    if (data.filled === missing) toast.success('All sample files received');
    else if (data.filled > 0) toast.success(`${data.filled} of ${missing} sample files received`);
    else toast.error('No sample file received: see the reasons below');
    onFetched();
  };

  return (
    <div
      className="mt-2 text-xs text-[var(--color-text-secondary)]"
      data-testid="track-peer-samples"
    >
      <p>Sample files that came with it:</p>
      <ul className="mt-1 space-y-1">
        {samples.map(sample => (
          <li key={sample.name} className="break-words">
            <span className="font-mono break-all">{sample.name}</span>
            {sample.storedAs ? (
              sample.storedAs === sample.name ? (
                ' (the same file is already here)'
              ) : (
                <>
                  {' '}
                  kept as{' '}
                  <Link to="/audio/samples" className="font-mono underline break-all">
                    {sample.storedAs}
                  </Link>
                </>
              )
            ) : (
              <span className="text-warning"> not received: {sample.error}</span>
            )}
          </li>
        ))}
      </ul>
      {missing > 0 && (
        <button
          onClick={fetchAgain}
          disabled={fetching}
          className="btn btn-secondary mt-2 inline-flex items-center gap-1.5 min-h-[44px]"
          data-testid="track-peer-samples-fetch"
        >
          {fetching ? <Spinner size={14} inline /> : <RefreshCw className="w-3.5 h-3.5" />}
          Fetch the missing files again
        </button>
      )}
    </div>
  );
};

// A track received from a peer is code nobody here wrote: it is shown, but gets no player and no render
// until the owner approves it (the server refuses to render or export it until then, too).
const needsReview = track => track.source === 'federation' && track.review?.status !== 'approved';

/**
 * TrackLibrary - Browse and manage saved audio tracks
 *
 * List view: table layout with inline play, timeline, mood editing, favorites, actions
 * Detail view: full track info with player, fingerprint, code viewer
 */
export default function TrackLibrary() {
  const { trackId } = useParams();
  const navigate = useNavigate();
  const [tracks, setTracks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [availableMoods, setAvailableMoods] = useState([]);
  const [trackAudioCode, setTrackAudioCode] = useState({});
  const [trackProgress, setTrackProgress] = useState({});
  const [selectedTrack, setSelectedTrack] = useState(null);
  const [editingMood, setEditingMood] = useState(null);
  const [copiedTrackId, setCopiedTrackId] = useState(null);
  // null, { track: null } for a new track, or { track } to edit its code
  const [editor, setEditor] = useState(null);
  const { engines } = useAudioEngines();
  const [filters, setFilters] = useState({
    search: '',
    mood: '',
    favoritesOnly: false,
  });

  const loadTracks = useCallback(async () => {
    setLoading(true);
    const data = await apiJson('/api/audio/library').catch(err => {
      setLoadError(err);
      return null;
    });
    if (data) {
      setLoadError(null);
      setTracks(data.tracks || []);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadTracks();
    // The mood filter and labels degrade to slugs when the list cannot be loaded
    apiJson('/api/audio/moods').then(
      data => setAvailableMoods(data.moods || []),
      err => toast.error(`Moods: ${err.message}`)
    );
  }, [loadTracks]);

  // Load specific track when trackId changes (and again after a render updates its metadata)
  const loadDetails = useCallback(async () => {
    if (!trackId) {
      setSelectedTrack(null);
      return;
    }
    await apiJson(`/api/audio/library/${trackId}`).then(
      data => setSelectedTrack(data.track),
      err => toast.error(`Could not load track: ${err.message}`)
    );
  }, [trackId]);

  useEffect(() => {
    loadDetails();
  }, [loadDetails]);

  // Filter and sort tracks
  const filteredTracks = useMemo(() => {
    let result = [...tracks];

    if (filters.search) {
      result = result.filter(t => t.id.toLowerCase().includes(filters.search.toLowerCase()));
    }

    if (filters.mood) {
      result = result.filter(t => t.mood === filters.mood);
    }

    if (filters.favoritesOnly) {
      result = result.filter(t => t.favorite);
    }

    // Sort by generatedAt descending (newest first)
    result.sort((a, b) => new Date(b.generatedAt) - new Date(a.generatedAt));

    return result;
  }, [tracks, filters]);

  // Load audio code for visible tracks
  useEffect(() => {
    const loadAudioCodeForTracks = async () => {
      for (const track of filteredTracks) {
        if (!trackAudioCode[track.id] && !needsReview(track)) {
          // Tracks whose code cannot be read stay without a preview
          const data = await apiJson(`/api/audio/library/${track.id}`).catch(() => null);
          const full = data?.track;
          if (full?.audioCode) {
            setTrackAudioCode(prev => ({ ...prev, [track.id]: full.audioCode }));
          }
        }
      }
    };

    if (filteredTracks.length > 0) {
      loadAudioCodeForTracks();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredTracks]);

  const handleToggleFavorite = async (trackId, currentFavorite) => {
    const data = await apiJson(`/api/audio/library/${trackId}/update`, {
      method: 'POST',
      body: { favorite: !currentFavorite },
    }).catch(err => {
      toast.error(`Failed to toggle favorite: ${err.message}`);
      return null;
    });
    if (!data) return;

    const updatedTrack = data.track;
    setTracks(tracks.map(t => (t.id === trackId ? updatedTrack : t)));
    if (selectedTrack?.id === trackId) {
      setSelectedTrack({ ...selectedTrack, favorite: !currentFavorite });
    }
  };

  const handleMoodChange = async (trackId, newMood) => {
    const track = tracks.find(t => t.id === trackId);
    if (newMood === track.mood) {
      setEditingMood(null);
      return;
    }

    const data = await apiJson(`/api/audio/library/${trackId}/reclassify`, {
      method: 'POST',
      body: { mood: newMood },
    }).catch(err => {
      toast.error(`Failed to reclassify track: ${err.message}`);
      return null;
    });
    if (!data) return;

    const updatedTrack = data.track;
    setTracks(tracks.map(t => (t.id === trackId ? updatedTrack : t)));

    const moodLabel = availableMoods.find(m => m.value === newMood)?.label || newMood;
    toast.success(`Track moved to ${moodLabel}`);
    setEditingMood(null);
  };

  const handleApprove = async id => {
    const data = await apiJson(`/api/audio/library/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
    }).catch(err => {
      toast.error(`Failed to approve track: ${err.message}`);
      return null;
    });
    if (!data) return;

    setTracks(tracks.map(t => (t.id === id ? data.track : t)));
    toast.success('Track approved');
    loadDetails();
  };

  const handleDelete = async id => {
    const deleted = await apiJson(`/api/audio/library/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }).catch(err => {
      toast.error(`Failed to delete track: ${err.message}`);
      return null;
    });
    if (!deleted) return;

    setTracks(tracks.filter(t => t.id !== id));
    toast.success('Track deleted');

    if (trackId === id) {
      navigate('/audio/library');
    }
  };

  const handleCopyCode = async track => {
    const code = trackAudioCode[track.id];
    if (code) {
      if (!(await copyText(code, { success: 'Code copied' }))) return;
      setCopiedTrackId(track.id);
      setTimeout(() => setCopiedTrackId(null), 2000);
      return;
    }

    const data = await apiJson(`/api/audio/library/${track.id}`).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (!data) return;
    if (data.track?.audioCode) {
      if (!(await copyText(data.track.audioCode, { success: 'Code copied' }))) return;
      setCopiedTrackId(track.id);
      setTimeout(() => setCopiedTrackId(null), 2000);
    } else {
      toast.error('No code available');
    }
  };

  const hasActiveFilters = filters.search || filters.mood || filters.favoritesOnly;

  const handleSaved = saved => {
    setEditor(null);
    setTracks(prev =>
      prev.some(t => t.id === saved.id)
        ? prev.map(t => (t.id === saved.id ? { ...t, ...saved } : t))
        : [...prev, saved]
    );
    if (saved.audioCode) setTrackAudioCode(prev => ({ ...prev, [saved.id]: saved.audioCode }));
    else setTrackAudioCode(prev => ({ ...prev, [saved.id]: undefined }));
    if (trackId === saved.id) loadDetails();
    else navigate(`/audio/library/${saved.id}`);
  };

  const editorModal = editor && (
    <TrackEditor
      open
      onClose={() => setEditor(null)}
      track={editor.track}
      engines={engines}
      moods={availableMoods}
      onSaved={handleSaved}
    />
  );

  // ──────────────────────────────────────────────────────────────
  // Track detail view
  // ──────────────────────────────────────────────────────────────
  if (trackId && selectedTrack) {
    return (
      <div className="space-y-6">
        {/* Breadcrumb */}
        <div className="flex items-center gap-2 text-sm">
          <Link
            to="/audio/library"
            className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] flex items-center gap-1"
          >
            <ArrowLeft className="w-4 h-4" />
            Library
          </Link>
          <ChevronRight className="w-4 h-4 text-[var(--color-text-tertiary)]" />
          <span className="text-[var(--color-text-primary)] font-medium font-mono text-xs">
            {selectedTrack.id}
          </span>
        </div>

        {/* Track info */}
        <div className="p-4 border border-[var(--color-border)] rounded-lg bg-[var(--color-surface)]">
          <div className="flex items-start justify-between mb-4">
            <div>
              <h2 className="text-lg font-bold text-[var(--color-text-primary)]">
                {selectedTrack.id}
              </h2>
              <div className="text-sm text-[var(--color-text-secondary)] flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>
                  {availableMoods.find(m => m.value === selectedTrack.mood)?.label ||
                    selectedTrack.mood}{' '}
                  &bull; {formatDate(selectedTrack.generatedAt, { style: 'date', fallback: '-' })}
                  &nbsp;&bull; {engineLabel(engineOf(selectedTrack))}
                </span>
                <EngineBadge track={selectedTrack} engines={engines} />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => handleToggleFavorite(selectedTrack.id, selectedTrack.favorite)}
                className={`p-2 rounded ${
                  selectedTrack.favorite
                    ? 'text-error'
                    : 'text-[var(--color-text-tertiary)] hover:text-error'
                }`}
              >
                <Heart className={`w-5 h-5 ${selectedTrack.favorite ? 'fill-current' : ''}`} />
              </button>
              <button
                onClick={() => handleDelete(selectedTrack.id)}
                className="p-2 text-error hover:text-error"
              >
                <Trash2 className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* From a peer: where it came from, and the review it waits for */}
          {selectedTrack.source === 'federation' && (
            <div
              className={`mb-4 p-3 rounded-lg border text-sm ${
                needsReview(selectedTrack)
                  ? 'bg-warning/10 border-warning/30'
                  : 'border-[var(--color-border)]'
              }`}
              data-testid="track-provenance"
            >
              <div className="flex items-center gap-2 text-[var(--color-text-primary)]">
                <ShieldAlert className="w-4 h-4 text-warning flex-shrink-0" />
                <span>
                  Received from{' '}
                  {selectedTrack.provenance?.sourceServerId ? (
                    <>
                      peer{' '}
                      <span className="font-mono">{selectedTrack.provenance.sourceServerId}</span>
                    </>
                  ) : (
                    'a peer'
                  )}
                  {selectedTrack.provenance?.originalId && (
                    <>
                      {' '}
                      (its track{' '}
                      <span className="font-mono">{selectedTrack.provenance.originalId}</span>)
                    </>
                  )}
                </span>
              </div>
              <PeerSamples
                samples={selectedTrack.provenance?.samples}
                trackId={selectedTrack.id}
                onFetched={loadDetails}
              />
              {needsReview(selectedTrack) && (
                <>
                  <p className="mt-2 text-[var(--color-text-secondary)]">
                    This track is code written on another server. Playing it runs that code in your
                    browser, so it is not played, rendered or shared until you approve it. Read the
                    code below first; delete the track if you do not trust it.
                  </p>
                  <button
                    onClick={() => handleApprove(selectedTrack.id)}
                    className="btn btn-warning mt-3"
                    data-testid="track-approve"
                  >
                    Approve this track
                  </button>
                </>
              )}
            </div>
          )}

          {/* Player */}
          {selectedTrack.audioCode &&
            !needsReview(selectedTrack) &&
            hasLivePreview(engineOf(selectedTrack)) && (
              <AudioPreviewPlayer
                toneJsCode={selectedTrack.audioCode}
                engine={engineOf(selectedTrack)}
                durationSec={selectedTrack.render?.durationSec}
                unavailable={engineProblem(engines, engineOf(selectedTrack))}
              />
            )}
          <div className="mt-3">
            <EngineLicense entry={engineEntry(engines, engineOf(selectedTrack))} />
          </div>

          {/* Fingerprint */}
          {selectedTrack.fingerprint && (
            <div className="mt-4 p-3 rounded bg-[var(--color-background)]">
              <h4 className="text-sm font-medium text-[var(--color-text-secondary)] mb-2">
                Audio Fingerprint
              </h4>
              <div className="grid grid-cols-4 gap-4 text-sm">
                <div>
                  <div className="text-[var(--color-text-tertiary)]">BPM</div>
                  <div className="text-[var(--color-text-primary)]">
                    {selectedTrack.fingerprint.bpm}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--color-text-tertiary)]">Instruments</div>
                  <div className="text-[var(--color-text-primary)]">
                    {selectedTrack.fingerprint.instrumentCount}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--color-text-tertiary)]">Effects</div>
                  <div className="text-[var(--color-text-primary)]">
                    {selectedTrack.fingerprint.effectChainDepth}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--color-text-tertiary)]">Events</div>
                  <div className="text-[var(--color-text-primary)]">
                    {selectedTrack.fingerprint.scheduledEvents}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {!needsReview(selectedTrack) && (
          <TrackRender
            key={selectedTrack.id}
            track={selectedTrack}
            onRendered={loadDetails}
            engines={engines}
          />
        )}

        <SoundtrackAnalysis
          key={`${selectedTrack.id}-${selectedTrack.render?.renderedAt || ''}`}
          trackId={selectedTrack.id}
        />

        {/* Code */}
        {selectedTrack.audioCode && (
          <div className="p-4 border border-[var(--color-border)] rounded-lg bg-[var(--color-surface)]">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-medium text-[var(--color-text-secondary)]">
                {engineLabel(engineOf(selectedTrack))} code
              </h4>
              <div className="flex items-center gap-3">
                {!needsReview(selectedTrack) && (
                  <button
                    onClick={() => setEditor({ track: selectedTrack })}
                    className="text-xs text-highlight hover:text-highlight flex items-center gap-1 touch-target"
                    data-testid="track-edit-code"
                  >
                    <Pencil className="w-3 h-3" />
                    Edit
                  </button>
                )}
                <button
                  onClick={() => copyText(selectedTrack.audioCode)}
                  className="text-xs text-highlight hover:text-highlight flex items-center gap-1 touch-target"
                >
                  <Copy className="w-3 h-3" />
                  Copy
                </button>
              </div>
            </div>
            <pre className="p-4 rounded bg-[var(--color-background)] text-sm font-mono text-[var(--color-text-secondary)] overflow-x-auto max-h-[400px] overflow-y-auto">
              {selectedTrack.audioCode}
            </pre>
          </div>
        )}
        {editorModal}
      </div>
    );
  }

  // ──────────────────────────────────────────────────────────────
  // Library list view (table)
  // ──────────────────────────────────────────────────────────────
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-[var(--color-text-primary)] flex items-center gap-2">
          <Library className="w-6 h-6 text-[var(--color-primary)]" />
          Track Library
        </h2>
        <div className="flex items-center gap-3">
          <span className="text-sm text-[var(--color-text-secondary)] whitespace-nowrap">
            {filteredTracks.length} of {tracks.length} tracks
          </span>
          <button
            type="button"
            onClick={() => setEditor({ track: null })}
            className="btn btn-primary flex items-center gap-1 whitespace-nowrap"
            data-testid="track-new"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            New track
          </button>
        </div>
      </div>
      {editorModal}

      {/* Filters */}
      <div className="p-4 border border-[var(--color-border)] rounded-lg bg-[var(--color-surface)]">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label
              htmlFor="track-search"
              className="block text-xs text-[var(--color-text-tertiary)] mb-1"
            >
              Search Track ID
            </label>
            <input
              id="track-search"
              type="text"
              value={filters.search}
              onChange={e => setFilters({ ...filters, search: e.target.value })}
              placeholder="Search by ID..."
              className="w-full px-3 py-1.5 bg-[var(--color-background)] border border-[var(--color-border)] rounded text-sm text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)]"
            />
          </div>

          <div>
            <label
              htmlFor="track-mood"
              className="block text-xs text-[var(--color-text-tertiary)] mb-1"
            >
              Mood
            </label>
            <select
              id="track-mood"
              value={filters.mood}
              onChange={e => setFilters({ ...filters, mood: e.target.value })}
              className="w-full px-3 py-1.5 bg-[var(--color-background)] border border-[var(--color-border)] rounded text-sm text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)]"
            >
              <option value="">All Moods</option>
              {availableMoods.map(mood => (
                <option key={mood.value} value={mood.value}>
                  {mood.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-end">
            <label className="flex items-center gap-2 cursor-pointer pb-1">
              <input
                type="checkbox"
                checked={filters.favoritesOnly}
                onChange={e => setFilters({ ...filters, favoritesOnly: e.target.checked })}
                className="form-checkbox h-4 w-4 rounded border-[var(--color-border)] bg-[var(--color-background)]"
              />
              <span className="text-sm text-[var(--color-text-primary)]">Favorites Only</span>
            </label>
          </div>

          <div className="flex items-end">
            {hasActiveFilters && (
              <button
                onClick={() => setFilters({ search: '', mood: '', favoritesOnly: false })}
                className="flex items-center gap-1 text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] px-3 py-1.5"
              >
                <X className="w-3 h-3" />
                Clear Filters
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Tracks table */}
      {loading ? (
        <div className="text-[var(--color-text-secondary)] text-center py-12">
          Loading tracks...
        </div>
      ) : loadError ? (
        <LoadError
          title="Could not load the track library"
          error={loadError}
          onRetry={loadTracks}
        />
      ) : filteredTracks.length === 0 ? (
        <div className="text-center py-12 text-[var(--color-text-secondary)]">
          <Library className="w-12 h-12 mx-auto mb-4 opacity-30" />
          <p>{hasActiveFilters ? 'No tracks match the current filters' : 'No tracks in library'}</p>
          {!hasActiveFilters && (
            <p className="text-sm mt-1">
              Generate tracks using the training workflow, or write one with New track
            </p>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full bg-[var(--color-surface)] border border-[var(--color-primary)]/30 rounded-lg">
            <thead className="border-b border-[var(--color-primary)]/30">
              <tr>
                <th className="px-3 py-2 text-left text-[var(--color-primary)] font-semibold text-sm">
                  Play
                </th>
                <th className="px-3 py-2 text-left text-[var(--color-primary)] font-semibold text-sm w-64">
                  Timeline
                </th>
                <th className="px-3 py-2 text-left text-[var(--color-primary)] font-semibold text-sm">
                  Track ID
                </th>
                <th className="px-3 py-2 text-left text-[var(--color-primary)] font-semibold text-sm">
                  Mood
                </th>
                <th className="px-3 py-2 text-left text-[var(--color-primary)] font-semibold text-sm">
                  Favorite
                </th>
                <th className="px-3 py-2 text-left text-[var(--color-primary)] font-semibold text-sm">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredTracks.map(track => (
                <tr
                  key={track.id}
                  className={`border-b border-[var(--color-border)] hover:bg-[var(--color-background)]/50 ${
                    track.favorite ? 'bg-[var(--color-primary)]/5' : ''
                  }`}
                >
                  {/* Play */}
                  <td className="px-3 py-2">
                    {needsReview(track) ? (
                      <Link
                        to={`/audio/library/${track.id}`}
                        className="badge badge-warning"
                        title="Received from a peer: review its code before it can be played"
                      >
                        Review
                      </Link>
                    ) : engineNeeds(engines, engineOf(track)) ? (
                      <Link
                        to={`/audio/library/${track.id}`}
                        className="badge badge-warning whitespace-nowrap"
                        title={engineProblem(engines, engineOf(track))}
                      >
                        {engineNeeds(engines, engineOf(track))}
                      </Link>
                    ) : !hasLivePreview(engineOf(track)) ? (
                      <Link
                        to={`/audio/library/${track.id}`}
                        className="badge whitespace-nowrap"
                        title={`${engineLabel(engineOf(track))} tracks play their rendered WAV: open the track`}
                      >
                        {track.render ? 'Play render' : 'Render'}
                      </Link>
                    ) : trackAudioCode[track.id] ? (
                      <AudioPreviewPlayer
                        toneJsCode={trackAudioCode[track.id]}
                        engine={engineOf(track)}
                        durationSec={track.render?.durationSec}
                        compact={true}
                        onProgressUpdate={(currentTime, duration, isPlaying) => {
                          setTrackProgress(prev => ({
                            ...prev,
                            [track.id]: { currentTime, duration, isPlaying },
                          }));
                        }}
                      />
                    ) : (
                      <span className="text-xs text-[var(--color-text-tertiary)]">Loading...</span>
                    )}
                  </td>

                  {/* Timeline */}
                  <td className="px-3 py-2">
                    {trackProgress[track.id] ? (
                      <AudioTimeline
                        currentTime={trackProgress[track.id].currentTime}
                        duration={trackProgress[track.id].duration}
                        isPlaying={trackProgress[track.id].isPlaying}
                      />
                    ) : (
                      <div className="text-xs text-[var(--color-text-tertiary)]">Ready</div>
                    )}
                  </td>

                  {/* Track ID */}
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <Link
                        to={`/audio/library/${track.id}`}
                        className="font-mono text-sm text-[var(--color-primary)] hover:text-[var(--color-primary)]/80 underline"
                      >
                        {track.id}
                      </Link>
                      {engineOf(track) !== DEFAULT_ENGINE && (
                        <span className="badge badge-info whitespace-nowrap">
                          {engineLabel(engineOf(track))}
                        </span>
                      )}
                    </div>
                  </td>

                  {/* Mood (inline dropdown) */}
                  <td className="px-3 py-2">
                    {editingMood && editingMood.trackId === track.id ? (
                      <div className="flex items-center gap-1">
                        <select
                          value={editingMood.newMood}
                          onChange={e =>
                            setEditingMood({ trackId: track.id, newMood: e.target.value })
                          }
                          className="px-2 py-1 bg-[var(--color-background)] border border-[var(--color-border)] rounded text-xs text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)]"
                        >
                          {availableMoods.map(mood => (
                            <option key={mood.value} value={mood.value}>
                              {mood.label}
                            </option>
                          ))}
                        </select>
                        <button
                          onClick={() => handleMoodChange(track.id, editingMood.newMood)}
                          className="text-success hover:text-success text-xs px-1"
                        >
                          <Check className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => setEditingMood(null)}
                          className="text-error hover:text-error text-xs px-1"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setEditingMood({ trackId: track.id, newMood: track.mood })}
                        className="text-sm text-highlight hover:text-highlight"
                      >
                        {availableMoods.find(m => m.value === track.mood)?.label || track.mood}
                      </button>
                    )}
                  </td>

                  {/* Favorite */}
                  <td className="px-3 py-2">
                    <button
                      onClick={() => handleToggleFavorite(track.id, track.favorite)}
                      className={`p-1 rounded transition-colors ${
                        track.favorite
                          ? 'text-error'
                          : 'text-[var(--color-text-tertiary)] hover:text-error'
                      }`}
                      title={track.favorite ? 'Remove from favorites' : 'Add to favorites'}
                    >
                      <Heart className={`w-4 h-4 ${track.favorite ? 'fill-current' : ''}`} />
                    </button>
                  </td>

                  {/* Actions */}
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleCopyCode(track)}
                        className="text-[var(--color-primary)] hover:text-[var(--color-primary)]/80"
                        title="Copy code"
                      >
                        {copiedTrackId === track.id ? (
                          <Check className="w-4 h-4 text-success" />
                        ) : (
                          <Copy className="w-4 h-4" />
                        )}
                      </button>
                      <button
                        onClick={() => handleDelete(track.id)}
                        className="text-error hover:text-error"
                        title="Delete track"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
