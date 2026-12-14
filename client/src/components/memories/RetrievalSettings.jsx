import { useEffect, useState } from 'react';
import { SlidersHorizontal, Save, RotateCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import ToggleSwitch from '../ui/ToggleSwitch';
import { LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import { retrievalPatch } from './retrievalPatch';

// One number field of the recall settings
function NumberField({ id, label, hint, value, onChange, min, max, step = 1, disabled }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-text-secondary mb-1">
        {label}
      </label>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))}
        className="form-input w-full text-sm"
        aria-describedby={`${id}-hint`}
        data-testid={id}
      />
      <p id={`${id}-hint`} className="text-xs text-text-tertiary mt-1">
        {hint}
      </p>
    </div>
  );
}

function Section({ title, description, enabled, onToggle, toggleId, children }) {
  return (
    <div className="pt-4 border-t border-border first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-text-primary">{title}</h3>
          <p className="text-xs text-text-secondary">{description}</p>
        </div>
        {onToggle && (
          <ToggleSwitch enabled={enabled} onChange={onToggle} ariaLabel={title} testId={toggleId} />
        )}
      </div>
      {children && <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">{children}</div>}
    </div>
  );
}

/**
 * Memory recall tuning (GET/PUT /api/memories/retrieval): graph traversal in search, recency decay, the chat's
 * memory budget and citations. Applies to the next search or chat message.
 */
export default function RetrievalSettings() {
  const [saved, setSaved] = useState(null);
  const [defaults, setDefaults] = useState(null);
  const [draft, setDraft] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = () => {
    setLoadError(null);
    apiJson('/api/memories/retrieval').then(
      data => {
        setSaved(data.settings);
        setDraft(data.settings);
        setDefaults(data.defaults);
      },
      err => setLoadError(err)
    );
  };
  useEffect(load, []);

  if (loadError) {
    return (
      <div className="card">
        <LoadError title="Could not load recall settings" error={loadError} onRetry={load} />
      </div>
    );
  }
  if (!draft) {
    return (
      <div className="card text-center py-8">
        <Spinner size={24} className="mb-2" />
        <p className="text-text-secondary">Loading recall settings...</p>
      </div>
    );
  }

  const set = (group, key) => value =>
    setDraft(d => ({ ...d, [group]: { ...d[group], [key]: value } }));
  const patch = retrievalPatch(saved, draft);
  const changed = Object.keys(patch).length > 0;

  const save = async body => {
    setSaving(true);
    const data = await apiJson('/api/memories/retrieval', { method: 'PUT', body }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setSaving(false);
    if (!data) return;
    setSaved(data.settings);
    setDraft(data.settings);
    toast.success('Recall settings saved');
  };

  return (
    <div className="card" data-testid="memory-retrieval-settings">
      <div className="flex items-center gap-3 mb-4">
        <SlidersHorizontal size={20} className="text-primary flex-shrink-0" />
        <div>
          <h2 className="text-lg font-semibold text-text-primary">Recall</h2>
          <p className="text-sm text-text-secondary">
            How memories are found, scored and sent with a chat message. Chat&apos;s Debug Info
            shows how each recalled memory scored.
          </p>
        </div>
      </div>

      <div className="space-y-4">
        <Section
          title="Follow the graph"
          description="Search also brings in memories linked to its best results (RELATES_TO, CITES)."
          enabled={draft.graph.enabled}
          onToggle={set('graph', 'enabled')}
          toggleId="retrieval-graph-enabled"
        >
          <NumberField
            id="retrieval-graph-hops"
            label="Steps"
            hint="1 or 2 links away"
            min={1}
            max={2}
            value={draft.graph.hops}
            onChange={set('graph', 'hops')}
            disabled={!draft.graph.enabled}
          />
          <NumberField
            id="retrieval-graph-seeds"
            label="Start from"
            hint="Best results to follow (1-20)"
            min={1}
            max={20}
            value={draft.graph.seeds}
            onChange={set('graph', 'seeds')}
            disabled={!draft.graph.enabled}
          />
          <NumberField
            id="retrieval-graph-weight"
            label="Weight"
            hint="Against a vector or text match (0-2)"
            min={0}
            max={2}
            step={0.1}
            value={draft.graph.weight}
            onChange={set('graph', 'weight')}
            disabled={!draft.graph.enabled}
          />
        </Section>

        <Section
          title="Recency decay"
          description="Older memories score lower; important ones are shielded and never dropped for age."
          enabled={draft.recency.enabled}
          onToggle={set('recency', 'enabled')}
          toggleId="retrieval-recency-enabled"
        >
          <NumberField
            id="retrieval-recency-half-life"
            label="Half-life (days)"
            hint="Age at which recency halves"
            min={1}
            max={36500}
            value={draft.recency.halfLifeDays}
            onChange={set('recency', 'halfLifeDays')}
            disabled={!draft.recency.enabled}
          />
          <NumberField
            id="retrieval-recency-weight"
            label="Strength"
            hint="Most of a score age can take (0-1)"
            min={0}
            max={1}
            step={0.05}
            value={draft.recency.weight}
            onChange={set('recency', 'weight')}
            disabled={!draft.recency.enabled}
          />
        </Section>

        <Section
          title="Context budget"
          description="Chat sends the best memories that fit the budget. A short chat history lends it unused room."
        >
          <NumberField
            id="retrieval-context-budget"
            label="Budget (tokens)"
            hint="100-16000, about 4 characters each"
            min={100}
            max={16000}
            step={100}
            value={draft.context.budgetTokens}
            onChange={set('context', 'budgetTokens')}
          />
          <NumberField
            id="retrieval-context-max"
            label="At most"
            hint="Memories per message (1-50)"
            min={1}
            max={50}
            value={draft.context.maxMemories}
            onChange={set('context', 'maxMemories')}
          />
          <NumberField
            id="retrieval-context-floor"
            label="Relevance floor"
            hint="Share of the best score a memory needs (0-1)"
            min={0}
            max={1}
            step={0.05}
            value={draft.context.minRelativeScore}
            onChange={set('context', 'minRelativeScore')}
          />
        </Section>

        <Section
          title="Citations"
          description="Label memories in the prompt and ask the model to cite the ones it uses, e.g. [M1]."
          enabled={draft.citations.enabled}
          onToggle={set('citations', 'enabled')}
          toggleId="retrieval-citations-enabled"
        />
      </div>

      <div className="flex flex-wrap justify-end gap-2 pt-4 mt-4 border-t border-border">
        <button
          type="button"
          className="btn btn-secondary flex items-center gap-2"
          disabled={saving || !defaults || !Object.keys(retrievalPatch(saved, defaults)).length}
          onClick={() => save(retrievalPatch(saved, defaults))}
          data-testid="retrieval-reset"
        >
          <RotateCcw size={16} />
          Defaults
        </button>
        <button
          type="button"
          className="btn btn-primary flex items-center gap-2"
          disabled={saving || !changed}
          onClick={() => save(patch)}
          data-testid="retrieval-save"
        >
          {saving ? <Spinner size={16} inline /> : <Save size={16} />}
          Save
        </button>
      </div>
    </div>
  );
}
