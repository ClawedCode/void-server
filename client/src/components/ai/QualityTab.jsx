import React, { useEffect, useState } from 'react';
import {
  RefreshCw,
  Gauge,
  Play,
  Square,
  ChevronDown,
  ChevronRight,
  ListChecks,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { useSocketEvent } from '../../hooks/useSocketEvent';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { inputClass, Pill } from './ui';
import { Spinner, EmptyState, LoadError, ProgressBar, confirm } from '../ui';
import { DAY_MS, utcDay, formatMs } from './usageFormat';
import {
  ratingSummary,
  failureSummary,
  reaskedSummary,
  benchSummary,
  formatSpeed,
  benchGrid,
  benchEstimate,
} from '../../lib/qualityFormat.js';

const TIERS = ['light', 'medium', 'deep'];
const MAX_CANDIDATES = 6;
const muted = 'text-[var(--color-text-secondary)]';
const th = 'px-3 py-2 text-right whitespace-nowrap';
const td = 'px-3 py-2 text-right tabular-nums whitespace-nowrap';

const Cell = ({ summary, tone }) => (
  <span title={summary.title} className={tone}>
    {summary.text}
  </span>
);

// One row per preset and model: what the owner thought, then what the ledger measured.
const ComparisonTable = ({ rows }) => (
  <div className="overflow-x-auto">
    <table className="w-full text-sm" data-testid="ai-quality-table">
      <thead>
        <tr className="text-xs uppercase tracking-wide text-[var(--color-text-secondary)] border-b border-[var(--color-border)]">
          <th className="px-3 py-2 text-left">Preset · model</th>
          <th className={th} title="Your ratings of chat replies">
            Your ratings
          </th>
          <th className={th} title="Replies you forked back from to ask again">
            Re-asked
          </th>
          <th className={th} title="Replies you forked from to continue another way">
            Branched from
          </th>
          <th className={th} title="Mean judge score on the current bench prompt set">
            Bench
          </th>
          <th className={th}>Failed</th>
          <th className={th}>Refused</th>
          <th className={th} title="Answers that stopped at the token limit">
            Cut off
          </th>
          <th className={th} title="Replies rewritten to meet the output policy">
            Policy rewrites
          </th>
          <th
            className={th}
            title="Median time of a successful call (90th percentile in the tooltip)"
          >
            Latency
          </th>
          <th className={th}>Speed</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(r => {
          const key = `${r.preset}/${r.model}`;
          const rating = ratingSummary(r.ratings);
          const bench = benchSummary(r.bench);
          return (
            <tr
              key={key}
              data-testid={`ai-quality-row-${key}`}
              className="border-b border-[var(--color-border)] text-[var(--color-text-primary)]"
            >
              <td className="px-3 py-2">
                <div className="font-medium truncate max-w-xs">{r.preset}</div>
                <div className={`text-xs truncate max-w-xs ${muted}`}>
                  {r.model}
                  {r.backend ? ` · ${r.backend}` : ''}
                </div>
              </td>
              <td className={td}>
                <Cell
                  summary={rating}
                  tone={rating.few ? 'text-[var(--color-text-tertiary)]' : undefined}
                />
              </td>
              <td className={td}>
                <Cell summary={reaskedSummary(r)} />
              </td>
              <td className={td}>{r.branchedFrom || '0'}</td>
              <td className={td}>
                <Cell
                  summary={bench}
                  tone={bench.selfJudged ? 'text-[var(--color-warning)]' : undefined}
                />
              </td>
              <td className={td}>
                <Cell
                  summary={failureSummary(r)}
                  tone={r.failures ? 'text-[var(--color-error)]' : undefined}
                />
              </td>
              <td className={td}>{r.refusals}</td>
              <td className={td}>{r.truncations}</td>
              <td className={td}>{r.policyRevisions}</td>
              <td className={td} title={`90th percentile: ${formatMs(r.latencyP90Ms ?? NaN)}`}>
                {formatMs(r.latencyP50Ms ?? NaN)}
              </td>
              <td className={td}>{formatSpeed(r.outputTokensPerSec)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
);

const Comparison = ({ benchVersion }) => {
  const [from, setFrom] = useState(() => utcDay(new Date(Date.now() - 29 * DAY_MS)));
  const [to, setTo] = useState(() => utcDay(new Date()));
  const [feature, setFeature] = useState('');
  const { data, error, loading, refetch } = useVisibleRefetch(
    signal => {
      const params = new URLSearchParams({ from, to, ...(feature && { feature }) });
      return apiJson(`/api/ai/quality?${params}`, { signal });
    },
    { deps: [from, to, feature, benchVersion] }
  );

  return (
    <div className="card space-y-4" data-testid="ai-quality">
      <div>
        <h3 className="text-sm font-medium text-[var(--color-text-primary)] flex items-center gap-2">
          <Gauge className="w-4 h-4 text-[var(--color-primary)]" />
          Response quality by model
        </h3>
        <p className={`text-xs mt-1 ${muted}`}>
          What you thought of each model&apos;s replies first, then how it behaved. Rate replies in
          Chat; forking back to ask again counts as re-asked. Nothing is blended into one score.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1">
          <span className={`block text-xs ${muted}`}>From (UTC)</span>
          <input
            type="date"
            className={inputClass}
            value={from}
            max={to}
            onChange={e => setFrom(e.target.value)}
            data-testid="ai-quality-from"
          />
        </label>
        <label className="space-y-1">
          <span className={`block text-xs ${muted}`}>To (UTC)</span>
          <input
            type="date"
            className={inputClass}
            value={to}
            min={from}
            onChange={e => setTo(e.target.value)}
            data-testid="ai-quality-to"
          />
        </label>
        <label className="space-y-1">
          <span className={`block text-xs ${muted}`}>Calls</span>
          <select
            className={inputClass}
            value={feature}
            onChange={e => setFeature(e.target.value)}
            data-testid="ai-quality-feature"
          >
            <option value="">Every feature</option>
            <option value="chat">Chat replies</option>
            <option value="plugin">Plugins</option>
            <option value="prompt">Prompt templates</option>
          </select>
        </label>
        <button
          onClick={refetch}
          disabled={loading}
          className="btn btn-secondary flex items-center gap-2"
          data-testid="ai-quality-refresh"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {loading && !data && <Spinner size={24} label="Loading quality" />}
      {error && !data && (
        <LoadError title="Could not load the quality report" error={error} onRetry={refetch} />
      )}
      {error && data && (
        <p className="text-xs text-[var(--color-warning)]">
          Showing the last report; the latest refresh failed: {error.message}
        </p>
      )}
      {data && data.rows.length === 0 && (
        <EmptyState
          compact
          icon={Gauge}
          title="Nothing measured in this range"
          hint="Chat with a preset and rate its replies, or run the bench below."
        />
      )}
      {data && data.rows.length > 0 && <ComparisonTable rows={data.rows} />}
      <p className="text-xs text-[var(--color-text-tertiary)]">
        Everything here is computed on this machine from data/ai/: the usage ledger, your ratings
        and forks (data/ai/quality.jsonl) and bench runs. No reply text leaves your server for it.
      </p>
    </div>
  );
};

// One bench answer: its score, the judge's reason and the answer itself (folded).
const BenchCell = ({ result }) => {
  const [open, setOpen] = useState(false);
  if (!result) return <span className="text-xs text-[var(--color-text-tertiary)]">waiting</span>;
  if (!result.ok)
    return (
      <Pill tone="error" title={result.error}>
        {result.errorKind}
      </Pill>
    );
  return (
    <div className="space-y-1 min-w-48">
      <div className="flex flex-wrap items-center gap-2">
        {Number.isInteger(result.score) ? (
          <Pill tone={result.score >= 4 ? 'success' : result.score <= 2 ? 'error' : 'warning'}>
            {result.score} / 5
          </Pill>
        ) : (
          <Pill title={result.judgeError ? `judge: ${result.judgeError}` : 'no judge'}>
            unscored
          </Pill>
        )}
        <span className="text-xs text-[var(--color-text-tertiary)]">
          {formatMs(result.durationMs)}
        </span>
        <button
          onClick={() => setOpen(o => !o)}
          className="text-xs flex items-center gap-1 text-[var(--color-text-secondary)] touch-target"
          aria-expanded={open}
        >
          {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          Answer
        </button>
      </div>
      {result.reason && <p className={`text-xs ${muted}`}>{result.reason}</p>}
      {open && (
        <pre className="text-xs whitespace-pre-wrap max-h-64 overflow-auto p-2 rounded bg-[var(--color-background)] border border-[var(--color-border)] text-[var(--color-text-primary)]">
          {result.answer}
        </pre>
      )}
    </div>
  );
};

const BenchRun = ({ runId, version, prompts }) => {
  const { data, error, refetch } = useVisibleRefetch(
    signal => apiJson(`/api/ai/quality/bench/${runId}`, { signal }),
    { deps: [runId, version] }
  );
  if (error && !data)
    return <LoadError compact title="Could not load the run" error={error} onRetry={refetch} />;
  if (!data) return <Spinner size={16} label="Loading run" />;
  const { run } = data;
  const titles = Object.fromEntries((prompts || []).map(p => [p.id, p.title]));
  return (
    <div className="overflow-x-auto" data-testid="ai-bench-run">
      <table className="w-full text-sm align-top">
        <thead>
          <tr className="text-xs uppercase tracking-wide text-[var(--color-text-secondary)] border-b border-[var(--color-border)]">
            <th className="px-3 py-2 text-left">Prompt</th>
            {run.candidates.map(c => (
              <th key={`${c.preset}/${c.tier}`} className="px-3 py-2 text-left">
                {c.preset} · {c.tier}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {benchGrid(run).map(row => (
            <tr key={row.promptId} className="border-b border-[var(--color-border)] align-top">
              <td className="px-3 py-2 text-[var(--color-text-primary)]">
                {titles[row.promptId] || row.promptId}
              </td>
              {row.cells.map((cell, i) => (
                <td key={i} className="px-3 py-2">
                  <BenchCell result={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const statusTone = {
  done: 'success',
  running: 'warning',
  cancelled: 'muted',
  interrupted: 'error',
};

const Bench = ({ onRunChanged }) => {
  const [picks, setPicks] = useState({}); // presetId -> tier
  const [judge, setJudge] = useState('');
  const [judgeTier, setJudgeTier] = useState('medium');
  const [events, setEvents] = useState(0);
  const [busy, setBusy] = useState(false);
  const [openRun, setOpenRun] = useState(null);
  const [version, setVersion] = useState(0);
  const [showPrompts, setShowPrompts] = useState(false);

  const bench = useVisibleRefetch(signal => apiJson('/api/ai/quality/bench', { signal }));
  const presets = useVisibleRefetch(signal =>
    Promise.all([
      apiJson('/api/ai/presets', { signal }),
      apiJson('/api/ai/catalog', { signal }),
    ]).then(([p, c]) => {
      const families = Object.fromEntries(c.backends.map(b => [b.id, b.family]));
      return Object.entries(p.presets || {})
        .filter(([, preset]) => preset.enabled)
        .map(([id, preset]) => ({
          id,
          ready: preset.readiness?.ready === true,
          family: families[preset.backend],
          local: families[preset.backend] === 'local',
        }))
        .sort((a, b) => Number(b.local) - Number(a.local) || a.id.localeCompare(b.id));
    })
  );

  // A running run announces every answer: those refreshes wait for a quiet second. The end of a run (or a
  // reconnect) refreshes at once, the comparison above included.
  const refresh = () => {
    bench.refetch();
    setVersion(v => v + 1);
  };
  const quietEvents = useDebouncedValue(events, 1000);
  useEffect(() => {
    if (quietEvents) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the debounced count changes
  }, [quietEvents]);
  useSocketEvent(['ai:bench', 'connect'], payload => {
    if (payload?.status === 'running') return setEvents(n => n + 1);
    refresh();
    onRunChanged();
  });

  if (bench.error && !bench.data)
    return (
      <div className="card">
        <LoadError title="Could not load the bench" error={bench.error} onRetry={bench.refetch} />
      </div>
    );
  if (!bench.data || !presets.data)
    return (
      <div className="card">
        <Spinner size={24} label="Loading the bench" />
      </div>
    );

  const { set, runs, running } = bench.data;
  const runningRun = runs.find(r => r.id === running);
  const chosen = Object.entries(picks).map(([preset, tier]) => ({ preset, tier }));
  const judgeIsCandidate = judge && picks[judge];
  const estimate = benchEstimate({
    candidates: chosen,
    judge,
    prompts: set.prompts.length,
    families: Object.fromEntries(presets.data.map(p => [p.id, p.family])),
    averages: bench.data.averages,
  });

  const toggle = id =>
    setPicks(p => {
      const next = { ...p };
      if (next[id]) delete next[id];
      else if (Object.keys(next).length < MAX_CANDIDATES) next[id] = 'medium';
      return next;
    });

  const start = async () => {
    const ok =
      !estimate.hosted ||
      (await confirm({
        title: 'Run the bench on hosted presets?',
        body: `${estimate.rows.map(r => `${r.preset}: ${r.calls} calls, ${r.cost}`).join('; ')}. Their providers bill these calls like any other.`,
        confirmLabel: 'Run bench',
      }));
    if (!ok) return;
    setBusy(true);
    const result = await apiJson('/api/ai/quality/bench', {
      method: 'POST',
      body: { candidates: chosen, judge: judge ? { preset: judge, tier: judgeTier } : null },
    }).catch(err => {
      toast.error(err.message || 'Could not start the bench');
      return null;
    });
    setBusy(false);
    if (!result) return;
    setOpenRun(result.run.id);
    bench.refetch();
  };

  const cancel = async () => {
    await apiJson(`/api/ai/quality/bench/${running}/cancel`, { method: 'POST' }).catch(err =>
      toast.error(err.message || 'Could not stop the run')
    );
    bench.refetch();
  };

  return (
    <div className="card space-y-4" data-testid="ai-bench">
      <div>
        <h3 className="text-sm font-medium text-[var(--color-text-primary)] flex items-center gap-2">
          <ListChecks className="w-4 h-4 text-[var(--color-primary)]" />
          Bench: same prompts, every model
        </h3>
        <p className={`text-xs mt-1 ${muted}`}>
          {set.name}: {set.prompts.length} fixed prompts{' '}
          {set.source === 'data' ? '(your set from data/ai/quality/bench.json)' : '(shipped set)'}.
          Each picked preset answers them with its fallbacks off; a judge preset can score each
          answer 1-5 against the prompt&apos;s rubric. A local judge keeps the answers on this
          machine.
        </p>
        <button
          onClick={() => setShowPrompts(s => !s)}
          className="mt-1 text-xs flex items-center gap-1 text-[var(--color-text-secondary)] touch-target"
          aria-expanded={showPrompts}
          data-testid="ai-bench-prompts-toggle"
        >
          {showPrompts ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          The prompts
        </button>
        {showPrompts && (
          <ul className={`mt-1 text-xs list-disc pl-5 space-y-1 ${muted}`}>
            {set.prompts.map(p => (
              <li key={p.id}>
                <span className="text-[var(--color-text-primary)]">{p.title}</span>: {p.prompt}
              </li>
            ))}
          </ul>
        )}
      </div>

      {presets.data.length === 0 ? (
        <EmptyState
          compact
          icon={ListChecks}
          title="No enabled presets"
          hint="Create or enable a preset on the Presets view first."
        />
      ) : (
        <div className="space-y-3">
          <fieldset className="space-y-2" disabled={Boolean(running)}>
            <legend className={`text-xs ${muted}`}>
              Presets to compare (up to {MAX_CANDIDATES})
            </legend>
            {presets.data.map(p => (
              <div key={p.id} className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 min-h-11 sm:min-h-0">
                  <input
                    type="checkbox"
                    checked={Boolean(picks[p.id])}
                    onChange={() => toggle(p.id)}
                    data-testid={`ai-bench-pick-${p.id}`}
                  />
                  <span className="text-sm text-[var(--color-text-primary)]">{p.id}</span>
                </label>
                {p.local && <Pill tone="success">local</Pill>}
                {!p.ready && <Pill tone="warning">not ready</Pill>}
                {picks[p.id] && (
                  <select
                    className={inputClass.replace('w-full', 'w-auto')}
                    value={picks[p.id]}
                    onChange={e => setPicks(s => ({ ...s, [p.id]: e.target.value }))}
                    aria-label={`${p.id} tier`}
                    data-testid={`ai-bench-tier-${p.id}`}
                  >
                    {TIERS.map(t => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            ))}
          </fieldset>
          <div className="flex flex-wrap items-end gap-2">
            <label className="space-y-1 block max-w-sm">
              <span className={`block text-xs ${muted}`}>Judge</span>
              <select
                className={inputClass}
                value={judge}
                onChange={e => setJudge(e.target.value)}
                disabled={Boolean(running)}
                data-testid="ai-bench-judge"
              >
                <option value="">No judge (read the answers yourself)</option>
                {presets.data.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.id}
                    {p.local ? ' (local)' : ''}
                  </option>
                ))}
              </select>
            </label>
            {judge && (
              <label className="space-y-1 block">
                <span className={`block text-xs ${muted}`}>Judge tier</span>
                <select
                  className={inputClass.replace('w-full', 'w-auto')}
                  value={judgeTier}
                  onChange={e => setJudgeTier(e.target.value)}
                  disabled={Boolean(running)}
                  data-testid="ai-bench-judge-tier"
                >
                  {TIERS.map(t => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {judgeIsCandidate && (
            <p className="text-xs text-[var(--color-warning)]">
              The judge is also a candidate: its own scores will be marked as judged by itself.
            </p>
          )}
          {chosen.length ? (
            <div className="text-xs space-y-1" data-testid="ai-bench-estimate">
              <p className={muted}>
                Estimate from each preset&apos;s calls in the last 30 days
                {estimate.durationMs ? `, about ${formatMs(estimate.durationMs)} in all` : ''}:
              </p>
              <ul className="list-disc pl-5 text-[var(--color-text-tertiary)]">
                {estimate.rows.map(r => (
                  <li key={r.preset}>
                    {r.preset}: {r.calls} calls, {r.cost}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-xs text-[var(--color-text-tertiary)]">Pick at least one preset.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              onClick={start}
              disabled={busy || Boolean(running) || chosen.length === 0}
              className="btn btn-primary flex items-center gap-2"
              data-testid="ai-bench-run"
            >
              {busy ? <Spinner size={16} inline /> : <Play className="w-4 h-4" />}
              Run bench
            </button>
            {running && (
              <button
                onClick={cancel}
                className="btn btn-secondary flex items-center gap-2"
                data-testid="ai-bench-cancel"
              >
                <Square className="w-4 h-4" />
                Stop
              </button>
            )}
          </div>
          {runningRun && (
            <ProgressBar value={runningRun.done} max={runningRun.total} label="Bench progress" />
          )}
        </div>
      )}

      {runs.length > 0 && (
        <ul className="space-y-2" data-testid="ai-bench-runs">
          {runs.map(run => (
            <li key={run.id} className="border-t border-[var(--color-border)] pt-2 space-y-2">
              <button
                onClick={() => setOpenRun(id => (id === run.id ? null : run.id))}
                className="w-full text-left flex flex-wrap items-center gap-2 min-h-11 sm:min-h-0"
                aria-expanded={openRun === run.id}
                data-testid={`ai-bench-run-${run.id}`}
              >
                {openRun === run.id ? (
                  <ChevronDown className="w-4 h-4" />
                ) : (
                  <ChevronRight className="w-4 h-4" />
                )}
                <span className="text-sm text-[var(--color-text-primary)]">
                  {new Date(run.startedAt).toLocaleString()}
                </span>
                <Pill tone={statusTone[run.status] || 'muted'}>{run.status}</Pill>
                {run.set?.hash !== set.hash && <Pill>other prompt set</Pill>}
                <span className={`text-xs ${muted}`}>
                  {run.summary
                    .map(
                      s =>
                        `${s.preset}: ${s.meanScore === null ? `${s.answered} answered` : `${s.meanScore.toFixed(1)} / 5`}`
                    )
                    .join(' · ')}
                  {run.judge ? ` · judge ${run.judge.preset}` : ' · no judge'}
                </span>
              </button>
              {openRun === run.id && (
                <BenchRun runId={run.id} version={version} prompts={set.prompts} />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

const QualityTab = () => {
  const [benchVersion, setBenchVersion] = useState(0);
  return (
    <div className="space-y-4">
      <Comparison benchVersion={benchVersion} />
      <Bench onRunChanged={() => setBenchVersion(v => v + 1)} />
    </div>
  );
};

export default QualityTab;
