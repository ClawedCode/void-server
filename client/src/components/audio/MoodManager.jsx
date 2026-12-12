import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { Music, ChevronRight, Code, FileText, Zap, PlayCircle, Edit } from 'lucide-react';
import toast from 'react-hot-toast';
import AudioPreviewPlayer from './AudioPreviewPlayer';
import MoodAudioTimeline from './MoodAudioTimeline';
import { LoadError, Tabs } from '../ui';
import { apiJson } from '../../utils/api';
import { extractAudioFingerprint } from '../../utils/audioFingerprintExtractor';

const MOOD_TABS = [
  { id: 'preview', label: 'Preview', icon: PlayCircle },
  { id: 'code', label: 'Example Code', icon: Code },
  { id: 'raw', label: 'Edit Raw', icon: Edit },
];

/**
 * MoodManager - Main component for browsing and managing audio moods
 *
 * Shows a list of available moods with ability to:
 * - Preview mood audio
 * - View/edit mood markdown
 * - Navigate to training workflow
 */
export default function MoodManager() {
  const { slug, tab } = useParams();
  const navigate = useNavigate();
  const [moods, setMoods] = useState([]);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [selectedMood, setSelectedMood] = useState(null);
  const [moodContent, setMoodContent] = useState('');
  const [previewCode, setPreviewCode] = useState('');
  const [fingerprint, setFingerprint] = useState(null);
  const [activeTab, setActiveTab] = useState(tab || 'preview');
  const [editedContent, setEditedContent] = useState('');
  const [saving, setSaving] = useState(false);

  // Load moods list
  const loadMoods = useCallback(async () => {
    setLoading(true);
    const loaded = await Promise.all([
      apiJson('/api/audio/moods'),
      apiJson('/api/audio/moods/categories'),
    ]).catch(err => {
      setLoadError(err);
      return null;
    });
    if (loaded) {
      setLoadError(null);
      setMoods(loaded[0].moods || []);
      setCategories(loaded[1].categories || []);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadMoods();
  }, [loadMoods]);

  // Load selected mood details
  useEffect(() => {
    if (!slug) {
      setSelectedMood(null);
      setMoodContent('');
      setPreviewCode('');
      setFingerprint(null);
      return;
    }

    const loadMoodDetails = async () => {
      const contentData = await apiJson('/api/audio/moods/content', {
        method: 'POST',
        body: { moodSlug: slug },
      }).catch(err => {
        toast.error(`Mood file: ${err.message}`);
        return null;
      });
      if (contentData?.content) {
        setMoodContent(contentData.content);
        setEditedContent(contentData.content);
      }

      // A mood without preview code just shows no preview
      const previewData = await apiJson(`/api/audio/moods/${slug}/preview`).catch(() => null);
      setPreviewCode(previewData?.previewCode || '');
      setFingerprint(previewData ? extractAudioFingerprint(previewData.previewCode || '') : null);

      const mood = moods.find(m => m.value === slug);
      setSelectedMood(mood || { value: slug, label: slug });
    };

    loadMoodDetails();
  }, [slug, moods]);

  // Sync tab from URL
  useEffect(() => {
    if (tab) {
      setActiveTab(tab);
    }
  }, [tab]);

  const handleMoodSelect = moodSlug => {
    navigate(`/audio/moods/${moodSlug}`);
  };

  const handleTabChange = newTab => {
    setActiveTab(newTab);
    if (slug) {
      navigate(`/audio/moods/${slug}/${newTab}`);
    }
  };

  const handleSaveContent = async () => {
    if (!slug) return;

    setSaving(true);
    await apiJson('/api/audio/moods/update', {
      method: 'POST',
      body: { moodSlug: slug, content: editedContent },
    }).then(
      () => {
        setMoodContent(editedContent);
        toast.success('Mood file saved');
      },
      err => toast.error(`Failed to save mood file: ${err.message}`)
    );
    setSaving(false);
  };

  // Mood list view
  if (!slug) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-[var(--color-text-primary)] flex items-center gap-2">
            <Music className="w-6 h-6 text-[var(--color-primary)]" />
            Audio Moods
          </h2>
          <span className="text-sm text-[var(--color-text-secondary)]">
            {moods.length} moods available
          </span>
        </div>

        {loading ? (
          <div className="text-[var(--color-text-secondary)]">Loading moods...</div>
        ) : loadError ? (
          <LoadError title="Could not load moods" error={loadError} onRetry={loadMoods} />
        ) : (
          <div className="space-y-6">
            {categories.map(category => (
              <div key={category.id}>
                <h3 className="text-sm font-medium text-[var(--color-text-secondary)] mb-3 uppercase tracking-wider">
                  {category.name}
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {category.moods.map(mood => (
                    <button
                      key={mood.slug}
                      onClick={() => handleMoodSelect(mood.slug)}
                      className="flex items-center justify-between p-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-primary)] transition-colors text-left"
                    >
                      <div className="flex items-center gap-3">
                        <Music className="w-5 h-5 text-[var(--color-primary)]" />
                        <div>
                          <div className="font-medium text-[var(--color-text-primary)]">
                            {mood.name}
                          </div>
                          <div className="text-xs text-[var(--color-text-secondary)]">
                            {mood.energy} energy
                          </div>
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[var(--color-text-tertiary)]" />
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Mood detail view
  return (
    <div className="space-y-6">
      {/* Header with breadcrumb */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm">
          <Link
            to="/audio/moods"
            className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
          >
            Moods
          </Link>
          <ChevronRight className="w-4 h-4 text-[var(--color-text-tertiary)]" />
          <span className="text-[var(--color-text-primary)] font-medium">
            {selectedMood?.label || slug}
          </span>
        </div>
        <Link
          to={`/audio/moods/${slug}/train`}
          className="btn btn-primary flex items-center gap-2 text-sm"
        >
          <Zap className="w-4 h-4" />
          Train Mood
        </Link>
      </div>

      {/* Tabs */}
      <Tabs tabs={MOOD_TABS} value={activeTab} onChange={handleTabChange} label="Mood views" />

      {/* Tab content */}
      {activeTab === 'preview' && (
        <div className="space-y-6">
          {/* Audio player */}
          <div>
            <h3 className="text-sm font-medium text-[var(--color-text-secondary)] mb-3">
              Audio Preview
            </h3>
            {previewCode ? (
              <AudioPreviewPlayer toneJsCode={previewCode} />
            ) : (
              <div className="p-4 border border-[var(--color-border)] rounded-lg text-[var(--color-text-secondary)]">
                No preview code available for this mood
              </div>
            )}
          </div>

          {/* Interactive Audio Fingerprint & Timeline */}
          {fingerprint && <MoodAudioTimeline fingerprint={fingerprint} duration={90} />}

          {/* Mood description */}
          <div className="prose prose-invert max-w-none">
            <h3 className="text-sm font-medium text-[var(--color-text-secondary)] mb-3 flex items-center gap-2">
              <FileText className="w-4 h-4" />
              Mood Description
            </h3>
            <div className="p-4 border border-[var(--color-border)] rounded-lg bg-[var(--color-surface)]">
              <pre className="text-sm text-[var(--color-text-secondary)] whitespace-pre-wrap font-sans">
                {moodContent.split('```')[0] || 'No description available'}
              </pre>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'code' && (
        <div className="space-y-4">
          <h3 className="text-sm font-medium text-[var(--color-text-secondary)]">
            Example Tone.js Code
          </h3>
          {previewCode ? (
            <div className="relative">
              <pre className="p-4 rounded-lg bg-[var(--color-background)] border border-[var(--color-border)] text-sm font-mono text-[var(--color-text-secondary)] overflow-x-auto max-h-[600px] overflow-y-auto">
                {previewCode}
              </pre>
            </div>
          ) : (
            <div className="p-4 border border-[var(--color-border)] rounded-lg text-[var(--color-text-secondary)]">
              No example code available
            </div>
          )}
        </div>
      )}

      {activeTab === 'raw' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium text-[var(--color-text-secondary)]">Raw Markdown</h3>
            <button
              onClick={handleSaveContent}
              disabled={saving || editedContent === moodContent}
              className="btn btn-primary text-sm disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
          <textarea
            value={editedContent}
            onChange={e => setEditedContent(e.target.value)}
            className="w-full h-[600px] p-4 rounded-lg bg-[var(--color-background)] border border-[var(--color-border)] text-sm font-mono text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)] resize-none"
            spellCheck={false}
          />
        </div>
      )}
    </div>
  );
}
