import { useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { CheckCircle, AlertTriangle, Save, Scale } from 'lucide-react';
import { Modal } from '../ui';
import { apiJson } from '../../utils/api';
import AudioPreviewPlayer from './AudioPreviewPlayer';
import {
  DEFAULT_ENGINE,
  INSTALL_PATH,
  STARTER_CODE,
  engineEntry,
  engineLabel,
  engineProblem,
  sandboxSummary,
} from '../../lib/audioEngines.js';

// The mood the generator uses when none is chosen
const DEFAULT_MOOD = 'content-aware';

const fieldClass =
  'w-full px-3 py-2 bg-[var(--color-background)] border border-[var(--color-border)] rounded text-sm text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)]';

// How SuperCollider renders here (Docker sandbox or native mode), for the editor and render panel
export const SandboxNote = ({ entry }) => {
  const summary = sandboxSummary(entry);
  if (!summary) return null;
  const [tone, text] = summary;
  return (
    <p
      className={`text-xs ${tone === 'warning' ? 'text-[var(--color-warning)]' : 'text-[var(--color-text-tertiary)]'}`}
      data-testid="engine-sandbox"
    >
      {text}
    </p>
  );
};

// The engine's license and source, wherever an engine that is not part of Void Server is offered
export const EngineLicense = ({ entry }) =>
  entry.license && entry.id !== DEFAULT_ENGINE ? (
    <p
      className="text-xs text-[var(--color-text-tertiary)] flex items-start gap-1"
      data-testid="engine-license"
    >
      <Scale className="w-3 h-3 mt-0.5 flex-shrink-0" aria-hidden="true" />
      <span>
        {entry.name} is {entry.license}, a separate program{' '}
        {entry.id === 'supercollider'
          ? 'that runs from a Docker image built on this machine (or your own install, in native mode)'
          : 'installed into your data directory'}
        , not part of Void Server.{' '}
        {entry.source && (
          <a href={entry.source} target="_blank" rel="noreferrer" className="underline">
            Source code
          </a>
        )}
      </span>
    </p>
  ) : null;

const CheckList = ({ result }) => {
  if (!result) return null;
  const problems = result.errors || [];
  const warnings = result.warnings || [];
  return (
    <div className="space-y-1 text-xs" data-testid="track-editor-check">
      {result.ok ? (
        <span className="badge badge-success inline-flex items-center gap-1">
          <CheckCircle className="w-3 h-3" aria-hidden="true" />
          Ready to render
        </span>
      ) : (
        <span className="badge badge-warning inline-flex items-center gap-1">
          <AlertTriangle className="w-3 h-3" aria-hidden="true" />
          {result.message}
        </span>
      )}
      {[...problems, ...warnings].length > 0 && (
        <ul className="list-disc pl-5 text-[var(--color-text-secondary)] space-y-0.5">
          {[...problems, ...warnings].map(p => (
            <li key={`${p.line}-${p.column}-${p.code}`}>
              {p.line ? `Line ${p.line}: ` : ''}
              {p.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

/**
 * TrackEditor - write a new track, or replace a track's code, for one of the audio engines. Check runs
 * the engine's static checks on the server (POST /api/audio/render/check); the player previews the code in
 * its sandboxed frame. track: the track being edited (null for a new one); moods: [{ value, label }];
 * onSaved(track) after a save.
 */
export default function TrackEditor({ open, onClose, track = null, engines, moods = [], onSaved }) {
  const [engine, setEngine] = useState(track?.engine || DEFAULT_ENGINE);
  const [code, setCode] = useState(track?.audioCode ?? STARTER_CODE[DEFAULT_ENGINE]);
  const [mood, setMood] = useState(
    track?.mood ||
      (moods.some(m => m.value === DEFAULT_MOOD) ? DEFAULT_MOOD : moods[0]?.value) ||
      DEFAULT_MOOD
  );
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(false);
  const entry = engineEntry(engines, engine);
  const unavailable = engineProblem(engines, engine);

  const chooseEngine = next => {
    // An untouched starting point follows the engine
    if (!track && code === STARTER_CODE[engine]) setCode(STARTER_CODE[next] || '');
    setEngine(next);
    setCheck(null);
  };

  const runCheck = async () => {
    setBusy(true);
    const result = await apiJson('/api/audio/render/check', {
      method: 'POST',
      body: { code, engine },
    }).then(
      body => ({ ok: true, warnings: body.warnings }),
      err => ({
        ok: false,
        message: err.message,
        errors: err.data?.errors || [],
        warnings: [],
      })
    );
    setBusy(false);
    setCheck(result);
  };

  const save = async () => {
    setBusy(true);
    const request = track
      ? apiJson(`/api/audio/library/${encodeURIComponent(track.id)}/code`, {
          method: 'PUT',
          body: { code, engine },
        })
      : apiJson('/api/audio/library', { method: 'POST', body: { code, engine, mood } });
    const result = await request.catch(err => {
      toast.error(`Could not save: ${err.message}`);
      return null;
    });
    setBusy(false);
    if (!result) return;
    toast.success(track ? 'Code saved' : 'Track created');
    onSaved(result.track);
  };

  const selectable = (engines || [entry]).filter(e => e.id === engine || e.available || e.state);

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      title={track ? `Edit ${track.id}` : 'New track'}
      description="Write the track's code; check it (and play it, for Tone.js and Strudel) before you save."
      testId="track-editor"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={runCheck}
            disabled={busy || !code.trim()}
            data-testid="track-editor-check-button"
          >
            Check
          </button>
          <button
            type="button"
            className="btn btn-primary flex items-center gap-1"
            onClick={save}
            disabled={busy || !code.trim()}
            data-testid="track-editor-save"
          >
            <Save className="w-4 h-4" aria-hidden="true" />
            Save
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="track-editor-engine"
              className="block text-xs text-[var(--color-text-tertiary)] mb-1"
            >
              Engine
            </label>
            <select
              id="track-editor-engine"
              value={engine}
              onChange={e => chooseEngine(e.target.value)}
              className={fieldClass}
              data-testid="track-editor-engine"
            >
              {selectable.map(e => (
                <option key={e.id} value={e.id}>
                  {e.license && e.id !== DEFAULT_ENGINE ? `${e.name} (${e.license})` : e.name}
                </option>
              ))}
            </select>
          </div>
          {!track && (
            <div>
              <label
                htmlFor="track-editor-mood"
                className="block text-xs text-[var(--color-text-tertiary)] mb-1"
              >
                Mood
              </label>
              <select
                id="track-editor-mood"
                value={mood}
                onChange={e => setMood(e.target.value)}
                className={fieldClass}
              >
                {moods.map(m => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <EngineLicense entry={entry} />
        <SandboxNote entry={entry} />
        {engine === 'strudel' && (
          <p
            className="text-xs text-[var(--color-text-tertiary)]"
            data-testid="track-editor-samples"
          >
            Sample files: upload them in {/* A new tab, so the code being edited here stays */}
            <Link to="/audio/samples" target="_blank" rel="noreferrer" className="underline">
              Audio › Samples
            </Link>{' '}
            and load them with{' '}
            <code>samples(&#123; kick: &apos;samples/kick.wav&apos; &#125;)</code>.
          </p>
        )}
        {unavailable && (
          <p className="text-xs text-warning" data-testid="track-editor-engine-missing">
            {unavailable}. Checks work now; playing and rendering need {engineLabel(engine)}.{' '}
            {entry.state && (
              <Link to={INSTALL_PATH} className="underline">
                Open Software settings
              </Link>
            )}
          </p>
        )}

        <div>
          <label
            htmlFor="track-editor-code"
            className="block text-xs text-[var(--color-text-tertiary)] mb-1"
          >
            {engineLabel(engine)} code
          </label>
          <textarea
            id="track-editor-code"
            value={code}
            onChange={e => {
              setCode(e.target.value);
              setCheck(null);
            }}
            rows={14}
            spellCheck={false}
            className={`${fieldClass} font-mono text-xs`}
            data-testid="track-editor-code"
          />
        </div>

        <CheckList result={check} />

        {code.trim() && (
          <AudioPreviewPlayer
            key={`${engine}:${code}`}
            toneJsCode={code}
            engine={engine}
            unavailable={unavailable}
          />
        )}
      </div>
    </Modal>
  );
}
