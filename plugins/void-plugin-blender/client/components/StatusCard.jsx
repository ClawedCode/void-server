import React, { useState } from 'react';
import { CheckCircle, Cpu, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { usePluginApi } from '@void/contexts/PluginContext';

// Whether Blender (and ffmpeg) were found, with an install hint when not, plus the owner's Blender path
export default function StatusCard({ status, onSaved }) {
  const { request } = usePluginApi();
  const { blender, ffmpeg, settings } = status;
  const [blenderPath, setBlenderPath] = useState(settings.blenderPath || '');
  const [saving, setSaving] = useState(false);

  const save = async e => {
    e.preventDefault();
    setSaving(true);
    const data = await request('/settings', {
      method: 'PUT',
      body: { blenderPath: blenderPath.trim() || null },
      failure: 'Could not save the Blender path',
    });
    setSaving(false);
    if (!data) return;
    toast.success(data.settings.blenderPath ? 'Blender path saved' : 'Blender path cleared; looking in the usual places');
    onSaved();
  };

  return (
    <div className="card space-y-4" data-testid="blender-status">
      <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
        <Cpu className="w-5 h-5 text-primary" />
        Blender
      </h2>
      <ul className="space-y-2 text-sm">
        <li className="flex items-start gap-2" data-testid="blender-status-blender">
          {blender.available ? (
            <CheckCircle className="w-4 h-4 mt-0.5 text-success shrink-0" aria-hidden="true" />
          ) : (
            <XCircle className="w-4 h-4 mt-0.5 text-text-tertiary shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0">
            <span className="font-medium text-text-primary">
              {blender.available ? `Blender ${blender.version}` : 'Blender not available'}
            </span>
            {blender.path && <span className="block text-xs text-text-tertiary font-mono break-all">{blender.path}</span>}
          </span>
        </li>
        <li className="flex items-start gap-2" data-testid="blender-status-ffmpeg">
          {ffmpeg ? (
            <CheckCircle className="w-4 h-4 mt-0.5 text-success shrink-0" aria-hidden="true" />
          ) : (
            <XCircle className="w-4 h-4 mt-0.5 text-text-tertiary shrink-0" aria-hidden="true" />
          )}
          <span className="text-text-secondary">
            {ffmpeg ? 'ffmpeg ready: MP4 output is available' : 'ffmpeg not found: PNG stills only'}
          </span>
        </li>
      </ul>
      {!blender.available && (
        <div className="banner-warning rounded-lg p-3 text-sm space-y-1" role="status" data-testid="blender-install-hint">
          <p>{blender.reason}</p>
          <p>
            Nothing is installed for you. Install Blender 3.6 or newer from blender.org yourself, then reload this page
            or set its path below.
          </p>
        </div>
      )}
      <form onSubmit={save} className="flex flex-wrap items-end gap-2">
        <label className="block flex-1 min-w-48">
          <span className="form-label">Blender program (absolute path, optional)</span>
          <input
            className="form-input w-full font-mono text-sm"
            value={blenderPath}
            onChange={e => setBlenderPath(e.target.value)}
            placeholder="/Applications/Blender.app/Contents/MacOS/Blender"
            data-testid="blender-path"
          />
        </label>
        <button type="submit" className="btn btn-secondary" disabled={saving} data-testid="blender-path-save">
          Save
        </button>
      </form>
    </div>
  );
}
