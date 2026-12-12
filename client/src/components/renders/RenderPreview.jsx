import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Download } from 'lucide-react';
import { Spinner } from '../ui';
// eslint-disable-next-line no-restricted-imports -- loads the render file as a blob
import { apiFetch } from '../../utils/api';
import { RENDER_SIZE_FORMAT, qualitySummary } from '../../lib/renders';
import { formatBytes } from '../../utils/format';

const QualityPanel = ({ render }) => {
  const summary = qualitySummary(render);
  if (!summary) {
    return render.qualityError ? (
      <p className="text-xs text-warning">Quality checks could not run: {render.qualityError}</p>
    ) : null;
  }
  return (
    <div className="space-y-2" data-testid="render-quality">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-text-secondary">Quality score</span>
        <span className="text-lg font-semibold text-text-primary" data-testid="render-score">
          {summary.score ?? '–'}
        </span>
        <span className="text-xs text-text-tertiary">/ 100</span>
        {summary.flashSafe ? (
          <span className="badge badge-success" data-testid="render-flash">
            Flash safe
          </span>
        ) : (
          <span className="badge badge-danger" data-testid="render-flash">
            Fails the flash check
          </span>
        )}
      </div>
      {summary.issues.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-text-secondary space-y-1">
          {summary.issues.map(issue => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
    </div>
  );
};

// The selected finished render, fetched with the owner credential and shown through an object URL
// (a <video src> to the API could not send the Authorization header).
const RenderPreview = ({ render }) => {
  const [url, setUrl] = useState(null);
  const id = render?.id;
  const ready = render?.status === 'done';

  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    let objectUrl = null;
    apiFetch(`/api/media/renders/${id}/file`)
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
      setUrl(null);
    };
  }, [id, ready]);

  if (!render) return null;
  const isVideo = render.format === 'mp4' || render.format === 'webm';

  return (
    <section className="card space-y-3" aria-label="Render preview" data-testid="render-preview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-text-primary">Preview</h2>
        {url && (
          <a
            href={url}
            download={render.file}
            className="btn btn-secondary btn-sm flex items-center gap-1"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            Download
          </a>
        )}
      </div>
      {!ready && (
        <p className="text-sm text-text-secondary">
          {render.status === 'failed'
            ? 'This render failed.'
            : 'The preview appears when the render is done.'}
        </p>
      )}
      {ready && !url && <Spinner label="Loading the render" showLabel />}
      {url &&
        (isVideo ? (
          <video
            src={url}
            controls
            loop
            autoPlay
            muted
            playsInline
            className="w-full max-h-[60vh] rounded border border-border bg-background"
            data-testid="render-video"
          />
        ) : (
          <img
            src={url}
            loading="lazy"
            alt={`Render ${render.id}`}
            className="max-w-full max-h-[60vh] rounded border border-border bg-background"
            data-testid="render-image"
          />
        ))}
      {ready && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-text-secondary">
          <dt>Size</dt>
          <dd className="text-text-primary">
            {render.outputWidth || render.width}×{render.outputHeight || render.height} ·{' '}
            {formatBytes(render.size, RENDER_SIZE_FORMAT)}
          </dd>
          {render.duration != null && (
            <>
              <dt>Duration</dt>
              <dd className="text-text-primary">
                {render.duration.toFixed(2)} s · {render.frames} frames
              </dd>
            </>
          )}
          <dt>Seed</dt>
          <dd className="text-text-primary">{render.seed}</dd>
          <dt>Code</dt>
          <dd className="text-text-primary font-mono" title={render.codeSha256}>
            sha256 {String(render.codeSha256 || '').slice(0, 12)}
          </dd>
        </dl>
      )}
      {ready && <QualityPanel render={render} />}
    </section>
  );
};

export default RenderPreview;
