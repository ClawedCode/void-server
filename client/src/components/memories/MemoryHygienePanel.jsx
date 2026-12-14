import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Copy, GitMerge, RefreshCw, Search, Tag, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';
import { useSocketEvent } from '../../hooks/useSocketEvent';
import { ProgressBar, Spinner } from '../ui';
import {
  formatSimilarity,
  previewText,
  reasonLabel,
  reembedReasons,
  reembedSummary,
} from './memoryView';
import ReasoningPanel from './ReasoningPanel';

const SOURCE_SUGGESTIONS = ['manual', 'imported', 'legacy', 'chat'];
const REEMBED_URL = '/api/memories/hygiene/reembed';

// Re-embeds the memories a model change left out of vector search. The job runs on the server in
// batches; progress arrives as `memory:reembed` socket events, and the state is read again on
// reconnect. onFinished runs when a run ends, to refresh the index status.
function Reembed({ needed, onFinished }) {
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const current = useRef(null);

  const apply = useCallback(
    next => {
      const prev = current.current;
      const sameRun = prev?.startedAt === next.startedAt;
      // The start response can arrive after the run's own last event (a run with nothing to do)
      if (sameRun && next.status === 'running' && prev.status !== 'running') return;
      const ended = !['running', 'idle'].includes(next.status);
      // A run that ended since we last looked (not the state found when the panel opened)
      if (ended && prev && (prev.status === 'running' || !sameRun)) {
        if (next.status === 'done') toast.success(reembedSummary(next));
        else if (next.status === 'failed') toast.error(reembedSummary(next));
        onFinished();
      }
      current.current = next;
      setJob(next);
    },
    [onFinished]
  );

  const load = useCallback(
    () =>
      apiJson(REEMBED_URL).then(
        data => apply(data.job),
        error => toast.error(`Re-embed status: ${error.message}`)
      ),
    [apply]
  );

  useEffect(() => {
    load();
  }, [load]);
  useSocketEvent('memory:reembed', apply);
  useSocketEvent('connect', load);

  const post = async (url, failure) => {
    setBusy(true);
    const result = await apiJson(url, { method: 'POST', body: {} }).catch(error => ({ error }));
    setBusy(false);
    if (result.error) toast.error(`${failure}: ${result.error.message}`);
    else apply(result.job);
  };

  const running = job?.status === 'running';
  if (!needed && !running && (!job || job.status === 'idle')) return null;

  return (
    <div className="space-y-2" data-testid="hygiene-reembed">
      <div className="flex flex-wrap items-center gap-2">
        {running ? (
          <button
            className="btn btn-secondary flex items-center gap-2"
            onClick={() => post(`${REEMBED_URL}/cancel`, 'Could not cancel')}
            disabled={busy}
            data-testid="hygiene-reembed-cancel"
          >
            <XCircle size={14} />
            Cancel
          </button>
        ) : (
          needed && (
            <button
              className="btn btn-primary flex items-center gap-2"
              onClick={() => post(REEMBED_URL, 'Could not re-embed')}
              disabled={busy}
              data-testid="hygiene-reembed-button"
            >
              {busy ? <Spinner size={14} inline /> : <RefreshCw size={14} />}
              Re-embed {needed.count} memories
            </button>
          )
        )}
        <span
          className={`text-sm ${job?.status === 'failed' ? 'text-error' : 'text-text-secondary'}`}
          data-testid="hygiene-reembed-summary"
        >
          {reembedSummary(job)}
        </span>
      </div>
      {running && (
        <ProgressBar
          value={job.total == null ? null : job.processed}
          max={job.total || 1}
          label="Re-embedding memories"
          testId="hygiene-reembed-progress"
        />
      )}
    </div>
  );
}

