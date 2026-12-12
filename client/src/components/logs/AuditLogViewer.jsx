import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';

const PAGE_SIZE = 100;

const ACTION_FILTERS = [
  { value: '', label: 'All actions' },
  { value: 'config.', label: 'Config changes' },
  { value: 'backup.', label: 'Backups' },
  { value: 'plugin.', label: 'Plugins' },
  { value: 'federation.', label: 'Federation' },
  { value: 'owner.', label: 'Owner access' },
  { value: 'wallet.', label: 'Wallets' },
  { value: 'secret.', label: 'Secrets' },
];

const currentMonth = () => new Date().toISOString().slice(0, 7);

const actorText = actor => {
  if (!actor) return 'Unknown';
  return actor.type === 'session' ? `${actor.label} (password session)` : actor.label;
};

const detailText = detail =>
  detail && Object.keys(detail).length
    ? Object.entries(detail)
        .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
        .join(' · ')
    : '';

// Logs → Audit: the append-only operator audit log, newest first.
const AuditLogViewer = () => {
  const [month, setMonth] = useState(currentMonth());
  const [months, setMonths] = useState([]);
  const [action, setAction] = useState('');
  const [events, setEvents] = useState([]);
  const [nextBefore, setNextBefore] = useState(null);
  const [loading, setLoading] = useState(false);

  const fetchPage = useCallback(
    before => {
      const params = new URLSearchParams({ month, limit: String(PAGE_SIZE) });
      if (action) params.set('action', action);
      if (before !== undefined) params.set('before', String(before));
      return apiJson(`/api/audit?${params}`);
    },
    [month, action]
  );

  const load = useCallback(async () => {
    setLoading(true);
    const result = await fetchPage().then(
      data => ({ data }),
      error => ({ error })
    );
    setLoading(false);
    if (result.error) return toast.error(`Audit log: ${result.error.message}`);
    setEvents(result.data.events);
    setNextBefore(result.data.nextBefore);
    setMonths(result.data.months);
  }, [fetchPage]);

  useEffect(() => {
    load();
  }, [load]);

  const loadMore = async () => {
    setLoading(true);
    const result = await fetchPage(nextBefore).then(
      data => ({ data }),
      error => ({ error })
    );
    setLoading(false);
    if (result.error) return toast.error(`Audit log: ${result.error.message}`);
    setEvents(prev => [...prev, ...result.data.events]);
    setNextBefore(result.data.nextBefore);
  };

  const monthOptions = months.includes(month) ? months : [month, ...months];

  return (
    <div className="flex-1 flex flex-col min-h-0" data-testid="audit-log">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <select
          data-testid="audit-month-select"
          value={month}
          onChange={e => setMonth(e.target.value)}
          className="px-3 py-2 rounded-lg border bg-surface border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-primary"
        >
          {monthOptions.map(m => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <select
          data-testid="audit-action-select"
          value={action}
          onChange={e => setAction(e.target.value)}
          className="px-3 py-2 rounded-lg border bg-surface border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-primary"
        >
          {ACTION_FILTERS.map(f => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
        <button
          data-testid="audit-refresh-button"
          onClick={load}
          disabled={loading}
          className="btn btn-secondary flex items-center gap-2"
        >
          <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
          Refresh
        </button>
        <span className="text-sm text-text-tertiary">
          Append-only record of owner actions. Secret values are never recorded.
        </span>
      </div>

      <div className="flex-1 overflow-auto rounded-lg border border-border bg-surface">
        {events.length === 0 ? (
          <div className="text-center py-8 text-text-tertiary flex flex-col items-center gap-2">
            <ShieldCheck className="w-6 h-6" />
            {loading ? 'Loading…' : 'No audit events for this month.'}
          </div>
        ) : (
          <table className="w-full text-sm" data-testid="audit-event-list">
            <thead className="text-left text-text-secondary border-b border-border">
              <tr>
                <th className="px-3 py-2 font-medium">Time</th>
                <th className="px-3 py-2 font-medium">Actor</th>
                <th className="px-3 py-2 font-medium">Action</th>
                <th className="px-3 py-2 font-medium">Target</th>
                <th className="px-3 py-2 font-medium">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {events.map(event => (
                <tr
                  key={`${month}-${event.seq}`}
                  data-testid={`audit-event-${event.seq}`}
                  className="align-top hover:bg-surface-raised"
                >
                  <td className="px-3 py-2 whitespace-nowrap text-text-tertiary font-mono">
                    {new Date(event.ts).toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-text-primary">{actorText(event.actor)}</td>
                  <td className="px-3 py-2 font-mono text-primary">{event.action}</td>
                  <td className="px-3 py-2 font-mono text-text-primary break-all">
                    {event.target ?? ''}
                  </td>
                  <td className="px-3 py-2 text-text-secondary break-all">
                    {detailText(event.detail)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {nextBefore !== null && (
        <div className="mt-3 flex justify-center">
          <button
            data-testid="audit-load-more-button"
            onClick={loadMore}
            disabled={loading}
            className="btn btn-secondary"
          >
            Load older events
          </button>
        </div>
      )}
    </div>
  );
};

export default AuditLogViewer;
