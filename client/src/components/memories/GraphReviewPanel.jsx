import { useCallback, useEffect, useState } from 'react';
import { Check, GitBranch, RefreshCw, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { EmptyState, LoadError, Spinner, confirm } from '../ui';
import { apiJson } from '../../utils/api';
import { useSocketEvent } from '../../hooks/useSocketEvent';
import {
  ENTITY_KINDS,
  contradictionPair,
  dayOf,
  importedLabel,
  parseAliases,
  reviewOriginLabel,
  reviewTitle,
} from './graphView.js';

// A memory as the review shows it: who wrote it, and for one written by someone else, when this server received it
// (the date it carries is the sender's claim)
function MemorySnippet({ id, memory, label }) {
  const imported = importedLabel(memory);
  return (
    <div
      className="rounded border border-border p-2 text-sm space-y-1 min-w-0"
      data-testid={`review-memory-${id}`}
    >
      <div className="flex flex-wrap gap-2 text-xs text-text-tertiary">
        {label && <span className="font-medium text-text-secondary">{label}</span>}
        {imported ? (
          <>
            <span className="badge badge-warning" title="Written by someone else, not by you">
              {imported}
            </span>
            <span className="font-mono">received {dayOf(memory.receivedAt)}</span>
            <span className="font-mono" title="The date the sender wrote on it">
              dated {dayOf(memory.timestamp)}
            </span>
          </>
        ) : (
          <span className="font-mono">{memory ? dayOf(memory.timestamp) : 'gone'}</span>
        )}
        <span className="font-mono">{id}</span>
      </div>
      <p className="whitespace-pre-wrap break-words text-text-primary">
        {memory ? memory.content : 'This memory no longer exists.'}
      </p>
    </div>
  );
}

function ReviewItem({ item, memories, onDone }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [entity, setEntity] = useState(() =>
    item.kind === 'entity' ? { name: item.entity.name, kind: item.entity.kind, aliases: '' } : null
  );

  const act = async (path, body, message) => {
    setBusy(true);
    const result = await apiJson(`/api/memories/review/${item.id}/${path}`, {
      method: 'POST',
      body,
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(false);
    if (!result) return;
    toast.success(message);
    onDone();
  };
  const dismiss = label => act('dismiss', {}, label);

  const actions = [];
  if (!item.stale && item.kind === 'entity') {
    actions.push(
      <button
        key="approve"
        className="btn btn-primary btn-sm flex items-center gap-1 touch-target"
        disabled={busy || entity.name.trim().length < 2}
        onClick={() =>
          act(
            'approve',
            { name: entity.name.trim(), kind: entity.kind, aliases: parseAliases(entity.aliases) },
            `${entity.name.trim()} saved and linked`
          )
        }
        data-testid={`review-approve-${item.id}`}
      >
        <Check size={14} /> Add entity
      </button>
    );
  }
  if (!item.stale && item.kind === 'relation') {
    actions.push(
      <button
        key="approve"
        className="btn btn-primary btn-sm flex items-center gap-1 touch-target"
        disabled={busy}
        onClick={() => act('approve', {}, 'Link saved')}
        data-testid={`review-approve-${item.id}`}
      >
        <Check size={14} /> Link them
      </button>
    );
  }
  // A replacement the owner accepted from a peer that the peer has since revoked: revoke it here too, or keep it
  if (!item.stale && item.kind === 'peer-revoked') {
    actions.push(
      <button
        key="approve"
        className="btn btn-primary btn-sm touch-target"
        disabled={busy}
        onClick={() => act('approve', {}, 'Revoked here too; both memories kept')}
        data-testid={`review-approve-${item.id}`}
      >
        Revoke it here too
      </button>
    );
  }
  const pair = item.kind === 'contradiction' ? contradictionPair(item, memories) : null;
  const supersede = newerId =>
    act('approve', { resolution: 'supersede', newerId, note }, 'Marked superseded; both kept');
  // Someone else's memory replacing the owner's own is never the suggested action: it is a plain button and asks first
  const importedReplacesOwn = async () => {
    const ok = await confirm({
      title: 'Let the imported memory replace yours?',
      body: 'Your memory is kept, but recall ranks it lower and marks it superseded by a memory someone else wrote.',
      confirmLabel: 'Replace mine',
      danger: true,
    });
    if (ok) supersede(pair.newer);
  };
  if (!item.stale && pair?.peerOverOwn) {
    actions.push(
      <button
        key="own"
        className="btn btn-secondary btn-sm touch-target"
        disabled={busy}
        onClick={() => supersede(pair.older)}
        data-testid={`review-own-stands-${item.id}`}
      >
        Mine replaces the imported one
      </button>,
      <button
        key="imported"
        className="btn btn-secondary btn-sm touch-target"
        disabled={busy}
        onClick={importedReplacesOwn}
        data-testid={`review-supersede-${item.id}`}
      >
        Imported one replaces mine…
      </button>
    );
  } else if (!item.stale && pair) {
    actions.push(
      <button
        key="newer"
        className="btn btn-primary btn-sm touch-target"
        disabled={busy}
        onClick={() => supersede(pair.newer)}
        data-testid={`review-supersede-${item.id}`}
      >
        Newer replaces older
      </button>,
      <button
        key="older"
        className="btn btn-secondary btn-sm touch-target"
        disabled={busy}
        onClick={() => supersede(pair.older)}
      >
        Older one stands
      </button>
    );
  }
  if (!item.stale && pair) {
    actions.push(
      <button
        key="both"
        className="btn btn-secondary btn-sm touch-target"
        disabled={busy}
        onClick={() => act('approve', { resolution: 'both-stand', note }, 'Recorded: both stand')}
        data-testid={`review-both-${item.id}`}
      >
        Both stand
      </button>
    );
  }
  actions.push(
    <button
      key="dismiss"
      className="btn btn-secondary btn-sm flex items-center gap-1 touch-target"
      disabled={busy}
      onClick={() => dismiss(item.kind === 'peer-revoked' ? 'Kept as it is' : 'Dismissed')}
      data-testid={`review-dismiss-${item.id}`}
    >
      <X size={14} />{' '}
      {{ contradiction: 'Not a contradiction', 'peer-revoked': 'Keep it' }[item.kind] || 'Dismiss'}
    </button>
  );

  return (
    <div className="card space-y-3" data-testid={`review-item-${item.id}`}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="badge badge-info">{reviewTitle(item)}</span>
        <span className="text-text-tertiary">
          {reviewOriginLabel(item.origin)}
          {item.peer && ` ${item.peer}`}
        </span>
        {item.model && <span className="text-text-tertiary">· {item.model}</span>}
        <span className="text-text-tertiary">· {dayOf(item.createdAt)}</span>
        {item.stale && <span className="badge badge-warning">a memory it names is gone</span>}
      </div>
      {item.reason && <p className="text-sm text-text-secondary italic">“{item.reason}”</p>}

      {item.kind === 'entity' && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <input
              className="form-input flex-1 min-w-32"
              value={entity.name}
              onChange={e => setEntity({ ...entity, name: e.target.value })}
              aria-label="Entity name"
            />
            <select
              className="form-input"
              value={entity.kind}
              onChange={e => setEntity({ ...entity, kind: e.target.value })}
              aria-label="Kind"
            >
              {ENTITY_KINDS.map(k => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </div>
          <input
            className="form-input w-full"
            value={entity.aliases}
            onChange={e => setEntity({ ...entity, aliases: e.target.value })}
            placeholder="Other names, comma-separated (optional)"
            aria-label="Aliases"
          />
          <div className="grid gap-2">
            {item.memoryIds.map(id => (
              <MemorySnippet key={id} id={id} memory={memories[id]} label="Named in" />
            ))}
          </div>
        </div>
      )}
      {item.kind === 'peer-revoked' && (
        <div className="grid gap-2 sm:grid-cols-2">
          <MemorySnippet id={item.older} memory={memories[item.older]} label="Older" />
          <MemorySnippet
            id={item.newer}
            memory={memories[item.newer]}
            label="Marked as replacing it"
          />
        </div>
      )}
      {item.kind === 'relation' && (
        <div className="grid gap-2 sm:grid-cols-2">
          <MemorySnippet
            id={item.from}
            memory={memories[item.from]}
            label={item.relation === 'supports' ? 'This supports' : 'This elaborates on'}
          />
          <MemorySnippet id={item.to} memory={memories[item.to]} label="this" />
        </div>
      )}
      {pair && (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <MemorySnippet
              id={pair.older}
              memory={memories[pair.older]}
              label={pair.peerOverOwn ? 'Yours' : 'Older'}
            />
            <MemorySnippet
              id={pair.newer}
              memory={memories[pair.newer]}
              label={pair.peerOverOwn ? 'Received later' : 'Newer'}
            />
          </div>
          {!item.stale && (
            <input
              className="form-input w-full"
              value={note}
              onChange={e => setNote(e.target.value)}
              maxLength={500}
              placeholder="A note for the record (optional)"
              aria-label="Note"
            />
          )}
        </>
      )}
      <div className="flex flex-wrap gap-2">{actions}</div>
    </div>
  );
}

// Memories → Inbox: what the local model proposes about the graph (entities, links, contradictions).
// Nothing is written before approval; a contradiction is resolved by supersession or a note, never by deleting.
export default function GraphReviewPanel({ onCount }) {
  const [state, setState] = useState({ data: null, error: null });

  const load = useCallback(async () => {
    const data = await apiJson('/api/memories/review').catch(error => {
      setState(prev => ({ ...prev, error }));
      return null;
    });
    if (!data) return;
    setState({ data, error: null });
    onCount?.(data.count);
  }, [onCount]);

  useEffect(() => {
    load();
  }, [load]);
  useSocketEvent('memory:review', load);

  const { data, error } = state;
  if (error && !data)
    return (
      <LoadError compact title="Could not load the graph review" error={error} onRetry={load} />
    );
  if (!data) {
    return (
      <div className="card flex items-center gap-2 text-text-secondary">
        <Spinner size={16} inline /> Loading graph review…
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="graph-review">
      <div className="card flex items-center gap-3">
        <GitBranch className="w-6 h-6 text-primary" />
        <div className="flex-1">
          <h2 className="text-lg font-semibold text-text-primary">Graph review</h2>
          <p className="text-sm text-text-secondary">
            Entities, links and contradictions the local model found. Nothing changes until you
            decide; superseded memories are kept and marked. {data.count} of {data.cap} pending.
            {data.graph === false && ' Neo4j is not connected: the memories cannot be shown.'}
          </p>
        </div>
        <button
          className="btn btn-secondary touch-target"
          onClick={load}
          title="Refresh"
          aria-label="Refresh graph review"
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {data.items.length === 0 ? (
        <EmptyState
          compact
          icon={GitBranch}
          title="Nothing to review"
          hint="Memories saved from chat are analysed by the local model; run a contradiction scan on the Hygiene tab."
        />
      ) : (
        data.items.map(item => (
          <ReviewItem key={item.id} item={item} memories={data.memories} onDone={load} />
        ))
      )}
    </div>
  );
}
