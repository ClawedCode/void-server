import React from 'react';
import { Trash2 } from 'lucide-react';
import { ACTIVE_STATUSES, RENDER_SIZE_FORMAT } from '../../lib/renders';
import { formatBytes } from '../../utils/format';

const STATUS_BADGE = {
  queued: 'badge-secondary',
  rendering: 'badge-info',
  encoding: 'badge-info',
  done: 'badge-success',
  failed: 'badge-danger',
};

const FlashBadge = ({ render }) => {
  if (render.flashSafe === true) return <span className="badge badge-success">Flash safe</span>;
  if (render.flashSafe === false) return <span className="badge badge-danger">Flashing</span>;
  return null;
};

// Renders, newest first: status, progress while active, the error when failed. Selecting a finished
// render shows it in the preview.
const RenderList = ({ renders, selectedId, onSelect, onDelete }) => (
  <ul className="space-y-2" data-testid="render-list">
    {renders.map(render => {
      const active = ACTIVE_STATUSES.includes(render.status);
      const percent = Math.round((render.progress || 0) * 100);
      const selected = render.id === selectedId;
      return (
        <li
          key={render.id}
          className={`rounded border p-3 ${selected ? 'border-primary bg-surface-raised' : 'border-border bg-surface'}`}
          data-testid={`render-item-${render.id}`}
        >
          <div className="flex items-start justify-between gap-2">
            <button
              type="button"
              className="text-left min-w-0 flex-1"
              onClick={() => onSelect(render.id)}
              aria-pressed={selected}
              data-testid={`render-select-${render.id}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`badge ${STATUS_BADGE[render.status] || 'badge-secondary'}`}
                  data-testid="render-status"
                >
                  {render.status}
                </span>
                <span className="text-sm text-text-primary">
                  {render.kind} → {render.format}
                </span>
                <FlashBadge render={render} />
              </div>
              <div className="text-xs text-text-tertiary mt-1">
                {render.width}×{render.height}
                {render.format !== 'png' && ` · ${render.durationSec}s @ ${render.fps} fps`}
                {render.size ? ` · ${formatBytes(render.size, RENDER_SIZE_FORMAT)}` : ''}
                {render.createdAt ? ` · ${new Date(render.createdAt).toLocaleString()}` : ''}
              </div>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onDelete(render)}
              aria-label={active ? `Cancel render ${render.id}` : `Delete render ${render.id}`}
              data-testid={`render-delete-${render.id}`}
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
          {active && (
            <div
              className="mt-2 h-1.5 rounded bg-surface-raised overflow-hidden"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label={`Render ${render.status}`}
            >
              <div className="h-full bg-primary transition-all" style={{ width: `${percent}%` }} />
            </div>
          )}
          {render.status === 'failed' && render.error && (
            <p className="mt-2 text-xs text-error font-mono whitespace-pre-wrap break-words">
              {render.error}
            </p>
          )}
        </li>
      );
    })}
  </ul>
);

export default RenderList;
