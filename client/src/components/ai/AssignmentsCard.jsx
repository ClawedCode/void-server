import React, { useCallback, useEffect, useState } from 'react';
import { Link2, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import { getJson, sendJson, errorMessage } from './api';
import { chatPresetOptions, TIERS } from './presetFilters';
import { modelInfo, modelSuggestions, modelSummary } from './embeddingModels';
import { Spinner } from '../ui';

const inputClass =
  'w-full px-3 py-2 rounded bg-[var(--color-background)] border border-[var(--color-border)] text-[var(--color-text-primary)] text-sm focus:outline-none focus:border-[var(--color-primary)]';

const AssignmentsCard = ({ presets, assignments, onSaved }) => {
  const [embeddingBackends, setEmbeddingBackends] = useState(null);
  const [chatPreset, setChatPreset] = useState(assignments.chat?.preset || '');
  const [chatTier, setChatTier] = useState(assignments.chat?.tier || 'medium');
  const [embedPreset, setEmbedPreset] = useState(assignments.embeddings?.preset || '');
  const [embedModel, setEmbedModel] = useState(assignments.embeddings?.model || '');
  const [embedModels, setEmbedModels] = useState(null);
  // The size chosen in the form for the model in the field ('' = native), or null when not changed
  const [embedSize, setEmbedSize] = useState(null);
  const [saving, setSaving] = useState(false);

  const loadEmbedModels = useCallback(
    () =>
      getJson('/api/memories/embedding/models').then(data =>
        setEmbedModels(data.success ? data : { embedding: [], catalog: [], error: data.error })
      ),
    []
  );

  // Which backends can embed comes from the catalog flag, not a hardcoded list.
  useEffect(() => {
    getJson('/api/ai/catalog').then(data => {
      setEmbeddingBackends((data.backends || []).filter(b => b.embeddings).map(b => b.id));
    });
    loadEmbedModels();
  }, [loadEmbedModels]);

  // Re-sync when the server state changes (after Apply or a save).
  useEffect(() => {
    setChatPreset(assignments.chat?.preset || '');
    setChatTier(assignments.chat?.tier || 'medium');
    setEmbedPreset(assignments.embeddings?.preset || '');
    setEmbedModel(assignments.embeddings?.model || '');
  }, [assignments]);

  const info = modelInfo(embedModels, embedModel.trim() || 'nomic-embed-text');
  const sizeValue = embedSize ?? (info.configured ? String(info.configured) : '');

  const enabled = Object.entries(presets).filter(([, p]) => p.enabled);
  const chatOptions = chatPresetOptions(presets);
  const embedOptions = enabled.filter(([, p]) =>
    (embeddingBackends || ['ollama']).includes(p.backend)
  );

  const save = async () => {
    const patch = {
      chat: chatPreset ? { preset: chatPreset, tier: chatTier } : null,
      embeddings: embedPreset
        ? { preset: embedPreset, ...(embedModel.trim() ? { model: embedModel.trim() } : {}) }
        : null,
    };
    setSaving(true);
    const data = await sendJson('/api/ai/assignments', 'PUT', patch);
    const sizeChanged =
      data.success && embedSize !== null && embedSize !== String(info.configured ?? '');
    const sized = sizeChanged
      ? await sendJson('/api/ai/embeddings/dimensions', 'PUT', {
          model: info.model,
          dimensions: embedSize ? Number(embedSize) : null,
        })
      : null;
    setSaving(false);
    if (!data.success) {
      toast.error(errorMessage(data, 'Could not save assignments'));
      return;
    }
    if (sized && !sized.success) {
      toast.error(errorMessage(sized, 'Could not save the embedding size'));
    } else {
      toast.success('Assignments saved');
      setEmbedSize(null);
    }
    loadEmbedModels();
    onSaved();
  };

  return (
    <div className="card space-y-4" data-testid="card-assignments">
      <div className="flex items-center gap-2">
        <Link2 className="w-5 h-5 text-[var(--color-primary)]" />
        <h3 className="text-lg font-medium text-[var(--color-text-primary)]">
          Feature assignments
        </h3>
      </div>
      <p className="text-sm text-[var(--color-text-secondary)]">
        Choose which preset handles chat and which handles embeddings. Chat lists enabled presets
        except embeddings-only ones; embeddings lists enabled presets on an embeddings-capable
        backend.
      </p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-2">
          <h4 className="text-sm font-semibold text-[var(--color-text-primary)]">Chat</h4>
          <label
            className="block text-xs text-[var(--color-text-secondary)]"
            htmlFor="assign-chat-preset"
          >
            Preset
          </label>
          <select
            id="assign-chat-preset"
            data-testid="assign-chat-preset"
            value={chatPreset}
            onChange={e => setChatPreset(e.target.value)}
            className={inputClass}
          >
            <option value="">Not assigned</option>
            {chatOptions.map(([id, p]) => (
              <option key={id} value={id}>
                {p.name || id}
              </option>
            ))}
          </select>
          <label
            className="block text-xs text-[var(--color-text-secondary)]"
            htmlFor="assign-chat-tier"
          >
            Tier
          </label>
          <select
            id="assign-chat-tier"
            data-testid="assign-chat-tier"
            value={chatTier}
            onChange={e => setChatTier(e.target.value)}
            className={inputClass}
          >
            {TIERS.map(t => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-2">
          <h4 className="text-sm font-semibold text-[var(--color-text-primary)]">Embeddings</h4>
          <label
            className="block text-xs text-[var(--color-text-secondary)]"
            htmlFor="assign-embed-preset"
          >
            Preset
          </label>
          <select
            id="assign-embed-preset"
            data-testid="assign-embed-preset"
            value={embedPreset}
            onChange={e => setEmbedPreset(e.target.value)}
            className={inputClass}
          >
            <option value="">Not assigned</option>
            {embedOptions.map(([id, p]) => (
              <option key={id} value={id}>
                {p.name || id}
              </option>
            ))}
          </select>
          <label
            className="block text-xs text-[var(--color-text-secondary)]"
            htmlFor="assign-embed-model"
          >
            Model
          </label>
          <input
            id="assign-embed-model"
            data-testid="assign-embed-model"
            type="text"
            list="assign-embed-model-options"
            value={embedModel}
            onChange={e => {
              setEmbedModel(e.target.value);
              setEmbedSize(null);
            }}
            placeholder="nomic-embed-text"
            className={`${inputClass} font-mono`}
          />
          <datalist id="assign-embed-model-options">
            {modelSuggestions(embedModels).map(id => (
              <option key={id} value={id} />
            ))}
          </datalist>
          <p
            className="text-xs text-[var(--color-text-secondary)]"
            data-testid="assign-embed-model-info"
          >
            {embedModels ? modelSummary(info) : 'Checking the models Ollama has…'}
          </p>
          {info.dimensionOptions.length > 0 && (
            <>
              <label
                className="block text-xs text-[var(--color-text-secondary)]"
                htmlFor="assign-embed-size"
              >
                Vector size
              </label>
              <select
                id="assign-embed-size"
                data-testid="assign-embed-size"
                value={sizeValue}
                onChange={e => setEmbedSize(e.target.value)}
                className={inputClass}
              >
                <option value="">Native ({info.entry.dimensions})</option>
                {info.dimensionOptions
                  .filter(d => d !== info.entry.dimensions)
                  .map(d => (
                    <option key={d} value={String(d)}>
                      {d}
                    </option>
                  ))}
              </select>
            </>
          )}
          <p className="text-xs text-[var(--color-text-secondary)]">
            Smaller vectors take less space and search faster, at some cost in recall. A new model
            or size leaves your memories to re-embed in Memories › Hygiene; until then they are
            searched by text, or compared with vectors of the old model.
          </p>
        </div>
      </div>

      <button
        onClick={save}
        disabled={saving}
        data-testid="save-assignments"
        className="btn btn-primary flex items-center gap-2"
      >
        {saving ? <Spinner size={16} inline /> : <Save className="w-4 h-4" />}
        Save assignments
      </button>
    </div>
  );
};

export default AssignmentsCard;
