import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Image as ImageIcon, Save, Upload, RotateCcw } from 'lucide-react';
import { CustomSelect, Spinner, ToggleSwitch } from '../ui';
import ParamFields from '../imagegen/ParamFields';
import HealthBadge from '../imagegen/HealthBadge';
import { apiJson } from '../../utils/api';
import { featureStore } from '../../lib/featureStore';
import { paramsToValues, valuesToParams } from '../../lib/imagegen';

// Adapter-specific settings (every adapter also has enabled, timeoutMs and defaults).
const TEXT_FIELDS = {
  'http-sd': [
    { key: 'baseUrl', label: 'Base URL', placeholder: 'http://127.0.0.1:7860' },
    { key: 'model', label: 'Checkpoint (optional)', placeholder: 'The loaded checkpoint' },
  ],
  comfy: [
    { key: 'baseUrl', label: 'Base URL', placeholder: 'http://127.0.0.1:8188' },
    {
      key: 'model',
      label: 'Checkpoint name',
      placeholder: 'model.safetensors (built-in workflow)',
    },
  ],
  'openai-images': [
    { key: 'model', label: 'Model', placeholder: 'gpt-image-1' },
    { key: 'secretName', label: 'API key secret', placeholder: 'OPENAI_API_KEY' },
  ],
};

// Uploaded ComfyUI workflow (API format, with {{prompt}} and friends) or the built-in one.
const WorkflowField = ({ workflow, onChange }) => {
  const fileRef = useRef(null);
  const upload = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const parsed = await file
      .text()
      .then(text => JSON.parse(text))
      .catch(() => null);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      toast.error('That file is not a JSON workflow');
      return;
    }
    onChange(parsed);
    toast.success(`Workflow loaded (${Object.keys(parsed).length} nodes); save to use it`);
  };
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <span className="text-text-secondary">
        Workflow:{' '}
        <span className="text-text-primary" data-testid="imagegen-comfy-workflow">
          {workflow ? `uploaded (${Object.keys(workflow).length} nodes)` : 'built-in text-to-image'}
        </span>
      </span>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={upload}
        data-testid="imagegen-comfy-workflow-input"
      />
      <button
        type="button"
        className="btn btn-secondary text-xs inline-flex items-center gap-1"
        onClick={() => fileRef.current?.click()}
      >
        <Upload className="w-3.5 h-3.5" /> Upload workflow
      </button>
      {workflow && (
        <button
          type="button"
          className="btn btn-secondary text-xs inline-flex items-center gap-1"
          onClick={() => onChange(null)}
        >
          <RotateCcw className="w-3.5 h-3.5" /> Use built-in
        </button>
      )}
    </div>
  );
};

const AdapterCard = ({ adapter, settings, defaults, onSettings, onDefaults }) => (
  <li
    className="p-4 rounded-lg bg-surface-raised space-y-3"
    data-testid={`imagegen-adapter-${adapter.id}`}
  >
    <div className="flex flex-wrap items-center justify-between gap-2">
      <ToggleSwitch
        label={adapter.label}
        enabled={settings.enabled}
        onChange={enabled => onSettings({ enabled })}
        testId={`imagegen-enable-${adapter.id}`}
      />
      <div className="flex items-center gap-2">
        <span className="text-xs text-text-tertiary">
          {adapter.kind === 'cloud' ? 'Cloud API' : 'Self-hosted'}
        </span>
        <HealthBadge adapter={adapter} />
      </div>
    </div>
    {adapter.enabled && adapter.health && !adapter.health.ok && (
      <p className="text-sm text-error" data-testid={`imagegen-health-error-${adapter.id}`}>
        {adapter.health.error}
      </p>
    )}
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      {TEXT_FIELDS[adapter.id].map(field => (
        <label key={field.key} className="block">
          <span className="text-sm text-text-secondary">{field.label}</span>
          <input
            className="form-input w-full mt-1"
            value={settings[field.key] ?? ''}
            placeholder={field.placeholder}
            onChange={e => onSettings({ [field.key]: e.target.value })}
            data-testid={`imagegen-${adapter.id}-${field.key}-input`}
          />
        </label>
      ))}
      <label className="block">
        <span className="text-sm text-text-secondary">Timeout (seconds)</span>
        <input
          type="number"
          min={10}
          max={1800}
          className="form-input w-full mt-1"
          value={Math.round(settings.timeoutMs / 1000)}
          onChange={e => onSettings({ timeoutMs: Number(e.target.value) * 1000 })}
          data-testid={`imagegen-${adapter.id}-timeout-input`}
        />
      </label>
    </div>
    {adapter.id === 'openai-images' && (
      <p className="text-xs text-text-tertiary">
        Store the API key under that name in Settings › General › Secrets. It is never shown, logged
        or sent anywhere but the OpenAI API.
      </p>
    )}
    {adapter.id === 'comfy' && (
      <WorkflowField workflow={settings.workflow} onChange={workflow => onSettings({ workflow })} />
    )}
    <details>
      <summary className="text-sm text-text-secondary cursor-pointer">Default parameters</summary>
      <div className="mt-3">
        <ParamFields
          adapter={adapter}
          values={defaults}
          onChange={(name, value) => onDefaults({ ...defaults, [name]: value })}
          testIdPrefix={`imagegen-defaults-${adapter.id}`}
        />
      </div>
    </details>
  </li>
);

