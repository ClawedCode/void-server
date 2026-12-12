import React, { useEffect, useState } from 'react';
import { Download, Film, Square, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { EmptyState, ProgressBar, Spinner, confirm } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { formatDate, formatDuration } from '@void/utils/format';
import { isActive, renderSummary, statusBadge } from '../lib/studio.js';

// The finished file, fetched with the owner credential and shown through an object URL (an <img> or
// <video> src pointing at the API could not send the Authorization header), with a download link
const Preview = ({ render }) => {
  const { fetch } = usePluginApi();
  const [url, setUrl] = useState(null);

  useEffect(() => {
    let cancelled = false;
    let objectUrl = null;
    fetch(`/renders/${render.id}/file`)
      .then(res => {
        if (!res.ok) throw new Error(`Could not load the render (${res.status})`);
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
  }, [fetch, render.id]);

  if (!url) return <Spinner size="sm" />;
  const video = render.contentType === 'video/mp4';
  return (
    <div className="space-y-2">
      {video ? (
        <video
          src={url}
          controls
          loop
          playsInline
          className="w-full max-w-xl rounded-lg border border-border bg-surface"
          data-testid={`blender-preview-${render.id}`}
        >
          <track kind="captions" />
        </video>
      ) : (
        <img
          src={url}
          alt={`Render ${render.id}`}
          className="w-full max-w-xl rounded-lg border border-border bg-surface"
          data-testid={`blender-preview-${render.id}`}
        />
      )}
      <a
        href={url}
        download={render.file}
        className="btn btn-secondary btn-sm inline-flex items-center gap-1"
        data-testid="blender-download"
      >
        <Download className="w-4 h-4" aria-hidden="true" />
        Download {video ? 'MP4' : 'PNG'}
      </a>
    </div>
  );
};

const QualityLine = ({ render }) => {
  const { quality } = render;
  if (!quality) return null;
  const parts =
    quality.kind === 'video'
      ? [quality.flashSafe ? 'Flash-safe' : 'Fails the flash check', `quality ${quality.score}/100`]
      : [quality.passed ? 'Frame check passed' : 'Frame check found issues'];
  return (
    <div className="text-xs text-text-secondary space-y-1" data-testid="blender-quality">
      <p>{parts.join(' · ')}</p>
      {quality.issues.length > 0 && (
        <ul className="list-disc pl-4 text-text-tertiary">
          {quality.issues.map(issue => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
    </div>
  );
};

const RenderRow = ({ render, schema, onChanged }) => {
  const { request } = usePluginApi();
  const [busy, setBusy] = useState(false);
  const badge = statusBadge(render.status);
  const active = isActive(render.status);

  const cancel = async () => {
    setBusy(true);
    const data = await request(`/renders/${render.id}/cancel`, { method: 'POST', failure: 'Could not cancel the render' });
    setBusy(false);
    if (data) onChanged();
  };

  const remove = async () => {
    const yes = await confirm({ title: 'Delete this render?', body: 'Its file is deleted too.', confirmLabel: 'Delete', danger: true });
    if (!yes) return;
    const data = await request(`/renders/${render.id}`, { method: 'DELETE', failure: 'Could not delete the render' });
    if (data) onChanged();
  };

  return (
    <li className="border border-border rounded-lg p-4 space-y-3" data-testid={`blender-render-${render.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1 flex-1 min-w-48">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className={badge.className} data-testid="blender-render-status">
              {badge.label}
            </span>
            <span className="text-text-secondary break-words">{renderSummary(render, schema)}</span>
          </div>
          {render.params.text && <p className="text-sm text-text-primary break-all">“{render.params.text}”</p>}
          <p className="text-xs text-text-tertiary">
            {formatDate(render.createdAt)}
            {render.renderMs !== undefined && ` · ${formatDuration(render.renderMs)}`}
            {render.engine && ` · ${render.engine.replace('BLENDER_', '').toLowerCase()}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {active ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm inline-flex items-center gap-1"
              onClick={cancel}
              disabled={busy}
              data-testid="blender-cancel"
            >
              <Square className="w-4 h-4" aria-hidden="true" />
              Cancel
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-danger btn-sm touch-target"
              onClick={remove}
              aria-label="Delete render"
              data-testid="blender-delete"
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      {active &&
        (render.progress ? (
          <ProgressBar value={render.progress.done} max={render.progress.total} label={`Frames rendered for ${render.id}`} />
        ) : (
          <Spinner size="sm" label={`Render ${render.status}`} showLabel />
        ))}
      {render.status === 'rendering' && render.progress && (
        <p className="text-xs text-text-tertiary">
          Frame {render.progress.done} of {render.progress.total}
        </p>
      )}
      {(render.status === 'failed' || render.status === 'flagged') && (
        <p className="text-xs text-error whitespace-pre-wrap break-words">{render.error}</p>
      )}
      <QualityLine render={render} />
      {render.status === 'done' && <Preview render={render} />}
    </li>
  );
};

export default function RenderList({ renders, schema, onChanged }) {
  return (
    <div className="card space-y-4" data-testid="blender-renders">
      <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
        <Film className="w-5 h-5 text-primary" />
        Renders
      </h2>
      {!renders ? (
        <Spinner label="Loading renders" showLabel />
      ) : renders.length === 0 ? (
        <EmptyState icon={Film} title="No renders yet" hint="Pick a scene above and render it." />
      ) : (
        <ul className="space-y-3">
          {renders.map(render => (
            <RenderRow key={render.id} render={render} schema={schema} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </div>
  );
}
