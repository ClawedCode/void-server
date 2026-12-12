import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Library, ListMusic, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { EmptyState, Spinner, confirm } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { formatDate } from '@void/utils/format';
import { ACTIVE, carrierSummary, formatSeconds, statusBadge } from '../lib/view.js';

// The take's WAV, fetched with the owner credential and played through an object URL
// (an <audio src> to the API could not send the Authorization header)
const TakeAudio = ({ id }) => {
  const { fetch } = usePluginApi();
  const [url, setUrl] = useState(null);

  useEffect(() => {
    let cancelled = false;
    let objectUrl = null;
    fetch(`/takes/${id}/audio`)
      .then(res => {
        if (!res.ok) throw new Error(`Could not load the take (${res.status})`);
        return res.blob();
      })
      .then(blob => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(err => {
        if (!cancelled) toast.error(err.message);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [fetch, id]);

  if (!url) return <Spinner size="sm" />;
  return (
    <audio controls src={url} className="w-full" data-testid={`vocals-take-audio-${id}`}>
      <track kind="captions" />
    </audio>
  );
};

const TakeRow = ({ take, onChanged }) => {
  const { request } = usePluginApi();
  const [busy, setBusy] = useState(false);
  const badge = statusBadge(take.status);

  const save = async () => {
    setBusy(true);
    const data = await request(`/takes/${take.id}/save`, { method: 'POST', failure: 'Could not save to the library' });
    setBusy(false);
    if (!data) return;
    toast.success(`Saved to the library as ${data.track.id}`);
    onChanged();
  };

  const remove = async () => {
    const yes = await confirm({
      title: 'Delete this take?',
      body: take.libraryTrackId ? 'The copy in the audio library stays.' : 'Its audio is deleted too.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!yes) return;
    const data = await request(`/takes/${take.id}`, { method: 'DELETE', failure: 'Could not delete the take' });
    if (data) onChanged();
  };

  return (
    <li className="border border-border rounded-lg p-4 space-y-3" data-testid={`vocals-take-${take.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className={badge.className} data-testid="vocals-take-status">
              {badge.label}
            </span>
            <span className="text-text-secondary">{carrierSummary(take.carrier)}</span>
            {take.durationSec !== undefined && (
              <span className="text-text-tertiary">&middot; {formatSeconds(take.durationSec)}</span>
            )}
          </div>
          <p className="text-sm text-text-primary line-clamp-2 break-words">{take.text}</p>
          <p className="text-xs text-text-tertiary">
            {take.engine} &middot; {take.voice} &middot; {formatDate(take.createdAt)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {take.status === 'done' &&
            (take.libraryTrackId ? (
              <Link
                to={`/audio/library/${take.libraryTrackId}`}
                className="btn btn-secondary btn-sm inline-flex items-center gap-1"
                data-testid="vocals-take-library-link"
              >
                <Library className="w-4 h-4" aria-hidden="true" />
                In library
              </Link>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm inline-flex items-center gap-1"
                onClick={save}
                disabled={busy}
                data-testid="vocals-take-save"
              >
                <Library className="w-4 h-4" aria-hidden="true" />
                Save to library
              </button>
            ))}
          {take.status !== 'rendering' && (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={remove}
              aria-label="Delete take"
              data-testid="vocals-take-delete"
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      {ACTIVE.includes(take.status) && <Spinner size="sm" label={`Take ${take.status}`} showLabel />}
      {take.status === 'failed' && <p className="text-xs text-error whitespace-pre-wrap break-words">{take.error}</p>}
      {take.status === 'done' && <TakeAudio id={take.id} />}
    </li>
  );
};

export default function TakeList({ takes, onChanged }) {
  return (
    <div className="card space-y-4" data-testid="vocals-takes">
      <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
        <ListMusic className="w-5 h-5 text-primary" />
        Takes
      </h2>
      {!takes ? (
        <Spinner label="Loading takes" showLabel />
      ) : takes.length === 0 ? (
        <EmptyState icon={ListMusic} title="No takes yet" hint="Write some text above and render your first take." />
      ) : (
        <ul className="space-y-3">
          {takes.map(take => (
            <TakeRow key={take.id} take={take} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </div>
  );
}
