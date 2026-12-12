import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Timer, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { inputClass, Pill } from './ui';
import { Spinner } from '../ui';
import {
  DAY_MS,
  utcDay,
  formatCount,
  formatCost,
  formatMs,
  formatUntil,
  formatKinds,
} from './usageFormat';

const GROUPS = [
  { id: 'preset', label: 'Preset' },
  { id: 'backend', label: 'Backend' },
  { id: 'feature', label: 'Feature' },
  { id: 'plugin', label: 'Plugin' },
  { id: 'day', label: 'Day' },
];

const COOLDOWN_POLL_MS = 15000;

const Cooldowns = ({ cooldowns, onClear }) => (
  <div className="card space-y-2" data-testid="ai-cooldowns">
    <h3 className="text-sm font-medium text-[var(--color-text-primary)] flex items-center gap-2">
      <Timer className="w-4 h-4 text-[var(--color-warning)]" />
      Cooldowns
    </h3>
    {cooldowns.length === 0 ? (
      <p className="text-sm text-[var(--color-text-secondary)]">
        No preset is cooling down. After a rate or usage limit a preset is skipped until its wait
        passes.
      </p>
    ) : (
      <ul className="space-y-2">
        {cooldowns.map(c => (
          <li
            key={c.presetId}
            data-testid={`ai-cooldown-${c.presetId}`}
            className="flex flex-wrap items-center gap-2 text-sm"
          >
            <span className="font-medium text-[var(--color-text-primary)]">{c.presetId}</span>
            <Pill tone="warning">{c.kind}</Pill>
            <span className="text-[var(--color-text-secondary)]">
              cooling down until {formatUntil(c.until)}
            </span>
            {c.message && (
              <span className="text-xs text-[var(--color-text-tertiary)] truncate max-w-md">
                {c.message}
              </span>
            )}
            <button
              onClick={() => onClear(c.presetId)}
              data-testid={`ai-cooldown-clear-${c.presetId}`}
              className="btn btn-secondary text-xs py-1 px-2 flex items-center gap-1 ml-auto"
            >
              <X className="w-3 h-3" />
              Clear
            </button>
          </li>
        ))}
      </ul>
    )}
  </div>
);

