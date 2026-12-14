import { useState } from 'react';
import { GitBranch, Sparkles, Undo2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { dayOf, linkLabel, linkMaker, splitLinks } from './graphView.js';

// In the memory editor: the entities a memory names and its links to other memories (what it supersedes, what
// supersedes it, contradictions, typed relations), with Revoke, a way to mark it as replacing an older memory, and
// Analyze with the local model. Revoking keeps the link as history.
export default function MemoryLinksPanel({ memoryId }) {
  const base = `/api/memories/${encodeURIComponent(memoryId)}`;
  const { data, error, loading, refetch } = useVisibleRefetch(
    signal => apiJson(`${base}/links`, { signal }),
    { deps: [memoryId] }
  );
  const [olderId, setOlderId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (request, message) => {
    setBusy(true);
    const result = await request().catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(false);
    if (!result) return false;
    toast.success(message);
    refetch();
    return true;
  };

  if (loading && !data) return <Spinner size={16} label="Loading links" />;
  if (error && !data) {
    return error.status === 503 ? null : (
      <LoadError
        compact
        title="Could not load this memory's links"
        error={error}
        onRetry={refetch}
      />
    );
  }
  if (!data) return null;
  const { active, revoked } = splitLinks(data.links);
  const entities = data.entities.filter(e => !e.revokedAt);

  const revoke = link =>
    run(
      () =>
        apiJson('/api/memories/links/revoke', {
          method: 'POST',
          body: {
            type: link.type,
            fromId: link.direction === 'out' ? memoryId : link.other.id,
            toId: link.direction === 'out' ? link.other.id : memoryId,
          },
        }),
      'Link revoked (kept in the history)'
    );

  const supersede = async e => {
    e.preventDefault();
    const ok = await run(
      () =>
        apiJson(`${base}/supersede`, { method: 'POST', body: { olderId: olderId.trim(), note } }),
      'Marked: this memory replaces the older one (both kept)'
    );
    if (ok) {
      setOlderId('');
      setNote('');
    }
  };

  return (
    <div className="space-y-3 border-t border-border pt-4" data-testid="memory-links">
      <h3 className="text-sm font-medium text-text-secondary flex items-center gap-2">
        <GitBranch size={14} /> Graph
      </h3>
      {entities.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label="Entities named">
          {entities.map(e => (
            <span
              key={e.id}
              className="badge badge-info"
              title={`${e.kind}, linked ${linkMaker(e.by)}`}
            >
              {e.name}
            </span>
          ))}
        </div>
      )}
      {active.length === 0 ? (
        <p className="text-xs text-text-tertiary">No links to other memories yet.</p>
      ) : (
        <ul className="space-y-2">
          {active.map(link => (
            <li
              key={`${link.type}-${link.direction}-${link.other.id}`}
              className="text-sm flex flex-wrap items-start gap-2"
            >
              <span className="badge badge-secondary">{linkLabel(link)}</span>
              <span className="flex-1 min-w-40">
                <span className="text-xs text-text-tertiary font-mono mr-2">
                  {dayOf(link.other.timestamp)}
                </span>
                {link.other.content}
                <span className="block text-xs text-text-tertiary">
                  {linkMaker(link.by)}
                  {link.note && ` · “${link.note}”`}
                </span>
              </span>
              <button
                type="button"
                className="text-xs text-text-tertiary hover:text-error flex items-center gap-1 touch-target"
                onClick={() => revoke(link)}
                disabled={busy}
              >
                <Undo2 size={12} /> Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
      {revoked.length > 0 && (
        <p className="text-xs text-text-tertiary">
          {revoked.length} revoked link(s) kept in the history.
        </p>
      )}
      <form onSubmit={supersede} className="flex flex-wrap gap-2 items-end">
        <label className="text-xs text-text-secondary flex-1 min-w-40">
          This replaces an older memory
          <input
            className="form-input block w-full mt-1 font-mono text-sm"
            value={olderId}
            onChange={e => setOlderId(e.target.value)}
            placeholder="older memory id"
            data-testid="memory-supersede-id"
          />
        </label>
        <input
          className="form-input flex-1 min-w-40 text-sm"
          value={note}
          onChange={e => setNote(e.target.value)}
          maxLength={500}
          placeholder="Note (optional)"
          aria-label="Note"
        />
        <button
          type="submit"
          className="btn btn-secondary btn-sm touch-target"
          disabled={busy || !olderId.trim()}
        >
          Mark superseded
        </button>
      </form>
      <button
        type="button"
        className="btn btn-secondary btn-sm flex items-center gap-1 touch-target"
        onClick={() =>
          run(
            () =>
              apiJson(`/api/memories/reasoning/analyze/${encodeURIComponent(memoryId)}`, {
                method: 'POST',
              }),
            'Queued for the local model; proposals arrive in the Inbox'
          )
        }
        disabled={busy}
        data-testid="memory-analyze"
      >
        <Sparkles size={14} /> Find links with the local model
      </button>
    </div>
  );
}
