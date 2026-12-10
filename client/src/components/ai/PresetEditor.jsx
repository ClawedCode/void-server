import React, { useState } from 'react';
import { X, ArrowLeft, ArrowRight, RefreshCw, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import { getJson, sendJson, errorMessage } from './api';
import { inputClass } from './ui';
import { TIERS } from './presetFilters';

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const STEPS = ['Harness', 'Backend', 'Models', 'Settings'];
const MASK = '••••••••';

const slugify = name =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

const Field = ({ label, hint, children }) => (
  <label className="block space-y-1">
    <span className="text-sm text-[var(--color-text-secondary)]">{label}</span>
    {children}
    {hint && <span className="block text-xs text-[var(--color-text-secondary)]">{hint}</span>}
  </label>
);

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

const PresetEditor = ({ catalog, existingIds, id: initialId, preset, onClose, onSaved }) => {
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
  const [fetched, setFetched] = useState([]);
  const [fetching, setFetching] = useState(false);
  const [saving, setSaving] = useState(false);

  const backendDef = catalog.backends.find(b => b.id === backend);
  const needsKey = backendDef?.family === 'api';
  const needsEndpoint = !!backendDef && backendDef.family !== 'subscription';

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
      ...(needsKey && removeKey ? { apiKey: null } : {}),
      ...(needsKey && !removeKey && apiKey && apiKey !== MASK ? { apiKey } : {}),
    };
    setSaving(true);
    const data = await sendJson(`/api/ai/presets/${id}`, 'PUT', body);
    setSaving(false);
    if (data.success) {
      toast.success(`Saved ${id}`);
      onSaved();
    } else {
      toast.error(errorMessage(data, 'Could not save the preset'));
      // The server saves a blocked preset as disabled; refresh the list so it shows.
      if (data.preset) onSaved();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
      data-testid="preset-editor"
    >
      <div className="card w-full max-w-2xl max-h-[90vh] overflow-auto space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-medium text-[var(--color-text-primary)]">
            {isNew ? 'New preset' : `Edit ${initialId}`}
          </h3>
          <button
            onClick={onClose}
            aria-label="Close"
            className="text-[var(--color-text-secondary)]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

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
              {saving ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              Save preset
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default PresetEditor;