const UsageTable = ({ rows, totals, groupLabel }) => {
  const maxCalls = Math.max(1, ...rows.map(r => r.calls));
  const cell = 'px-3 py-2 text-right tabular-nums';
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" data-testid="ai-usage-table">
        <thead>
          <tr className="text-xs uppercase tracking-wide text-[var(--color-text-secondary)] border-b border-[var(--color-border)]">
            <th className="px-3 py-2 text-left">{groupLabel}</th>
            <th className="px-3 py-2 text-right">Calls</th>
            <th className="px-3 py-2 text-right">Errors</th>
            <th className="px-3 py-2 text-right">Input tokens</th>
            <th className="px-3 py-2 text-right">Output tokens</th>
            <th className="px-3 py-2 text-right">Cost</th>
            <th className="px-3 py-2 text-right">Avg time</th>
            <th className="px-3 py-2 text-right">Fallbacks</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr
              key={r.key}
              data-testid={`ai-usage-row-${r.key}`}
              className="border-b border-[var(--color-border)] text-[var(--color-text-primary)]"
            >
              <td className="px-3 py-2">
                <div className="truncate max-w-xs">{r.key}</div>
                <div className="h-1 mt-1 rounded bg-[var(--color-surface-raised)]">
                  <div
                    className="h-1 rounded bg-[var(--color-primary)]"
                    style={{ width: `${(r.calls / maxCalls) * 100}%` }}
                  />
                </div>
              </td>
              <td className={cell}>{formatCount(r.calls)}</td>
              <td className={cell} title={formatKinds(r.errorKinds)}>
                {r.errors ? (
                  <span className="text-[var(--color-error)]">{formatCount(r.errors)}</span>
                ) : (
                  '0'
                )}
              </td>
              <td className={cell}>{formatCount(r.inputTokens)}</td>
              <td className={cell}>{formatCount(r.outputTokens)}</td>
              <td className={cell}>{formatCost(r.costUsd)}</td>
              <td className={cell}>{formatMs(r.durationMs / r.calls)}</td>
              <td className={cell}>{formatCount(r.fallbacks)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-medium text-[var(--color-text-primary)]">
            <td className="px-3 py-2">Total</td>
            <td className={cell}>{formatCount(totals.calls)}</td>
            <td className={cell} title={formatKinds(totals.errorKinds)}>
              {formatCount(totals.errors)}
            </td>
            <td className={cell}>{formatCount(totals.inputTokens)}</td>
            <td className={cell}>{formatCount(totals.outputTokens)}</td>
            <td className={cell}>{formatCost(totals.costUsd)}</td>
            <td className={cell}>
              {totals.calls ? formatMs(totals.durationMs / totals.calls) : '—'}
            </td>
            <td className={cell}>{formatCount(totals.fallbacks)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
};

const UsageTab = () => {
  const [from, setFrom] = useState(() => utcDay(new Date(Date.now() - 6 * DAY_MS)));
  const [to, setTo] = useState(() => utcDay(new Date()));
  const [groupBy, setGroupBy] = useState('preset');
  const [usage, setUsage] = useState(null);
  const [cooldowns, setCooldowns] = useState([]);
  const [loading, setLoading] = useState(false);

  const loadUsage = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ from, to, groupBy });
    const data = await apiJson(`/api/ai/usage?${params}`).catch(err => {
      toast.error(err.message || 'Could not load usage');
      return null;
    });
    setLoading(false);
    if (!data) return;
    setUsage(data);
    setCooldowns(data.cooldowns || []);
  }, [from, to, groupBy]);

  // Cooldowns expire on their own, so they are polled (only while the tab is visible)
  const { refetch: loadCooldowns } = useVisibleRefetch(
    signal =>
      apiJson('/api/ai/cooldowns', { signal }).then(data => setCooldowns(data.cooldowns || [])),
    { intervalMs: COOLDOWN_POLL_MS }
  );

  useEffect(() => {
    loadUsage();
  }, [loadUsage]);

  const clearCooldown = async presetId => {
    const ok = await apiJson(`/api/ai/cooldowns/${encodeURIComponent(presetId)}`, {
      method: 'DELETE',
    }).catch(err => {
      toast.error(err.message || 'Could not clear the cooldown');
      return null;
    });
    if (!ok) return;
    toast.success(`${presetId} is available again`);
    loadCooldowns();
  };

  const groupLabel = GROUPS.find(g => g.id === groupBy)?.label || groupBy;

  return (
    <div className="space-y-4" data-testid="ai-usage">
      <Cooldowns cooldowns={cooldowns} onClear={clearCooldown} />

      <div className="card space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1">
            <span className="block text-xs text-[var(--color-text-secondary)]">From (UTC)</span>
            <input
              type="date"
              className={inputClass}
              value={from}
              max={to}
              onChange={e => setFrom(e.target.value)}
              data-testid="ai-usage-from"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-xs text-[var(--color-text-secondary)]">To (UTC)</span>
            <input
              type="date"
              className={inputClass}
              value={to}
              min={from}
              onChange={e => setTo(e.target.value)}
              data-testid="ai-usage-to"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-xs text-[var(--color-text-secondary)]">Group by</span>
            <select
              className={inputClass}
              value={groupBy}
              onChange={e => setGroupBy(e.target.value)}
              data-testid="ai-usage-group"
            >
              {GROUPS.map(g => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
          <button
            onClick={loadUsage}
            disabled={loading}
            className="btn btn-secondary flex items-center gap-2"
            data-testid="ai-usage-refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {!usage && (
          <div className="flex items-center gap-2 text-[var(--color-text-secondary)]">
            <Spinner size={16} inline />
            Loading usage...
          </div>
        )}
        {usage && usage.rows.length === 0 && (
          <p className="text-sm text-[var(--color-text-secondary)]">
            No AI calls in this range. Every chat, prompt, plugin and test call is counted here.
          </p>
        )}
        {usage && usage.rows.length > 0 && (
          <UsageTable rows={usage.rows} totals={usage.totals} groupLabel={groupLabel} />
        )}
        <p className="text-xs text-[var(--color-text-tertiary)]">
          Tokens and cost are what the backend reported; CLI harnesses report none. Prompts and
          replies are never recorded.
        </p>
      </div>
    </div>
  );
};

export default UsageTab;
