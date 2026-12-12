import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Check, X, Trash2, UploadCloud, Play, Clapperboard } from 'lucide-react';
import { EmptyState, Spinner } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { approveView, exportView, statusView } from '../lib/view.js';

// The selected creation's video, fetched with the owner credential into an object URL
// (a <video src> pointing at the API could not send the Authorization header).
const Player = ({ creation }) => {
  const api = usePluginApi();
  const [url, setUrl] = useState(null);
  const id = creation?.id;
  const ready = Boolean(creation) && !['rendering', 'failed'].includes(creation.status);

  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    let objectUrl = null;
    api.fetch(`/creations/${id}/file`)
      .then(res => {
        if (!res.ok) throw new Error(`Could not load the video (${res.status})`);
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
      setUrl(null);
    };
  }, [api, id, ready]);

  if (!creation) return null;
  if (!ready) return null;
  if (!url) return <Spinner label="Loading the video" showLabel />;
  return creation.settings.format === 'gif' ? (
    <img src={url} loading="lazy" alt={creation.title} className="w-full rounded border border-border bg-background" data-testid="animation-player" />
  ) : (
    <video
      src={url}
      controls
      loop
      autoPlay
      muted
      playsInline
      className="w-full rounded border border-border bg-background"
      data-testid="animation-player"
    />
  );
};

const QualityLine = ({ quality }) => {
  if (!quality) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-text-secondary">
        Score <span className="text-text-primary font-semibold">{quality.score ?? '–'}</span>/100
      </span>
      {quality.flashSafe === true && <span className="badge badge-success">Flash safe</span>}
      {quality.flashSafe === false && <span className="badge badge-danger">Fails the flash check</span>}
      {quality.flashSafe === null && <span className="badge badge-warning">Not checked</span>}
    </div>
  );
};

const CreationRow = ({ creation, selected, ipfs, onSelect, onAction, onDelete }) => {
  const status = statusView(creation.status);
  const approve = approveView(creation);
  const exporting = exportView(creation, ipfs);
  const canReject = ['rendered', 'approved'].includes(creation.status);
  return (
    <li
      className={`rounded border p-3 space-y-2 ${selected ? 'border-primary bg-primary/5' : 'border-border'}`}
      data-testid={`creation-${creation.id}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="flex items-center gap-1 font-semibold text-text-primary hover:text-primary"
          onClick={() => onSelect(creation.id)}
          title="Play"
        >
          <Play className="w-4 h-4" aria-hidden="true" />
          {creation.title}
        </button>
        <span className={`badge ${status.badge}`} data-testid="creation-status">
          {status.label}
          {creation.status === 'rendering' && ` ${Math.round((creation.progress || 0) * 100)}%`}
        </span>
        <span className="text-xs text-text-tertiary">
          {creation.settings.width}×{creation.settings.height} · {creation.settings.durationSec}s · {creation.settings.format}
        </span>
      </div>
      <QualityLine quality={creation.quality} />
      {creation.quality?.issues?.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-text-secondary">
          {creation.quality.issues.map(issue => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
      {creation.error && <p className="text-xs text-error">{creation.error}</p>}
      {creation.cid && (
        <p className="text-xs text-text-secondary break-all" data-testid="creation-cid">
          CID <span className="font-mono text-text-primary">{creation.cid}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-success-outline btn-sm flex items-center gap-1"
          disabled={!approve.enabled}
          title={approve.reason}
          onClick={() => onAction(creation, 'approve')}
          data-testid="creation-approve"
        >
          <Check className="w-4 h-4" aria-hidden="true" /> Approve
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm flex items-center gap-1"
          disabled={!canReject}
          onClick={() => onAction(creation, 'reject')}
          data-testid="creation-reject"
        >
          <X className="w-4 h-4" aria-hidden="true" /> Reject
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm flex items-center gap-1"
          disabled={!exporting.enabled}
          title={exporting.reason}
          onClick={() => onAction(creation, 'export')}
          data-testid="creation-export"
        >
          <UploadCloud className="w-4 h-4" aria-hidden="true" /> Export to IPFS
        </button>
        <button
          type="button"
          className="btn btn-danger btn-sm flex items-center gap-1"
          onClick={() => onDelete(creation)}
          data-testid="creation-delete"
        >
          <Trash2 className="w-4 h-4" aria-hidden="true" /> Delete
        </button>
      </div>
      {!exporting.enabled && creation.status === 'approved' && (
        <p className="text-xs text-text-tertiary" data-testid="creation-export-reason">
          Export unavailable: {exporting.reason}
        </p>
      )}
    </li>
  );
};

export default function CreationsPanel({ creations, loading, selectedId, ipfs, onSelect, onAction, onDelete }) {
  const selected = creations.find(c => c.id === selectedId) || null;
  return (
    <section className="card space-y-3" aria-label="Creations" data-testid="animation-creations">
      <h2 className="text-lg font-semibold text-text-primary">Creations</h2>
      <Player creation={selected} />
      {loading && <Spinner label="Loading creations" />}
      {!loading && creations.length === 0 && (
        <EmptyState icon={Clapperboard} title="No creations yet" hint="Pick a skill, preview a frame, then render a video." compact />
      )}
      <ul className="space-y-2">
        {creations.map(creation => (
          <CreationRow
            key={creation.id}
            creation={creation}
            selected={creation.id === selectedId}
            ipfs={ipfs}
            onSelect={onSelect}
            onAction={onAction}
            onDelete={onDelete}
          />
        ))}
      </ul>
    </section>
  );
}