// Index health: vector dimension and any memories that need re-embedding after a model change.
function IndexStatus({ status, onReembedFinished }) {
  if (!status) return null;
  if (!status.checked) {
    return (
      <div className="card text-sm text-text-secondary" data-testid="hygiene-index-status">
        Search indexes have not been checked yet (they are set up when Neo4j connects).
      </div>
    );
  }
  const {
    vectorSupported,
    vectorDimension,
    fulltext,
    reembedNeeded,
    neo4jVersion,
    embeddingModel,
  } = status;
  const reasons = reembedReasons(reembedNeeded);
  return (
    <div className="card space-y-2" data-testid="hygiene-index-status">
      <h2 className="text-lg font-semibold text-text-primary">Search indexes</h2>
      <div className="flex flex-wrap gap-2 text-sm">
        <span className={`badge ${fulltext ? 'badge-success' : 'badge-warning'}`}>
          full-text {fulltext ? 'ready' : 'unavailable'}
        </span>
        <span
          className={`badge ${vectorSupported && vectorDimension ? 'badge-success' : 'badge-warning'}`}
        >
          {vectorSupported === false
            ? 'vector index unsupported (in-process fallback)'
            : vectorDimension
              ? `vector ${vectorDimension}-dim`
              : 'vector index pending'}
        </span>
        {embeddingModel && (
          <span className="badge badge-info" data-testid="hygiene-embedding-model">
            model {embeddingModel}
          </span>
        )}
        {neo4jVersion && <span className="badge badge-info">Neo4j {neo4jVersion}</span>}
      </div>
      {reembedNeeded && (
        <div
          className="flex items-start gap-2 text-sm text-warning"
          data-testid="hygiene-reembed-warning"
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span>
            {reembedNeeded.count} memories need embedding with{' '}
            {reembedNeeded.model || 'the current model'} ({reembedNeeded.dimension}-dimensional)
            {reasons.length ? `: ${reasons.join(', ')}` : ''}
            {reembedNeeded.previousDimension
              ? ` (the previous model used ${reembedNeeded.previousDimension})`
              : ''}
            . Until then, those without an embedding of this size are left out of vector search, and
            those by another model are compared with vectors they do not match.
          </span>
        </div>
      )}
      <Reembed needed={reembedNeeded} onFinished={onReembedFinished} />
    </div>
  );
}

