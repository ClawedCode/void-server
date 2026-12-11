import React, { useCallback, useEffect, useState } from 'react';
import { Globe, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../utils/api';
import { startInterval } from '../utils/interval';

const POLL_MS = 30_000;

const when = iso => (iso ? new Date(iso).toLocaleString() : '—');

const ErrorGroup = ({ group }) => {
  const { fingerprint, errorClass, message, count, firstSeen, lastSeen, sample, pages } = group;
  const location = sample?.source
    ? `${sample.source}${sample.line != null ? `:${sample.line}` : ''}${sample.col != null ? `:${sample.col}` : ''}`
    : null;
  return (
    <li className="p-3 hover:bg-surface-raised" data-testid={`client-error-group-${fingerprint}`}>
      <div className="flex flex-wrap items-start gap-2">
        <span className="badge badge-danger shrink-0" title="Occurrences">
          ×{count}
        </span>
        <p className="flex-1 min-w-0 text-sm text-text-primary font-mono break-words">
          <span className="text-error">{errorClass}</span> {message}
        </p>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-tertiary">
        <span>First {when(firstSeen)}</span>
        <span>Last {when(lastSeen)}</span>
        {pages?.length > 0 && <span className="font-mono">Pages: {pages.join(', ')}</span>}
        <span className="font-mono">{fingerprint}</span>
      </div>
      {(sample?.stack || location) && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-text-secondary hover:text-text-primary">
            Sample stack
          </summary>
          {location && <p className="mt-1 font-mono text-text-tertiary break-all">{location}</p>}
          {sample?.stack && (
            <pre className="mt-1 p-2 rounded bg-background border border-border text-text-secondary whitespace-pre-wrap break-words max-h-64 overflow-auto">
              {sample.stack}
            </pre>
          )}
          {sample?.userAgent && <p className="mt-1 text-text-tertiary">{sample.userAgent}</p>}
        </details>
      )}
    </li>
  );
};

// Logs → Browser: uncaught errors reported by browsers (core and plugin pages), grouped by fingerprint.
const ClientErrorsViewer = () => {
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async ({ quiet = false } = {}) => {
    setLoading(true);
    const result = await apiJson('/api/client-errors').then(
      data => ({ data }),
      error => ({ error })
    );
    setLoading(false);
    if (result.error) {
      if (!quiet) toast.error(`Browser errors: ${result.error.message}`);
      return;
    }
    setGroups(result.data.groups);
  }, []);

  useEffect(() => {
    load();
    return startInterval(() => load({ quiet: true }), POLL_MS);
  }, [load]);

  return (
    <div className="flex-1 flex flex-col min-h-0" data-testid="client-errors">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button
          data-testid="client-errors-refresh-button"
          onClick={() => load()}
          disabled={loading}
          className="btn btn-secondary flex items-center gap-2"
        >
          <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
          Refresh
        </button>
        <span className="text-sm text-text-tertiary">
          Uncaught errors and unhandled rejections from this browser and others signed in as the
          owner. Query strings and secrets are removed before anything is stored.
        </span>
      </div>

      <div className="flex-1 overflow-auto rounded-lg border border-border bg-surface">
        {groups.length === 0 ? (
          <div className="text-center py-8 text-text-tertiary flex flex-col items-center gap-2">
            <Globe className="w-6 h-6" />
            {loading ? 'Loading…' : 'No browser errors reported.'}
          </div>
        ) : (
          <ul className="divide-y divide-border" data-testid="client-error-list">
            {groups.map(group => (
              <ErrorGroup key={group.fingerprint} group={group} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};

export default ClientErrorsViewer;
