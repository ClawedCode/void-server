import React, { useState } from 'react';
import { Download, Trash2, ExternalLink, X } from 'lucide-react';
import toast from 'react-hot-toast';
import useSseAction from './useSseAction';
import { Pill, StreamLog } from './ui';
import { Spinner, confirm } from '../ui';
import { apiJson } from '../../utils/api';
import { useAudioEngines } from '../../hooks/useAudioEngines';
import { engineCard, installPill } from '../../lib/audioEngines.js';
import SuperColliderSettings from './SuperColliderSettings';

// One opt-in audio engine: what it is, its license and source, install, reinstall and remove. Strudel's
// install fetches the pinned release into data/vendor/; SuperCollider's builds its sandbox image with
// Docker, or runs the owner's own install in native mode (docs/SECURITY.md).
const EngineCard = ({ entry, onChanged }) => {
  const install = useSseAction(`/api/audio/engines/${entry.id}/install`);
  const [removing, setRemoving] = useState(false);
  const [tone, label] = installPill(entry);
  const card = engineCard(entry);

  const runInstall = async () => {
    const ok = await install.run({});
    if (ok) toast.success(`${entry.name} installed`);
    else toast.error(`${entry.name}: install failed`);
    onChanged();
  };

  const remove = async () => {
    const yes = await confirm({
      title: `Remove ${entry.name}?`,
      body: card.removeBody,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!yes) return;
    setRemoving(true);
    await apiJson(`/api/audio/engines/${entry.id}`, { method: 'DELETE' }).then(
      () => toast.success(`${entry.name} removed`),
      err => toast.error(`Could not remove ${entry.name}: ${err.message}`)
    );
    setRemoving(false);
    onChanged();
  };

  return (
    <li data-testid={`audio-engine-${entry.id}`} className="card flex flex-wrap items-center gap-3">
      <div className="min-w-[16rem] flex-1 space-y-1">
        <div className="font-medium text-[var(--color-text-primary)]">
          {entry.name}{' '}
          <span className="text-xs text-[var(--color-text-secondary)]">audio engine</span>
        </div>
        <div className="text-xs text-[var(--color-text-secondary)]">
          {entry.license} · {card.note}
          {entry.source && (
            <>
              {' · '}
              <a
                href={entry.source}
                target="_blank"
                rel="noreferrer"
                className="underline inline-flex items-center gap-0.5"
              >
                source code
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
            </>
          )}
        </div>
        {(card.blocked || (entry.reason && entry.state !== 'not-installed')) && (
          <div className="text-xs text-[var(--color-warning)]" data-testid="audio-engine-reason">
            {card.blocked || entry.reason}
          </div>
        )}
      </div>
      <Pill tone={tone} data-testid={`audio-engine-pill-${entry.id}`}>
        {label}
      </Pill>
      <div className="flex gap-2">
        {card.install && (
          <button
            onClick={runInstall}
            disabled={install.running || removing}
            data-testid={`audio-engine-install-${entry.id}`}
            className="btn btn-primary text-xs py-1 px-3 flex items-center gap-1 touch-target"
          >
            {install.running ? <Spinner size={12} inline /> : <Download className="w-3 h-3" />}
            {card.installLabel}
          </button>
        )}
        {install.running && (
          <button
            onClick={install.cancel}
            className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1 touch-target"
          >
            <X className="w-3 h-3" />
            Cancel
          </button>
        )}
        {card.remove && !install.running && (
          <button
            onClick={remove}
            disabled={removing}
            data-testid={`audio-engine-remove-${entry.id}`}
            className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1 touch-target"
          >
            {removing ? <Spinner size={12} inline /> : <Trash2 className="w-3 h-3" />}
            Remove
          </button>
        )}
      </div>
      {entry.id === 'supercollider' && (
        <div className="w-full">
          <SuperColliderSettings onChanged={onChanged} />
        </div>
      )}
      <div className="w-full">
        <StreamLog
          lines={install.lines}
          running={install.running}
          error={install.error}
          testId={`audio-engine-log-${entry.id}`}
        />
      </div>
    </li>
  );
};

/**
 * AudioEnginesSection - the audio engines the owner installs separately (ADR 0015). Shown on the
 * Software view, also in Docker: the files go into the data directory, not the image.
 */
export default function AudioEnginesSection() {
  const { engines, error, reload } = useAudioEngines();

  if (error) {
    return (
      <p className="text-sm text-[var(--color-text-secondary)]" data-testid="audio-engines-error">
        {error.status === 404
          ? 'Audio engines: the Audio feature is turned off (Settings › Features).'
          : `Audio engines could not be loaded: ${error.message}`}
      </p>
    );
  }
  if (!engines) {
    return (
      <div className="flex items-center gap-2 text-[var(--color-text-secondary)]">
        <Spinner size={16} inline />
        Loading audio engines...
      </div>
    );
  }
  const optional = engines.filter(entry => entry.state);
  if (!optional.length) return null;

  return (
    <section className="space-y-2" data-testid="audio-engines">
      <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">Audio engines</h3>
      <p className="text-sm text-[var(--color-text-secondary)]">
        Engines for library tracks beside the built-in Tone.js. Each is a separate program under its
        own license that you install here and can remove again: Strudel is fetched at a pinned
        release and checked against its hashes; SuperCollider runs from a Docker image built on this
        machine.
      </p>
      <ul className="space-y-2">
        {optional.map(entry => (
          <EngineCard key={entry.id} entry={entry} onChanged={reload} />
        ))}
      </ul>
    </section>
  );
}