function DuplicateGroup({ group, onMerged }) {
  const [survivorId, setSurvivorId] = useState(group.suggestedSurvivorId || group.ids[0]);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const duplicateIds = group.ids.filter(id => id !== survivorId);

  const merge = async () => {
    setBusy(true);
    const result = await apiJson('/api/memories/hygiene/merge', {
      method: 'POST',
      body: { survivorId, duplicateIds },
    }).catch(error => ({ error }));
    setBusy(false);
    setConfirming(false);
    if (result.error) {
      toast.error(`Merge failed: ${result.error.message}`);
      return;
    }
    toast.success(`Merged ${result.merged.length} into ${result.survivorId}`);
    onMerged(group);
  };

  return (
    <div
      className="p-3 rounded border border-border bg-surface-raised space-y-2"
      data-testid={`hygiene-duplicate-group-${group.ids[0]}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-text-secondary">
          {group.ids.length} memories · {reasonLabel(group.reasons)}
        </span>
        <span className="badge badge-info">{formatSimilarity(group.maxSimilarity)} similar</span>
      </div>
      <div className="space-y-1">
        {group.members.map(m => (
          <label
            key={m.id}
            className={`flex items-start gap-2 p-2 rounded border cursor-pointer text-sm ${
              m.id === survivorId ? 'border-primary bg-primary/10' : 'border-border/50'
            }`}
          >
            <input
              type="radio"
              name={`survivor-${group.ids[0]}`}
              checked={m.id === survivorId}
              onChange={() => setSurvivorId(m.id)}
              data-testid={`hygiene-survivor-${m.id}`}
              className="mt-1"
            />
            <span className="flex-1 min-w-0">
              <span className="flex flex-wrap gap-2 text-xs text-text-tertiary">
                <span className="font-mono">{m.id}</span>
                <span>importance {m.importance ?? '?'}</span>
                <span>{m.source || 'no source'}</span>
                {m.timestamp && <span>{m.timestamp.slice(0, 10)}</span>}
                {m.id === survivorId && <span className="text-primary">keeps</span>}
              </span>
              <span className="block text-text-primary break-words">{previewText(m.content)}</span>
            </span>
          </label>
        ))}
      </div>
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2 p-2 rounded border border-warning/40 bg-warning/10 text-sm">
          <span className="text-text-primary flex-1">
            Keep {survivorId} and delete {duplicateIds.length} other{' '}
            {duplicateIds.length === 1 ? 'memory' : 'memories'}? Their relationships and the highest
            importance move to {survivorId}.
          </span>
          <button
            className="btn btn-danger"
            onClick={merge}
            disabled={busy}
            data-testid={`hygiene-merge-confirm-${group.ids[0]}`}
          >
            {busy ? <Spinner size={14} inline /> : 'Merge'}
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => setConfirming(false)}
            disabled={busy}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          className="btn btn-secondary flex items-center gap-2"
          onClick={() => setConfirming(true)}
          data-testid={`hygiene-merge-${group.ids[0]}`}
        >
          <GitMerge size={14} />
          Merge into {survivorId}
        </button>
      )}
    </div>
  );
}

function Duplicates({ onMerged }) {
  const [threshold, setThreshold] = useState('0.95');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  const scan = async () => {
    setLoading(true);
    const data = await apiJson(
      `/api/memories/hygiene/duplicates?threshold=${encodeURIComponent(threshold)}`
    ).catch(error => {
      toast.error(`Duplicate scan failed: ${error.message}`);
      return null;
    });
    setLoading(false);
    if (data) setResult(data);
  };

  const removeGroup = group => {
    setResult(r => ({ ...r, groups: r.groups.filter(g => g.ids[0] !== group.ids[0]) }));
    onMerged();
  };

  return (
    <div className="card space-y-3" data-testid="hygiene-duplicates">
      <div className="flex items-center gap-2">
        <Copy size={18} className="text-primary" />
        <h2 className="text-lg font-semibold text-text-primary">Duplicates</h2>
      </div>
      <p className="text-sm text-text-secondary">
        Groups of memories with the same text or very similar meaning. Pick the one to keep, then
        merge.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="form-label flex flex-col gap-1">
          Similarity threshold
          <input
            type="number"
            min="0.5"
            max="1"
            step="0.01"
            value={threshold}
            onChange={e => setThreshold(e.target.value)}
            className="form-input w-32"
            data-testid="hygiene-threshold-input"
          />
        </label>
        <button
          className="btn btn-primary flex items-center gap-2"
          onClick={scan}
          disabled={loading}
          data-testid="hygiene-scan-button"
        >
          {loading ? <Spinner size={14} inline /> : <Search size={14} />}
          Find duplicates
        </button>
      </div>
      {result && (
        <div className="space-y-2">
          <div className="text-xs text-text-tertiary">
            {result.groups.length} groups · method {result.method}
            {result.notes.length > 0 && (
              <span className="text-warning"> · {result.notes.join(', ')}</span>
            )}
          </div>
          {result.groups.length === 0 ? (
            <div className="text-sm text-text-secondary">No duplicates at this threshold.</div>
          ) : (
            result.groups.map(group => (
              <DuplicateGroup key={group.ids.join('|')} group={group} onMerged={removeGroup} />
            ))
          )}
        </div>
      )}
    </div>
  );
}

// refreshKey changes after a merge: merged memories may have been listed here.
function MissingSource({ refreshKey }) {
  const [data, setData] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [source, setSource] = useState('manual');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const result = await apiJson('/api/memories/hygiene/missing-source').catch(error => {
      toast.error(`Missing sources: ${error.message}`);
      return null;
    });
    setData(result);
    setSelected(new Set());
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const toggle = id =>
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const allSelected = data?.memories.length > 0 && selected.size === data.memories.length;
  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(data.memories.map(m => m.id)));

  const backfill = async () => {
    setBusy(true);
    const result = await apiJson('/api/memories/hygiene/backfill-source', {
      method: 'POST',
      body: { ids: [...selected], source },
    }).catch(error => ({ error }));
    setBusy(false);
    setConfirming(false);
    if (result.error) {
      toast.error(`Backfill failed: ${result.error.message}`);
      return;
    }
    toast.success(`Set source "${result.source}" on ${result.updated.length} memories`);
    await load();
  };

  return (
    <div className="card space-y-3" data-testid="hygiene-missing-source">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Tag size={18} className="text-primary" />
          <h2 className="text-lg font-semibold text-text-primary">Memories without a source</h2>
        </div>
        <button
          className="btn btn-secondary"
          onClick={load}
          data-testid="hygiene-missing-source-refresh"
        >
          <RefreshCw size={14} />
        </button>
      </div>
      {!data ? (
        <div className="text-sm text-text-secondary">Loading…</div>
      ) : data.total === 0 ? (
        <div className="text-sm text-text-secondary">Every memory records where it came from.</div>
      ) : (
        <>
          <div className="text-xs text-text-tertiary">
            {data.total} without a source
            {data.total > data.memories.length ? `, showing ${data.memories.length}` : ''}
          </div>
          <label className="flex items-center gap-2 text-sm text-text-secondary">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleAll}
              data-testid="hygiene-select-all"
            />
            Select all shown
          </label>
          <div
            className="space-y-1 max-h-96 overflow-y-auto"
            data-testid="hygiene-missing-source-list"
          >
            {data.memories.map(m => (
              <label
                key={m.id}
                className="flex items-start gap-2 p-2 rounded border border-border/50 text-sm cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={selected.has(m.id)}
                  onChange={() => toggle(m.id)}
                  data-testid={`hygiene-missing-source-${m.id}`}
                  className="mt-1"
                />
                <span className="flex-1 min-w-0">
                  <span className="flex gap-2 text-xs text-text-tertiary">
                    <span className="font-mono">{m.id}</span>
                    {m.category && <span>{m.category}</span>}
                    {m.timestamp && <span>{m.timestamp.slice(0, 10)}</span>}
                  </span>
                  <span className="block text-text-primary break-words">
                    {previewText(m.content)}
                  </span>
                </span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="form-label flex flex-col gap-1">
              Source label
              <input
                list="hygiene-source-suggestions"
                value={source}
                onChange={e => setSource(e.target.value)}
                className="form-input w-48"
                data-testid="hygiene-source-input"
              />
              <datalist id="hygiene-source-suggestions">
                {SOURCE_SUGGESTIONS.map(s => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>
            {confirming ? (
              <div className="flex flex-wrap items-center gap-2 p-2 rounded border border-warning/40 bg-warning/10 text-sm">
                <span className="text-text-primary">
                  Set source &quot;{source.trim()}&quot; on {selected.size} memories?
                </span>
                <button
                  className="btn btn-primary"
                  onClick={backfill}
                  disabled={busy}
                  data-testid="hygiene-backfill-confirm"
                >
                  {busy ? <Spinner size={14} inline /> : 'Set source'}
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={() => setConfirming(false)}
                  disabled={busy}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                className="btn btn-primary"
                onClick={() => setConfirming(true)}
                disabled={selected.size === 0 || !source.trim()}
                data-testid="hygiene-backfill-button"
              >
                Backfill {selected.size || ''} selected
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// Memories → Hygiene: index health, duplicate merging, links and contradictions (local model) and source backfill.
export default function MemoryHygienePanel() {
  const [status, setStatus] = useState(null);
  const [merges, setMerges] = useState(0);

  const loadStatus = useCallback(
    () =>
      apiJson('/api/memories/hygiene/index-status')
        .then(data => setStatus(data.indexes))
        .catch(error => toast.error(`Index status: ${error.message}`)),
    []
  );

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  return (
    <div className="space-y-4" data-testid="hygiene-panel">
      <IndexStatus status={status} onReembedFinished={loadStatus} />
      <Duplicates onMerged={() => setMerges(n => n + 1)} />
      <ReasoningPanel />
      <MissingSource refreshKey={merges} />
    </div>
  );
}
