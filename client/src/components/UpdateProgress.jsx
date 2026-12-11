import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import {
  ArrowUpCircle,
  Check,
  Circle,
  Copy,
  Loader2,
  MinusCircle,
  RefreshCw,
  X,
} from 'lucide-react';
import { apiJson } from '../utils/api.js';
import { startInterval } from '../utils/interval.js';
import {
  describeVersion,
  headline,
  isFinal,
  isRun,
  markReloaded,
  reloadedRun,
  shouldReload,
} from '../utils/update-progress.js';

const POLL_MS = 2000;

const STEP_ICONS = {
  pending: { Icon: Circle, className: 'text-text-tertiary' },
  running: { Icon: Loader2, className: 'text-primary animate-spin' },
  done: { Icon: Check, className: 'text-success' },
  skipped: { Icon: MinusCircle, className: 'text-text-tertiary' },
  failed: { Icon: X, className: 'text-error' },
};

const StepRow = ({ step }) => {
  const { Icon, className } = STEP_ICONS[step.state] || STEP_ICONS.pending;
  return (
    <li data-testid={`update-step-${step.id}`} className="flex items-start gap-2 py-1">
      <Icon size={16} className={`mt-0.5 flex-shrink-0 ${className}`} />
      <div className="min-w-0">
        <div className={step.state === 'pending' ? 'text-text-tertiary' : 'text-text-primary'}>
          {step.label}
        </div>
        {step.detail && step.state !== 'failed' && (
          <div className="text-xs text-text-secondary break-words">{step.detail}</div>
        )}
      </div>
    </li>
  );
};

const copy = async text => {
  await navigator.clipboard.writeText(text);
  toast.success('Copied to clipboard');
};

// Fetches /health; null while the server is down.
const serverVersion = () =>
  fetch('/health', { cache: 'no-store' })
    .then(res => (res.ok ? res.json() : null))
    .then(body => body?.version ?? null)
    .catch(() => null);

// Step-by-step progress of a self-update, polled from GET /api/version/update/status. Reloads the page
// once when the update succeeded and the server reports a new version.
function UpdateProgress({ runId, onClose }) {
  const [status, setStatus] = useState(null);

  useEffect(() => {
    let finished = false;
    let stop = () => {};
    const poll = async () => {
      if (finished) return;
      // Errors are expected while the server restarts: keep polling.
      const data = await apiJson('/api/version/update/status').catch(() => null);
      if (finished || !isRun(data?.status, runId)) return;
      setStatus(data.status);
      if (!isFinal(data.status)) return;
      finished = true;
      stop();
      const { state, result } = data.status;
      if (state === 'succeeded') toast.success(result?.message || 'Update complete');
      else toast.error(result?.message?.split('\n')[0] || 'Update failed');
      const version = await serverVersion();
      const reload = shouldReload({
        status: data.status,
        serverVersion: version,
        reloadedId: reloadedRun(),
      });
      if (reload) {
        markReloaded(data.status.id);
        window.location.reload();
      }
    };
    stop = startInterval(poll, POLL_MS, { immediate: true });
    return () => {
      finished = true;
      stop();
    };
  }, [runId]);

  const final = isFinal(status);
  const result = status?.result;
  const failedStep = status?.steps?.find(step => step.state === 'failed');
  const from = describeVersion(status?.from);
  const to = describeVersion(status?.to);

  return (
    <div
      className="fixed inset-0 bg-background/80 z-[100] flex items-center justify-center p-4"
      data-testid="modal-update-progress"
    >
      <div className="bg-surface border border-border rounded-lg w-full max-w-lg shadow-2xl">
        <div className="flex items-center justify-between p-4 border-b border-border">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-primary/10 text-primary">
              {final ? (
                <ArrowUpCircle size={20} />
              ) : (
                <RefreshCw size={20} className="animate-spin" />
              )}
            </div>
            <div>
              <h2 className="text-lg font-bold text-text-primary" data-testid="update-headline">
                {headline(status)}
              </h2>
              {(from || to) && (
                <p className="text-xs text-text-secondary">
                  {from}
                  {to && to !== from ? ` → ${to}` : ''}
                </p>
              )}
            </div>
          </div>
          <button
            data-testid="update-progress-close-button"
            onClick={onClose}
            className="p-2 text-text-secondary hover:text-text-primary transition-colors"
            title={final ? 'Close' : 'Hide (the update keeps running)'}
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-4 space-y-4 max-h-[70vh] overflow-y-auto">
          <ul data-testid="update-step-list" className="text-sm">
            {(status?.steps || []).map(step => (
              <StepRow key={step.id} step={step} />
            ))}
          </ul>

          {final && result?.message && (
            <div
              data-testid="update-result"
              className={`p-3 rounded-lg border text-sm whitespace-pre-wrap break-words ${
                status.state === 'succeeded'
                  ? 'bg-success/10 border-success/30 text-success'
                  : status.state === 'refused'
                    ? 'bg-warning/10 border-warning/30 text-warning'
                    : 'bg-error/10 border-error/30 text-error'
              }`}
            >
              {failedStep && <strong>{failedStep.label}: </strong>}
              {result.message}
            </div>
          )}

          {status?.warnings?.length > 0 && (
            <ul className="text-xs text-warning space-y-1" data-testid="update-warnings">
              {status.warnings.map(warning => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}

          {result?.rollback && (
            <div className="space-y-2" data-testid="update-rollback">
              <p className="text-sm text-text-secondary">
                Previous commit <code>{result.rollback.commit.slice(0, 7)}</code>. To roll back, run
                in the void-server directory:
              </p>
              <div className="relative">
                <pre className="bg-background border border-border rounded-lg p-3 pr-12 font-mono text-xs text-text-primary whitespace-pre-wrap break-all">
                  {result.rollback.commands.join('\n')}
                </pre>
                <button
                  data-testid="update-rollback-copy-button"
                  onClick={() => copy(result.rollback.command)}
                  className="absolute top-2 right-2 p-2 rounded bg-surface hover:bg-border text-text-secondary"
                  title="Copy the rollback command"
                >
                  <Copy size={14} />
                </button>
              </div>
              <p className="text-xs text-text-tertiary">{result.rollback.note}</p>
            </div>
          )}
        </div>

        <div className="p-4 border-t border-border flex justify-end gap-3">
          {status?.state === 'succeeded' && result?.outcome === 'updated' && (
            <button
              data-testid="update-reload-button"
              onClick={() => window.location.reload()}
              className="btn btn-primary text-sm flex items-center gap-2"
            >
              <RefreshCw size={14} />
              Reload
            </button>
          )}
          <button
            data-testid="update-progress-dismiss-button"
            onClick={onClose}
            className="btn btn-secondary text-sm"
          >
            {final ? 'Close' : 'Hide'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default UpdateProgress;
