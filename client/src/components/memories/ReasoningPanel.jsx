import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { Cpu, Scale, XCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { LoadError, ProgressBar, Spinner, ToggleSwitch } from '../ui';
import { apiJson } from '../../utils/api';
import { useSocketEvent } from '../../hooks/useSocketEvent';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { scanPercent } from './graphView.js';

const URL = '/api/memories/reasoning';
// Memories → Hygiene: the local model that reads memories for links and contradictions, chat analysis on/off,
// and the contradiction scan over the whole graph. What it finds waits in the Inbox.
export default function ReasoningPanel() {
  const { data, error, loading, refetch } = useVisibleRefetch(signal => apiJson(URL, { signal }));
  const [scan, setScan] = useState(null);
  const [busy, setBusy] = useState(false);

  const onScan = useCallback(
    next => {
      setScan(next);
      if (next.status === 'done')
        toast.success(`Scan done: ${next.proposed} proposal(s) in the Inbox`);
      if (next.status === 'failed') toast.error(`Scan failed: ${next.error}`);
      if (next.status !== 'running') refetch();
    },
    [refetch]
  );
  useSocketEvent('memory:reasoning', onScan);

  if (loading && !data) return <Spinner center label="Loading graph reasoning" />;
  if (error && !data)
    return (
      <LoadError compact title="Could not load graph reasoning" error={error} onRetry={refetch} />
    );
  if (!data) return null;

  const job = scan?.startedAt && scan.startedAt === data.scan?.startedAt ? scan : data.scan;
  const running = job?.status === 'running';

  const saveSettings = async patch => {
    setBusy(true);
    await apiJson(`${URL}/settings`, { method: 'PUT', body: patch }).then(
      () => refetch(),
      err => toast.error(err.message)
    );
    setBusy(false);
  };

  const post = async (path, body) => {
    setBusy(true);
    const result = await apiJson(`${URL}/${path}`, { method: 'POST', body }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(false);
    if (result?.scan) setScan(result.scan);
  };

  return (
    <div className="card space-y-4" data-testid="hygiene-reasoning">
      <div>
        <h3 className="font-semibold flex items-center gap-2">
          <Scale size={16} /> Links and contradictions
        </h3>
        <p className="text-sm text-text-secondary">
          A model on this computer reads memories next to their closest neighbours and proposes what
          replaces, contradicts or supports what, and the people, projects and places they name.
          Nothing is written until you approve it in the{' '}
          <Link to="/memories/inbox" className="text-primary">
            Inbox
          </Link>
          ; memories are never deleted, only marked superseded or annotated.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="reasoning-model">
        <Cpu size={14} />
        {data.model.available ? (
          <span>
            Using <strong>{data.model.label}</strong>
          </span>
        ) : (
          <span className="text-warning">{data.model.reason}</span>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm text-text-secondary">
          Local model
          <select
            className="form-input block w-full mt-1"
            value={data.settings.preset || ''}
            onChange={e => saveSettings({ preset: e.target.value || null })}
            disabled={busy}
            data-testid="reasoning-preset"
          >
            <option value="">Automatic (the chat preset when local)</option>
            {data.presets.map(p => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm text-text-secondary">
          Model tier
          <select
            className="form-input block w-full mt-1"
            value={data.settings.tier}
            onChange={e => saveSettings({ tier: e.target.value })}
            disabled={busy}
          >
            <option value="light">light</option>
            <option value="medium">medium</option>
            <option value="deep">deep</option>
          </select>
        </label>
      </div>

      <ToggleSwitch
        label="Analyse memories saved from chat"
        enabled={data.settings.analyzeChat}
        onChange={value => saveSettings({ analyzeChat: value })}
        disabled={busy}
        testId="reasoning-analyze-chat"
      />
      <p className="text-xs text-text-tertiary">
        Analysed: {data.queue.analyzed} · proposed: {data.queue.proposed} · failed:{' '}
        {data.queue.failed}
        {data.queue.skipped > 0 && ` · skipped without a local model: ${data.queue.skipped}`}
        {data.queue.pending > 0 && ` · waiting: ${data.queue.pending}`}
        {data.queue.lastError && ` · last error: ${data.queue.lastError}`}
      </p>

      <div className="space-y-2 border-t border-border pt-3">
        <p className="text-sm text-text-secondary">
          Scan the graph for contradictions: pairs of memories that are close in meaning but not
          duplicates, and not decided before.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <button
              className="btn btn-secondary flex items-center gap-2 touch-target"
              onClick={() => post('scan/cancel', {})}
              disabled={busy || job.cancelling}
              data-testid="reasoning-scan-cancel"
            >
              <XCircle size={14} /> Cancel
            </button>
          ) : (
            <button
              className="btn btn-primary flex items-center gap-2 touch-target"
              onClick={() => post('scan', {})}
              disabled={busy || !data.model.available}
              data-testid="reasoning-scan"
            >
              {busy ? <Spinner size={14} inline /> : <Scale size={14} />}
              Scan for contradictions
            </button>
          )}
          {job && job.status !== 'idle' && (
            <span className="text-xs text-text-tertiary" data-testid="reasoning-scan-status">
              {job.status}: {job.processed}/{job.total} pairs, {job.proposed} proposed
              {job.failed > 0 && `, ${job.failed} failed`}
            </span>
          )}
        </div>
        {running && <ProgressBar value={scanPercent(job)} label="Contradiction scan" />}
      </div>
    </div>
  );
}
