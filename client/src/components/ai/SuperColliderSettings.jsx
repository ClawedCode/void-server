import React, { useEffect, useState } from 'react';
import { AlertTriangle, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import { inputClass } from './ui';
import { Spinner, confirm } from '../ui';
import { apiJson } from '../../utils/api';

const SETTINGS_URL = '/api/audio/engines/supercollider/settings';

const NATIVE_WARNING =
  "Native mode runs SuperCollider code with Void Server's own permissions: the code can read and write your files and reach the network. Void Server runs only code you wrote or changed yourself: code from peers and AI-written code are refused until you change them in the editor (saving them unchanged is not enough). A render that runs out of time has its whole process group killed.";

const MODES = [
  {
    id: 'docker',
    label: 'Docker sandbox',
    hint: 'Recommended: each render runs in a throwaway container with no network, a read-only file system and capped memory and time.',
  },
  {
    id: 'native',
    label: 'Native',
    hint: 'Your own SuperCollider install (sclang and scsynth), for hosts without Docker.',
  },
];

/**
 * SuperColliderSettings - how SuperCollider renders here: the Docker sandbox (default) or the owner's
 * own install (native mode, with its warning and confirmation), and the program paths for native mode.
 * Saved to data/audio/supercollider.json through PUT /api/audio/engines/supercollider/settings (local or
 * admin token). onChanged() reloads the engine list.
 */
export default function SuperColliderSettings({ onChanged }) {
  const [settings, setSettings] = useState(null);
  const [paths, setPaths] = useState({ sclang: '', scsynth: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    apiJson(SETTINGS_URL).then(
      body => {
        setSettings(body.settings);
        setPaths({ sclang: body.settings.sclang || '', scsynth: body.settings.scsynth || '' });
      },
      err => setError(err.message)
    );
  }, []);

  const save = async changes => {
    setSaving(true);
    const body = await apiJson(SETTINGS_URL, { method: 'PUT', body: changes }).catch(err => {
      toast.error(`Could not save the SuperCollider settings: ${err.message}`);
      return null;
    });
    setSaving(false);
    if (!body) return;
    setSettings(body.settings);
    setPaths({ sclang: body.settings.sclang || '', scsynth: body.settings.scsynth || '' });
    toast.success('SuperCollider settings saved');
    onChanged();
  };

  const chooseMode = async mode => {
    if (mode === settings.mode) return;
    if (mode === 'native') {
      const yes = await confirm({
        title: 'Run SuperCollider natively?',
        body: NATIVE_WARNING,
        confirmLabel: 'Use native mode',
        danger: true,
      });
      if (!yes) return;
    }
    save({ mode });
  };

  if (error) {
    return (
      <p className="text-xs text-[var(--color-text-secondary)]">
        SuperCollider settings could not be loaded: {error}
      </p>
    );
  }
  if (!settings) return <Spinner size={14} inline />;

  const native = settings.mode === 'native';
  const changed =
    paths.sclang !== (settings.sclang || '') || paths.scsynth !== (settings.scsynth || '');

  return (
    <div className="space-y-3" data-testid="supercollider-settings">
      <fieldset className="space-y-1" disabled={saving}>
        <legend className="text-xs text-[var(--color-text-tertiary)] mb-1">Renders run in</legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {MODES.map(mode => (
            <label
              key={mode.id}
              className={`flex items-start gap-2 p-2 rounded border cursor-pointer touch-target ${
                settings.mode === mode.id
                  ? 'border-[var(--color-primary)] bg-[var(--color-primary)]/10'
                  : 'border-[var(--color-border)]'
              }`}
            >
              <input
                type="radio"
                name="supercollider-mode"
                value={mode.id}
                checked={settings.mode === mode.id}
                onChange={() => chooseMode(mode.id)}
                className="mt-1"
                data-testid={`supercollider-mode-${mode.id}`}
              />
              <span className="text-sm text-[var(--color-text-primary)]">
                {mode.label}
                <span className="block text-xs text-[var(--color-text-secondary)]">
                  {mode.hint}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {native && (
        <>
          <p
            className="text-xs text-[var(--color-warning)] flex items-start gap-1"
            data-testid="supercollider-native-warning"
          >
            <AlertTriangle className="w-3 h-3 mt-0.5 flex-shrink-0" aria-hidden="true" />
            <span>{NATIVE_WARNING}</span>
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {['sclang', 'scsynth'].map(program => (
              <div key={program}>
                <label
                  htmlFor={`supercollider-${program}`}
                  className="block text-xs text-[var(--color-text-tertiary)] mb-1"
                >
                  {program} path (optional; found on PATH otherwise)
                </label>
                <input
                  id={`supercollider-${program}`}
                  value={paths[program]}
                  onChange={e => setPaths(prev => ({ ...prev, [program]: e.target.value }))}
                  placeholder={`/usr/bin/${program}`}
                  spellCheck={false}
                  className={`${inputClass} font-mono`}
                  data-testid={`supercollider-path-${program}`}
                />
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => save({ sclang: paths.sclang.trim(), scsynth: paths.scsynth.trim() })}
            disabled={saving || !changed}
            className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1 touch-target"
            data-testid="supercollider-paths-save"
          >
            {saving ? <Spinner size={12} inline /> : <Save className="w-3 h-3" />}
            Save paths
          </button>
        </>
      )}
    </div>
  );
}