/**
 * Settings › Images: which image generators are on, how to reach them, and their default parameters
 * (GET/PUT /api/imagegen/config, GET /api/imagegen/adapters for paramSpec and health). Saving with a generator
 * enabled turns the Images page on (the "imagegen" feature detects it).
 */
const ImagegenSettings = () => {
  const [adapters, setAdapters] = useState(null);
  const [config, setConfig] = useState(null);
  const [defaults, setDefaults] = useState({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const [configData, adapterData] = await Promise.all([
      apiJson('/api/imagegen/config'),
      apiJson('/api/imagegen/adapters'),
    ]).catch(err => {
      toast.error(`Image generation settings: ${err.message}`);
      return [null, null];
    });
    if (!configData) return;
    setConfig(configData.config);
    setAdapters(adapterData.adapters);
    setDefaults(
      Object.fromEntries(
        adapterData.adapters.map(a => [
          a.id,
          paramsToValues(configData.config.adapters[a.id].defaults, a),
        ])
      )
    );
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (!config) return <Spinner center label="Loading image generation settings" />;

  const updateAdapter = (id, patch) =>
    setConfig(c => ({ ...c, adapters: { ...c.adapters, [id]: { ...c.adapters[id], ...patch } } }));

  const enabledIds = adapters.filter(a => config.adapters[a.id].enabled).map(a => a.id);

  const save = async () => {
    setSaving(true);
    const body = {
      defaultAdapter: enabledIds.includes(config.defaultAdapter) ? config.defaultAdapter : null,
      adapters: Object.fromEntries(
        adapters.map(a => [
          a.id,
          { ...config.adapters[a.id], defaults: valuesToParams(defaults[a.id] || {}, a) },
        ])
      ),
    };
    const saved = await apiJson('/api/imagegen/config', { method: 'PUT', body }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setSaving(false);
    if (!saved) return;
    toast.success('Image generation settings saved');
    featureStore.load();
    load();
  };

  return (
    <div className="card space-y-4" data-testid="imagegen-settings">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-medium text-text-primary flex items-center gap-2">
            <ImageIcon className="w-5 h-5" /> Image generation
          </h3>
          <p className="text-sm text-text-secondary mt-1">
            Backends for the{' '}
            <Link to="/images" className="text-primary underline">
              Images
            </Link>{' '}
            page and for plugins with the imagegen capability. Images are stored exactly as the
            backend returns them.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary inline-flex items-center gap-2"
          onClick={save}
          disabled={saving}
          data-testid="imagegen-settings-save"
        >
          <Save className="w-4 h-4" /> Save
        </button>
      </div>

      <div className="max-w-xs">
        <span className="text-sm text-text-secondary">Default generator</span>
        <div className="mt-1" data-testid="imagegen-default-select">
          <CustomSelect
            label="Default generator"
            value={enabledIds.includes(config.defaultAdapter) ? config.defaultAdapter : ''}
            onChange={value => setConfig(c => ({ ...c, defaultAdapter: value || null }))}
            options={[
              { value: '', label: 'First enabled' },
              ...adapters
                .filter(a => enabledIds.includes(a.id))
                .map(a => ({ value: a.id, label: a.label })),
            ]}
          />
        </div>
      </div>

      <ul className="space-y-3">
        {adapters.map(adapter => (
          <AdapterCard
            key={adapter.id}
            adapter={adapter}
            settings={config.adapters[adapter.id]}
            defaults={defaults[adapter.id] || {}}
            onSettings={patch => updateAdapter(adapter.id, patch)}
            onDefaults={next => setDefaults(d => ({ ...d, [adapter.id]: next }))}
          />
        ))}
      </ul>
    </div>
  );
};

export default ImagegenSettings;
