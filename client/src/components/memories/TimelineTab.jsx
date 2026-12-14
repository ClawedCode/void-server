import { useState } from 'react';
import { Clock, History, Link2Off, Plus, Save, Search, Tag, Trash2, Undo2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { EmptyState, LoadError, Spinner, confirm } from '../ui';
import { apiJson } from '../../utils/api';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { ENTITY_KINDS, dayOf, linkMaker, parseAliases, timelineSummary } from './graphView.js';

// A memory on a timeline: its date, text and how its understanding changed
function TimelineEntry({ memory, action }) {
  const superseded = memory.supersededBy?.length > 0;
  return (
    <li
      className={`relative pl-6 pb-4 border-l border-border ${superseded ? 'opacity-70' : ''}`}
      data-testid={`timeline-entry-${memory.id}`}
    >
      <span className="absolute -left-1.5 top-1 w-3 h-3 rounded-full bg-primary" aria-hidden />
      <div className="flex flex-wrap items-center gap-2 text-xs text-text-tertiary">
        <span className="font-mono text-text-secondary">{dayOf(memory.timestamp)}</span>
        {memory.category && <span className="badge badge-info">{memory.category}</span>}
        {superseded && (
          <span
            className="badge badge-warning"
            title={`Superseded by ${memory.supersededBy.map(s => s.id).join(', ')}`}
          >
            superseded on {dayOf(memory.supersededBy[0].timestamp)}
          </span>
        )}
        {memory.supersedes?.length > 0 && (
          <span className="badge badge-success">replaces {memory.supersedes.length}</span>
        )}
        {memory.contradicts?.length > 0 && (
          <span className="badge badge-danger" title={memory.contradicts.join(', ')}>
            contradicts {memory.contradicts.length}
          </span>
        )}
        {memory.link && <span>linked {linkMaker(memory.link.by)}</span>}
        <span className="font-mono">{memory.id}</span>
      </div>
      <p className="mt-1 text-sm text-text-primary whitespace-pre-wrap break-words">
        {memory.content?.text}
      </p>
      {action}
    </li>
  );
}

// "When did I learn X?": matching memories in the order they were recorded
function TopicTimeline() {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const search = async e => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setBusy(true);
    setError(null);
    const data = await apiJson(`/api/memories/timeline?q=${encodeURIComponent(q)}`).catch(err => {
      setError(err);
      return null;
    });
    setBusy(false);
    if (data) setResult(data);
  };

  return (
    <section className="card space-y-4" data-testid="topic-timeline">
      <div>
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <History size={18} /> When did I learn…
        </h2>
        <p className="text-sm text-text-secondary">
          The memories about a topic in the order they were recorded, with what replaced what.
        </p>
      </div>
      <form onSubmit={search} className="flex flex-wrap gap-2">
        <input
          className="form-input flex-1 min-w-48"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="a topic, for example: coffee"
          aria-label="Topic"
          data-testid="timeline-query"
        />
        <button
          type="submit"
          className="btn btn-primary flex items-center gap-2 touch-target"
          disabled={busy || !query.trim()}
          data-testid="timeline-search"
        >
          {busy ? <Spinner size={14} inline /> : <Search size={14} />}
          Show timeline
        </button>
      </form>
      {error && <LoadError compact title="Could not build the timeline" error={error} />}
      {result && !error && (
        <div className="space-y-3">
          <p className="text-sm text-text-secondary" data-testid="timeline-summary">
            {timelineSummary(result)}
          </p>
          {result.count > 0 && (
            <ol className="ml-2">
              {result.memories.map(m => (
                <TimelineEntry key={m.id} memory={m} />
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}

function NewEntityForm({ onCreated }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState('person');
  const [aliases, setAliases] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    const data = await apiJson('/api/memories/entities', {
      method: 'POST',
      body: { name: name.trim(), kind, aliases: parseAliases(aliases) },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(false);
    if (!data) return;
    toast.success(`${data.entity.name} added, ${data.linked} memories linked`);
    setName('');
    setAliases('');
    onCreated(data.entity.id);
  };

  return (
    <form onSubmit={submit} className="space-y-2" data-testid="entity-new">
      <div className="flex flex-wrap gap-2">
        <input
          className="form-input flex-1 min-w-32"
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder="Name"
          aria-label="Entity name"
          data-testid="entity-new-name"
        />
        <select
          className="form-input"
          value={kind}
          onChange={e => setKind(e.target.value)}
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
        value={aliases}
        onChange={e => setAliases(e.target.value)}
        placeholder="Other names, comma-separated (optional)"
        aria-label="Aliases"
      />
      <button
        type="submit"
        className="btn btn-secondary flex items-center gap-2 touch-target"
        disabled={busy || name.trim().length < 2}
        data-testid="entity-new-submit"
      >
        {busy ? <Spinner size={14} inline /> : <Plus size={14} />}
        Add entity
      </button>
    </form>
  );
}

// One entity: edit its names, read its timeline, unlink or relink memories
function EntityDetail({ id, onChanged, onDeleted }) {
  const { data, error, loading, refetch } = useVisibleRefetch(
    signal => apiJson(`/api/memories/entities/${id}`, { signal }),
    { deps: [id] }
  );
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);

  if (loading && !data) return <Spinner center label="Loading entity" />;
  if (error && !data)
    return <LoadError title="Could not load the entity" error={error} onRetry={refetch} />;
  if (!data) return null;
  const { entity } = data;
  const form = draft || {
    name: entity.name,
    kind: entity.kind,
    aliases: (entity.aliases || []).join(', '),
  };

  const run = async (request, done) => {
    setBusy(true);
    const result = await request().catch(err => {
      toast.error(err.message);
      return null;
    });
    setBusy(false);
    if (!result) return;
    done(result);
    refetch();
    onChanged();
  };

  const save = () =>
    run(
      () =>
        apiJson(`/api/memories/entities/${id}`, {
          method: 'PUT',
          body: { name: form.name.trim(), kind: form.kind, aliases: parseAliases(form.aliases) },
        }),
      result => {
        setDraft(null);
        toast.success(result.linked ? `Saved, ${result.linked} memories linked` : 'Saved');
      }
    );

  const remove = async () => {
    const ok = await confirm({
      title: `Delete ${entity.name}?`,
      body: 'The entity and its links go. No memory changes.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    const result = await apiJson(`/api/memories/entities/${id}`, { method: 'DELETE' }).catch(
      err => {
        toast.error(err.message);
        return null;
      }
    );
    if (result) onDeleted();
  };

  const linkAction = (memoryId, action) =>
    run(
      () =>
        apiJson(`/api/memories/entities/${id}/${action}`, { method: 'POST', body: { memoryId } }),
      () => toast.success(action === 'unlink' ? 'Unlinked (kept in the history)' : 'Linked')
    );

  return (
    <div className="space-y-4" data-testid={`entity-detail-${id}`}>
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <input
            className="form-input flex-1 min-w-32"
            value={form.name}
            onChange={e => setDraft({ ...form, name: e.target.value })}
            aria-label="Name"
          />
          <select
            className="form-input"
            value={form.kind}
            onChange={e => setDraft({ ...form, kind: e.target.value })}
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
          value={form.aliases}
          onChange={e => setDraft({ ...form, aliases: e.target.value })}
          placeholder="Other names, comma-separated"
          aria-label="Aliases"
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-primary flex items-center gap-2 touch-target"
            onClick={save}
            disabled={busy || !draft || form.name.trim().length < 2}
          >
            <Save size={14} /> Save
          </button>
          <button
            type="button"
            className="btn btn-secondary flex items-center gap-2 touch-target"
            onClick={remove}
            disabled={busy}
          >
            <Trash2 size={14} /> Delete entity
          </button>
        </div>
        <p className="text-xs text-text-tertiary">
          Memories that name it or one of its other names as a whole word are linked automatically.
          Added {dayOf(entity.createdAt)}
          {entity.source === 'model' ? ', proposed by the local model' : ''}.
        </p>
      </div>

      <p className="text-sm text-text-secondary">{timelineSummary(data)}</p>
      {data.count === 0 ? (
        <EmptyState compact icon={Tag} title="No memory names it yet" />
      ) : (
        <ol className="ml-2">
          {data.memories.map(m => (
            <TimelineEntry
              key={m.id}
              memory={m}
              action={
                <button
                  type="button"
                  className="mt-1 text-xs text-text-tertiary hover:text-error flex items-center gap-1 touch-target"
                  onClick={() => linkAction(m.id, 'unlink')}
                  disabled={busy}
                >
                  <Link2Off size={12} /> Unlink
                </button>
              }
            />
          ))}
        </ol>
      )}
      {data.revoked?.length > 0 && (
        <details>
          <summary className="text-sm text-text-secondary cursor-pointer">
            Unlinked ({data.revoked.length})
          </summary>
          <ul className="mt-2 space-y-2">
            {data.revoked.map(m => (
              <li key={m.id} className="text-sm flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-text-tertiary">{dayOf(m.timestamp)}</span>
                <span className="flex-1 min-w-32 text-text-secondary">{m.content?.text}</span>
                <button
                  type="button"
                  className="text-xs flex items-center gap-1 text-primary touch-target"
                  onClick={() => linkAction(m.id, 'link')}
                  disabled={busy}
                >
                  <Undo2 size={12} /> Link again
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Entities() {
  const { data, error, loading, refetch } = useVisibleRefetch(signal =>
    apiJson('/api/memories/entities', { signal })
  );
  const [selected, setSelected] = useState(null);

  if (loading && !data) return <Spinner center label="Loading entities" />;
  if (error && !data) {
    return error.status === 503 ? (
      <EmptyState
        icon={Tag}
        title="Entities need Neo4j"
        hint="Start Neo4j to see who and what your memories are about."
      />
    ) : (
      <LoadError title="Could not load entities" error={error} onRetry={refetch} />
    );
  }
  const entities = data?.entities || [];

  return (
    <section className="card space-y-4" data-testid="entities">
      <div>
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <Tag size={18} /> Entities
        </h2>
        <p className="text-sm text-text-secondary">
          People, projects, places and ideas your memories mention. Pick one for its timeline.
        </p>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(12rem,18rem)_1fr]">
        <div className="space-y-4">
          {entities.length === 0 ? (
            <EmptyState
              compact
              icon={Tag}
              title="No entities yet"
              hint="Add one, or approve one the local model proposes in the Inbox."
            />
          ) : (
            <ul className="flex flex-wrap lg:flex-col gap-2" aria-label="Entities">
              {entities.map(e => (
                <li key={e.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(e.id)}
                    aria-pressed={selected === e.id}
                    className={`w-full text-left px-3 py-2 rounded border text-sm touch-target ${
                      selected === e.id
                        ? 'border-primary bg-primary/10'
                        : 'border-border hover:bg-border/50'
                    }`}
                    data-testid={`entity-${e.id}`}
                  >
                    <span className="font-medium">{e.name}</span>{' '}
                    <span className="text-xs text-text-tertiary">
                      {e.kind} · {e.mentions}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <NewEntityForm
            onCreated={id => {
              refetch();
              setSelected(id);
            }}
          />
        </div>
        <div>
          {selected ? (
            <EntityDetail
              key={selected}
              id={selected}
              onChanged={refetch}
              onDeleted={() => {
                setSelected(null);
                refetch();
              }}
            />
          ) : (
            <EmptyState compact icon={Clock} title="Pick an entity to see its timeline" />
          )}
        </div>
      </div>
    </section>
  );
}

// Temporal view of the memory graph: when things were learned, and what the memories are about
function TimelineTab() {
  return (
    <div className="space-y-6">
      <TopicTimeline />
      <Entities />
    </div>
  );
}

export default TimelineTab;
