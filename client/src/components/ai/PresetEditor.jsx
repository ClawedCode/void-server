import React, { useId, useState } from 'react';
import { X, ArrowLeft, ArrowRight, ArrowUp, ArrowDown, RefreshCw, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import { getJson, sendJson, errorMessage } from './api';
import { inputClass } from './ui';
import { TIERS } from './presetFilters';
import { Modal, Spinner } from '../ui';

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const STEPS = ['Harness', 'Backend', 'Models', 'Settings'];
const MASK = '••••••••';
const MAX_FALLBACKS = 5;

const slugify = name =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

// Wraps one control in its label. `group` is for several controls (a list with buttons): a label
// would forward clicks to the first of them, so the caption names a group instead.
const Field = ({ label, hint, group = false, children }) => {
  const captionId = useId();
  const caption = (
    <span id={group ? captionId : undefined} className="text-sm text-[var(--color-text-secondary)]">
      {label}
    </span>
  );
  const note = hint && (
    <span className="block text-xs text-[var(--color-text-secondary)]">{hint}</span>
  );
  return group ? (
    <div role="group" aria-labelledby={captionId} className="block space-y-1">
      {caption}
      {children}
      {note}
    </div>
  ) : (
    <label className="block space-y-1">
      {caption}
      {children}
      {note}
    </label>
  );
};

const OptionCard = ({ active, disabled, onClick, title, sub, testId }) => (
  <button
    data-testid={testId}
    disabled={disabled}
    onClick={onClick}
    className={`text-left p-3 rounded-lg border transition-colors ${
      active
        ? 'border-[var(--color-primary)] bg-[var(--color-primary)]/10'
        : 'border-[var(--color-border)] bg-[var(--color-background)]'
    } ${disabled ? 'opacity-50 cursor-not-allowed' : 'hover:border-[var(--color-primary)]'}`}
  >
    <div className="text-sm font-medium text-[var(--color-text-primary)]">{title}</div>
    {sub && <div className="text-xs text-[var(--color-text-secondary)]">{sub}</div>}
  </button>
);

// Ordered list of other presets to try when this one fails with a retryable error.
const FallbackEditor = ({ value, onChange, candidates, labelOf }) => {
  const move = (i, delta) => {
    const next = [...value];
    [next[i], next[i + delta]] = [next[i + delta], next[i]];
    onChange(next);
  };
  return (
    <div className="space-y-2" data-testid="fallback-editor">
      {value.length === 0 && (
        <p className="text-xs text-[var(--color-text-secondary)]">No fallbacks.</p>
      )}
      <ol className="space-y-1" data-testid="fallback-list">
        {value.map((fb, i) => (
          <li
            key={fb}
            data-testid={`fallback-item-${fb}`}
            className="flex items-center gap-2 px-2 py-1 rounded border border-[var(--color-border)] bg-[var(--color-background)] text-sm"
          >
            <span className="text-xs text-[var(--color-text-tertiary)] w-4">{i + 1}.</span>
            <span className="flex-1 min-w-0 truncate text-[var(--color-text-primary)]">
              {labelOf(fb)}
            </span>
            <button
              type="button"
              aria-label={`Move ${fb} up`}
              disabled={i === 0}
              onClick={() => move(i, -1)}
              data-testid={`fallback-up-${fb}`}
              className="text-[var(--color-text-secondary)] disabled:opacity-30"
            >
              <ArrowUp className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label={`Move ${fb} down`}
              disabled={i === value.length - 1}
              onClick={() => move(i, 1)}
              data-testid={`fallback-down-${fb}`}
              className="text-[var(--color-text-secondary)] disabled:opacity-30"
            >
              <ArrowDown className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label={`Remove ${fb}`}
              onClick={() => onChange(value.filter(f => f !== fb))}
              data-testid={`fallback-remove-${fb}`}
              className="text-[var(--color-text-secondary)] hover:text-[var(--color-error)]"
            >
              <X className="w-4 h-4" />
            </button>
          </li>
        ))}
      </ol>
      {candidates.length > 0 && value.length < MAX_FALLBACKS && (
        <select
          className={inputClass}
          value=""
          onChange={e => e.target.value && onChange([...value, e.target.value])}
          data-testid="fallback-add"
        >
          <option value="">Add a fallback preset...</option>
          {candidates.map(c => (
            <option key={c} value={c}>
              {labelOf(c)}
            </option>
          ))}
        </select>
      )}
    </div>
  );
};

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

const PresetEditor = ({
  catalog,
  existingIds,
  presets = {},
  id: initialId,
  preset,
  onClose,
  onSaved,
}) => {
  const isNew = initialId === null;
  const [step, setStep] = useState(0);
  const [harness, setHarness] = useState(preset?.harness || '');
  const [backend, setBackend] = useState(preset?.backend || '');
  const [models, setModels] = useState({
    light: '',
    medium: '',
    deep: '',
    ...(preset?.models || {}),
  });
  const [name, setName] = useState(preset?.name || '');
  const [id, setId] = useState(initialId || '');
  const [idTouched, setIdTouched] = useState(false);
  const [enabled, setEnabled] = useState(preset ? preset.enabled !== false : true);
  const [temperature, setTemperature] = useState(preset?.settings?.temperature ?? '');
  const [maxTokens, setMaxTokens] = useState(preset?.settings?.max_tokens ?? '');
  const [timeoutS, setTimeoutS] = useState(
    preset?.timeout ? Math.round(preset.timeout / 1000) : ''
  );
  const [endpoint, setEndpoint] = useState(preset?.endpoint || '');
  const [apiKey, setApiKey] = useState(preset?.apiKey || '');
  const [removeKey, setRemoveKey] = useState(false);
  const [fallbacks, setFallbacks] = useState(preset?.fallbacks || []);
  const [vision, setVision] = useState(preset?.vision === true);
  const [fetched, setFetched] = useState([]);
  const [fetching, setFetching] = useState(false);
  const [saving, setSaving] = useState(false);

  const backendDef = catalog.backends.find(b => b.id === backend);
  const needsKey = backendDef?.family === 'api';
  const needsEndpoint = !!backendDef && backendDef.family !== 'subscription';
  // Whether this preset can take images: fixed by the harness and backend, or (per-model backends) the user's say.
  const harnessDef = catalog.harnesses.find(h => h.id === harness);
  const takesImages = !!harnessDef?.imageInput;
  const visionPerModel = takesImages && backendDef?.vision === 'per-model';

  let idError = null;
  if (isNew && !ID_RE.test(id)) {
    idError = 'Use lowercase letters, digits, "-" or "_" (max 64, starting with a letter or digit)';
  } else if (isNew && existingIds.includes(id)) {
    idError = 'A preset with this id already exists';
  }

  const pickHarness = h => {
    setHarness(h);
    if (backend && !catalog.matrix[h]?.[backend]?.ok) setBackend('');
  };

  // Static-catalog backends suggest their tier models when the tiers are still empty.
  const pickBackend = b => {
    setBackend(b);
    const def = catalog.backends.find(x => x.id === b);
    if (def?.models && TIERS.every(t => !models[t]))
      setModels({ light: '', medium: '', deep: '', ...def.models });
    setFetched([]);
  };

  const fetchModels = async () => {
    setFetching(true);
    const data = await getJson(`/api/ai/presets/${initialId}/models`);
    setFetching(false);
    if (data.success && Array.isArray(data.models)) {
      setFetched(data.models.map(m => m.model));
      toast.success(`Found ${data.models.length} models`);
    } else toast.error(errorMessage(data, 'Could not fetch models'));
  };

  const canNext = [!!harness, !!backend, true, true][step];

  const fallbackCandidates = Object.keys(presets).filter(p => p !== id && !fallbacks.includes(p));
  const presetLabel = p =>
    presets[p]?.name && presets[p].name !== p ? `${presets[p].name} (${p})` : p;

  const onName = v => {
    setName(v);
    if (isNew && !idTouched) setId(slugify(v));
  };

  const save = async () => {
    const settings = { ...(preset?.settings || {}) };
    if (temperature === '') delete settings.temperature;
    else settings.temperature = Number(temperature);
    if (maxTokens === '') delete settings.max_tokens;
    else settings.max_tokens = Number(maxTokens);
    const body = {
      name: name.trim() || id,
      harness,
      backend,
      enabled,
      models: Object.fromEntries(TIERS.map(t => [t, models[t].trim()]).filter(([, v]) => v)),
      settings,
      timeout: timeoutS === '' ? undefined : Number(timeoutS) * 1000,
      ...(needsEndpoint ? { endpoint: endpoint.trim() || null } : {}),
      ...(visionPerModel ? { vision } : {}),
      ...(needsKey && removeKey ? { apiKey: null } : {}),
      ...(needsKey && !removeKey && apiKey && apiKey !== MASK ? { apiKey } : {}),
      // Sent only when changed: the server checks each fallback's models against its provider's list.
      ...(sameList(fallbacks, preset?.fallbacks || []) ? {} : { fallbacks }),
    };
    setSaving(true);
    const data = await sendJson(`/api/ai/presets/${id}`, 'PUT', body);
    setSaving(false);
    if (data.success) {
      toast.success(`Saved ${id}`);
      (data.warnings || []).forEach(w => toast(w, { duration: 8000 }));
      onSaved();
    } else {
      toast.error(errorMessage(data, 'Could not save the preset'));
      // The server saves a blocked preset as disabled; refresh the list so it shows.
      if (data.preset) onSaved();
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={isNew ? 'New preset' : `Edit ${initialId}`}
      size="lg"
      closeOnBackdrop={false}
      testId="preset-editor"
    >
      <div className="space-y-4">
        <div className="flex gap-2 text-xs flex-wrap">
          {STEPS.map((s, i) => (
            <button
              key={s}
              onClick={() => i <= step && setStep(i)}
              className={`px-2 py-1 rounded ${
                i === step
                  ? 'bg-[var(--color-primary)]/15 text-[var(--color-primary)]'
                  : 'text-[var(--color-text-secondary)]'
              }`}
            >
              {i + 1}. {s}
            </button>
          ))}
        </div>

        {step === 0 && (
          <div className="grid sm:grid-cols-2 gap-2" data-testid="editor-step-harness">
            {catalog.harnesses.map(h => (
              <OptionCard
                key={h.id}
                testId={`harness-${h.id}`}
                active={harness === h.id}
                onClick={() => pickHarness(h.id)}
                title={h.label}
                sub={
                  h.id === 'direct'
                    ? 'void-server talks to the API itself'
                    : `Runs the ${h.command} CLI`
                }
              />
            ))}
          </div>
        )}

        {step === 1 && (
          <div className="grid sm:grid-cols-2 gap-2" data-testid="editor-step-backend">
            {catalog.backends.map(b => {
              const c = catalog.matrix[harness]?.[b.id];
              return (
                <OptionCard
                  key={b.id}
                  testId={`backend-${b.id}`}
                  active={backend === b.id}
                  disabled={!c?.ok}
                  onClick={() => pickBackend(b.id)}
                  title={b.label}
                  sub={c?.ok ? b.family : c?.reason}
                />
              );
            })}
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3" data-testid="editor-step-models">
            {TIERS.map(t => (
              <Field key={t} label={`${t[0].toUpperCase()}${t.slice(1)} tier model`}>
                <input
                  className={inputClass}
                  list="editor-models"
                  value={models[t]}
                  onChange={e => setModels(m => ({ ...m, [t]: e.target.value }))}
                  data-testid={`model-${t}`}
                />
              </Field>
            ))}
            <datalist id="editor-models">
              {fetched.map(m => (
                <option key={m} value={m} />
              ))}
            </datalist>
            <button
              onClick={fetchModels}
              disabled={isNew || fetching}
              className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1"
              data-testid="fetch-models"
            >
              <RefreshCw className={`w-3 h-3 ${fetching ? 'animate-spin' : ''}`} />
              Fetch models
            </button>
            {isNew && (
              <p className="text-xs text-[var(--color-text-secondary)]">
                Save the preset first, then edit it to fetch the list of available models.
              </p>
            )}
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3" data-testid="editor-step-settings">
            <Field label="Name">
              <input
                className={inputClass}
                value={name}
                onChange={e => onName(e.target.value)}
                data-testid="preset-name"
              />
            </Field>
            <Field label="Id" hint={idError || 'Used in assignments and URLs'}>
              <input
                className={inputClass}
                value={id}
                disabled={!isNew}
                onChange={e => {
                  setIdTouched(true);
                  setId(e.target.value);
                }}
                data-testid="preset-id"
              />
            </Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Temperature">
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="2"
                  className={inputClass}
                  value={temperature}
                  onChange={e => setTemperature(e.target.value)}
                />
              </Field>
              <Field label="Max tokens">
                <input
                  type="number"
                  min="1"
                  className={inputClass}
                  value={maxTokens}
                  onChange={e => setMaxTokens(e.target.value)}
                />
              </Field>
              <Field label="Timeout (s)">
                <input
                  type="number"
                  min="1"
                  className={inputClass}
                  value={timeoutS}
                  onChange={e => setTimeoutS(e.target.value)}
                />
              </Field>
            </div>
            {needsEndpoint && (
              <Field
                label="Endpoint"
                hint={
                  backendDef.defaultEndpoint ? `Default: ${backendDef.defaultEndpoint}` : 'Required'
                }
              >
                <input
                  className={inputClass}
                  value={endpoint}
                  placeholder={backendDef.defaultEndpoint || 'http://127.0.0.1:1234/v1'}
                  onChange={e => setEndpoint(e.target.value)}
                />
              </Field>
            )}
            {needsKey && (
              <Field
                label="API key"
                hint={
                  backendDef.credential?.required
                    ? 'Required. Stored on this machine and never shown again.'
                    : 'Optional.'
                }
              >
                <input
                  type="password"
                  autoComplete="off"
                  className={inputClass}
                  value={removeKey ? '' : apiKey}
                  disabled={removeKey}
                  onChange={e => setApiKey(e.target.value)}
                />
                {preset?.apiKey === MASK && (
                  <button
                    type="button"
                    onClick={() => {
                      setRemoveKey(r => !r);
                      setApiKey(removeKey ? MASK : '');
                    }}
                    data-testid="remove-key"
                    className="btn btn-secondary text-xs py-1 px-3 mt-1"
                  >
                    {removeKey ? 'Keep key' : 'Remove key'}
                  </button>
                )}
              </Field>
            )}
            {visionPerModel && (
              <label className="flex items-start gap-2 text-sm text-[var(--color-text-primary)]">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={vision}
                  onChange={e => setVision(e.target.checked)}
                  data-testid="preset-vision"
                />
                <span>
                  These models accept images (vision)
                  <span className="block text-xs text-[var(--color-text-secondary)]">
                    {backendDef.label} serves both kinds of model. Calls with images skip this
                    preset unless this is on.
                  </span>
                </span>
              </label>
            )}
            {backendDef && !visionPerModel && (
              <p
                className="text-xs text-[var(--color-text-secondary)]"
                data-testid="preset-vision-fixed"
              >
                {takesImages && backendDef.vision === true
                  ? 'Vision: this preset accepts images.'
                  : 'Vision: this preset is text only; calls with images skip it.'}
              </p>
            )}
            <Field
              group
              label="Fallbacks"
              hint="Tried in order after this preset still fails with a rate or usage limit, an overload, a timeout, a network error or out of memory. Never after auth, billing, refusal or truncation errors. A call with images skips presets without vision."
            >
              <FallbackEditor
                value={fallbacks}
                onChange={setFallbacks}
                candidates={fallbackCandidates}
                labelOf={presetLabel}
              />
            </Field>
            <label className="flex items-center gap-2 text-sm text-[var(--color-text-primary)]">
              <input
                type="checkbox"
                checked={enabled}
                onChange={e => setEnabled(e.target.checked)}
              />
              Enabled
            </label>
          </div>
        )}

        <div className="flex justify-between pt-2">
          <button
            onClick={() => setStep(s => s - 1)}
            disabled={step === 0}
            className="btn btn-secondary flex items-center gap-2"
          >
            <ArrowLeft className="w-4 h-4" />
            Back
          </button>
          {step < STEPS.length - 1 ? (
            <button
              onClick={() => setStep(s => s + 1)}
              disabled={!canNext}
              data-testid="editor-next"
              className="btn btn-primary flex items-center gap-2"
            >
              Next
              <ArrowRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              onClick={save}
              disabled={saving || !!idError || !id}
              data-testid="editor-save"
              className="btn btn-primary flex items-center gap-2"
            >
              {saving ? <Spinner size={16} inline /> : <Save className="w-4 h-4" />}
              Save preset
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
};

export default PresetEditor;
