import React, { useState } from 'react';
import { AudioLines, CheckCircle, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { usePluginApi } from '@void/contexts/PluginContext';

// Which speech engines this machine has (and why not), plus the piper voice model path
export default function EnginesCard({ engines, settings, onSaved }) {
  const { request } = usePluginApi();
  const [model, setModel] = useState(settings?.piperModel || '');
  const [saving, setSaving] = useState(false);

  const save = async e => {
    e.preventDefault();
    setSaving(true);
    const data = await request('/settings', {
      method: 'PUT',
      body: { piperModel: model.trim() || null },
      failure: 'Could not save the model path',
    });
    setSaving(false);
    if (!data) return;
    toast.success(data.settings.piperModel ? 'Piper model saved' : 'Piper model cleared');
    onSaved();
  };

  return (
    <div className="card space-y-4" data-testid="vocals-engines">
      <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
        <AudioLines className="w-5 h-5 text-primary" />
        Speech engines
      </h2>
      <ul className="space-y-2">
        {engines.map(engine => (
          <li key={engine.id} className="flex items-start gap-2 text-sm" data-testid={`vocals-engine-${engine.id}`}>
            {engine.available ? (
              <CheckCircle className="w-4 h-4 mt-0.5 text-success shrink-0" aria-hidden="true" />
            ) : (
              <XCircle className="w-4 h-4 mt-0.5 text-text-tertiary shrink-0" aria-hidden="true" />
            )}
            <span>
              <span className="font-medium text-text-primary">{engine.label}</span>
              <span className="text-text-secondary">
                {' '}
                &middot; {engine.available ? 'ready' : engine.reason}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {!engines.some(e => e.available) && (
        <div className="banner-warning rounded-lg p-3 text-sm" role="status">
          No speech engine is available on this machine, so takes cannot be rendered. Install one of the engines above
          and reload this page.
        </div>
      )}
      <form onSubmit={save} className="flex flex-wrap items-end gap-2">
        <label className="block flex-1 min-w-64">
          <span className="form-label">Piper voice model (.onnx, absolute path)</span>
          <input
            className="form-input w-full font-mono text-sm"
            value={model}
            onChange={e => setModel(e.target.value)}
            placeholder="/path/to/voice.onnx"
            data-testid="vocals-piper-model"
          />
        </label>
        <button type="submit" className="btn btn-secondary" disabled={saving}>
          Save
        </button>
      </form>
    </div>
  );
}
