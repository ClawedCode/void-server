import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle, EyeOff, RefreshCw, Siren } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../utils/api';
import { startInterval } from '../utils/interval';
import { useWebSocket } from '../contexts/WebSocketContext';

const POLL_MS = 60_000;

const when = iso => (iso ? new Date(iso).toLocaleString() : '—');

const STATUS_BADGE = {
  open: 'badge badge-danger',
  dismissed: 'badge badge-warning',
  resolved: 'badge badge-success',
};

const IncidentRow = ({ incident, busy, onDismiss }) => {
  const { id, source, errorClass, message, count, firstSeen, lastSeen, status, resolvedAt, stack } =
    incident;
  return (
    <li className="p-3 hover:bg-surface-raised" data-testid={`incident-${id}`}>
      <div className="flex flex-wrap items-start gap-2">
        <span className={`${STATUS_BADGE[status] || STATUS_BADGE.open} shrink-0`}>{status}</span>
        <span className="text-xs font-mono text-accent shrink-0 pt-0.5">{source}</span>
        <p className="flex-1 min-w-0 text-sm text-text-primary font-mono break-words">
          <span className="text-error">{errorClass}</span> {message}
        </p>
        {status === 'open' && (
          <button
            type="button"
            className="btn btn-secondary text-xs inline-flex items-center gap-1.5 shrink-0"
            onClick={() => onDismiss(incident)}
            disabled={busy}
            data-testid={`incident-dismiss-${id}`}
            title="Hide this incident; repeats stay quiet until its source succeeds again"
          >
            <EyeOff className="w-3.5 h-3.5" />
            Dismiss
          </button>
        )}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-tertiary">
        <span>
          {count} occurrence{count === 1 ? '' : 's'}
        </span>
        <span>First {when(firstSeen)}</span>
        <span>Last {when(lastSeen)}</span>
        {resolvedAt && <span className="text-success">Resolved {when(resolvedAt)}</span>}
      </div>
      {stack && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-text-secondary hover:text-text-primary">
            Sample stack
          </summary>
          <pre className="mt-1 p-2 rounded bg-background border border-border text-text-secondary whitespace-pre-wrap break-words max-h-64 overflow-auto">
            {stack}
          </pre>
        </details>
      )}
    </li>
  );
};

// Logs → Incidents: recurring failures grouped by fingerprint. A later success of the same source
// (scheduler job, plugin) resolves them; the owner can dismiss one meanwhile.
const IncidentsViewer = () => {
  const { on, off } = useWebSocket();
  const [data, setData] = useState({ open: [], recent: [] });
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async ({ quiet = false } = {}) => {
    setLoading(true);
    const result = await apiJson('/api/incidents').then(
      body => ({ body }),
      error => ({ error })
    );
    setLoading(false);
    if (result.error) {
      if (!quiet) toast.error(`Incidents: ${result.error.message}`);
      return;
    }
    setData({ open: result.body.open, recent: result.body.recent });
  }, []);

  useEffect(() => {
    load();
    return startInterval(() => load({ quiet: true }), POLL_MS);
  }, [load]);

  // The server announces openings and resolutions to the owner room.
  useEffect(() => {
    const refresh = () => load({ quiet: true });
    on('incident:opened', refresh);
    on('incident:resolved', refresh);
    return () => {
      off('incident:opened', refresh);
      off('incident:resolved', refresh);
    };
  }, [on, off, load]);

  const dismiss = async incident => {
    setBusyId(incident.id);
    const ok = await apiJson(`/api/incidents/${incident.id}/dismiss`, { method: 'POST' }).then(
      () => true,
      err => {
        toast.error(`Could not dismiss the incident: ${err.message}`);
        return false;
      }
    );
    setBusyId(null);
    if (ok) load({ quiet: true });
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 gap-4" data-testid="incidents">
      <div className="flex flex-wrap items-center gap-3">
        <button
          data-testid="incidents-refresh-button"
          onClick={() => load()}
          disabled={loading}
          className="btn btn-secondary flex items-center gap-2"
        >
          <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
          Refresh
        </button>
        <span className="text-sm text-text-tertiary">
          Repeated failures from jobs, plugins and browsers, one entry per distinct error.
        </span>
      </div>

      <div className="flex-1 overflow-auto rounded-lg border border-border bg-surface">
        {data.open.length === 0 ? (
          <div className="text-center py-8 text-text-tertiary flex flex-col items-center gap-2">
            {loading ? (
              <Siren className="w-6 h-6" />
            ) : (
              <CheckCircle className="w-6 h-6 text-success" />
            )}
            {loading ? 'Loading…' : 'No open incidents.'}
          </div>
        ) : (
          <ul className="divide-y divide-border" data-testid="incident-list">
            {data.open.map(incident => (
              <IncidentRow
                key={incident.id}
                incident={incident}
                busy={busyId === incident.id}
                onDismiss={dismiss}
              />
            ))}
          </ul>
        )}
      </div>

      {data.recent.length > 0 && (
        <details
          className="rounded-lg border border-border bg-surface"
          data-testid="incidents-recent"
        >
          <summary className="px-3 py-2 cursor-pointer text-sm text-text-secondary hover:text-text-primary">
            Resolved and dismissed ({data.recent.length})
          </summary>
          <ul className="divide-y divide-border border-t border-border">
            {data.recent.map(incident => (
              <IncidentRow key={incident.id} incident={incident} busy={false} onDismiss={dismiss} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
};

export default IncidentsViewer;
