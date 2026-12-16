import React, { useCallback, useState } from 'react';
import toast from 'react-hot-toast';
import {
  Archive,
  ArchiveRestore,
  ExternalLink,
  History,
  Library,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  CustomSelect,
  EmptyState,
  LoadError,
  PageHeader,
  Spinner,
  confirm,
} from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import {
  changeSummary,
  dayOf,
  isUrlInput,
  kindLabel,
  passagesLabel,
  reasonLabel,
  refreshError,
  refreshLabel,
  refreshOptions,
  revisionLabel,
} from '../lib/knowledge.js';

const External = ({ href, children, className = '' }) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    className={`inline-flex items-center gap-1 text-primary hover:underline [overflow-wrap:anywhere] ${className}`}
  >
    {children}
    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
  </a>
);

// Add a Wikipedia article (title or URL) or a page URL
const AddSource = ({ disabled, onAdded }) => {
  const { request } = usePluginApi();
  const [input, setInput] = useState('');
  const [lang, setLang] = useState('en');
  const [busy, setBusy] = useState(false);
  const url = isUrlInput(input);

  const submit = async e => {
    e.preventDefault();
    if (!input.trim()) return;
    setBusy(true);
    const data = await request('/sources', {
      method: 'POST',
      body: url ? { input } : { input, lang },
      failure: 'Could not add the source',
    });
    setBusy(false);
    if (!data) return;
    toast.success(`Added "${data.source.title}": ${passagesLabel(data.source.latest)}`);
    setInput('');
    onAdded();
  };

  return (
    <form onSubmit={submit} className="card space-y-3" data-testid="knowledge-add">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex-1 space-y-1">
          <label htmlFor="knowledge-input" className="form-label">
            Wikipedia title or URL, or the URL of a page
          </label>
          <input
            id="knowledge-input"
            className="form-input w-full"
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder="Graph database, or https://example.org/docs/guide"
            maxLength={2048}
            disabled={busy}
            data-testid="knowledge-input"
          />
        </div>
        {!url && (
          <div className="space-y-1 sm:w-28">
            <label htmlFor="knowledge-lang" className="form-label">
              Language
            </label>
            <input
              id="knowledge-lang"
              className="form-input w-full"
              value={lang}
              onChange={e => setLang(e.target.value.trim().toLowerCase())}
              maxLength={16}
              disabled={busy}
              data-testid="knowledge-lang"
            />
          </div>
        )}
        <button
          type="submit"
          className="btn btn-primary min-h-[44px] disabled:opacity-50"
          disabled={disabled || busy || !input.trim()}
          data-testid="knowledge-add-button"
        >
          {busy ? <Spinner size="sm" inline label="Fetching" showLabel /> : 'Add'}
        </button>
      </div>
      <p className="text-xs text-text-secondary">
        Fetched once, now, as untrusted text: cleaned, cut into passages and stored as memories with
        the source, revision and retrieval date. Nothing is fetched again until you refresh it, or
        set it to be checked daily, weekly or monthly on its card.
      </p>
    </form>
  );
};

const RevisionList = ({ source }) => {
  const { json } = usePluginApi();
  const { data, error, loading, refetch } = useVisibleRefetch(
    signal => json(`/sources/${source.id}`, { signal }),
    { deps: [source.id, source.revisionCount] }
  );
  if (error && !data)
    return <LoadError title="Could not load the revisions" error={error} onRetry={refetch} />;
  if (loading && !data) return <Spinner label="Loading revisions" />;
  const revisions = [...data.source.revisions].reverse();
  return (
    <ol className="space-y-2 border-l border-border pl-3" data-testid="knowledge-revisions">
      {revisions.map(revision => (
        <li key={revision.n} className="text-sm space-y-0.5">
          <div className="flex flex-wrap items-center gap-x-2">
            <span className="font-medium text-text-primary">
              #{revision.n} · {revisionLabel(source, revision)}
            </span>
            {revision.permalink && <External href={revision.permalink}>as retrieved</External>}
          </div>
          <div className="text-text-secondary">
            {passagesLabel(revision)}
            {changeSummary(revision, revision.n) && ` · ${changeSummary(revision, revision.n)}`}
            {revision.flagged > 0 && ` · ${revision.flagged} flagged`}
            {revision.hiddenRemoved > 0 && ` · ${revision.hiddenRemoved} hidden characters removed`}
            {revision.truncated && ' · cut at the passage limit'}
            {revision.missing > 0 &&
              ` · ${revision.missing} deleted ${revision.missing === 1 ? 'passage' : 'passages'} written again`}
          </div>
        </li>
      ))}
    </ol>
  );
};

// Check a source on a schedule (off by default): the interval, when the next check is, and the last scheduled failure
const RefreshSchedule = ({ source, status, onChanged }) => {
  const { request } = usePluginApi();
  const [busy, setBusy] = useState(false);
  const label = refreshLabel(source, status.refreshJob);
  const error = refreshError(source);

  const change = async value => {
    setBusy(true);
    const data = await request(`/sources/${source.id}`, {
      method: 'PATCH',
      body: { refreshEvery: value === 'off' ? null : value },
      failure: 'Could not change the schedule',
    });
    setBusy(false);
    if (data) onChanged();
  };

  return (
    <div
      className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3"
      data-testid="knowledge-schedule"
    >
      <div className="sm:w-56">
        <CustomSelect
          label={`Check ${source.title} for changes`}
          options={refreshOptions(status.refreshIntervals)}
          value={source.refresh?.every || 'off'}
          onChange={change}
          disabled={busy}
          testId="knowledge-schedule-select"
        />
      </div>
      <div className="min-w-0 text-sm">
        <p className="text-text-secondary">
          {busy ? 'Saving…' : label || 'Not checked on a schedule'}
        </p>
        {error && <p className="text-error break-words">{error}</p>}
      </div>
    </div>
  );
};

const SourceCard = ({ source, status, onChanged }) => {
  const { graph } = status;
  const { request } = usePluginApi();
  const [busy, setBusy] = useState(null);
  const [open, setOpen] = useState(false);
  const { latest } = source;
  const changes = changeSummary(latest, source.revisionCount);

  const refresh = async () => {
    setBusy('refresh');
    const data = await request(`/sources/${source.id}/refresh`, {
      method: 'POST',
      failure: 'Refresh failed',
    });
    setBusy(null);
    if (!data) return;
    toast.success(
      data.changed
        ? `New revision of "${source.title}" stored`
        : `"${source.title}" has not changed`
    );
    onChanged();
  };

  const archive = async () => {
    setBusy('archive');
    const data = await request(`/sources/${source.id}`, {
      method: 'PATCH',
      body: { archived: !source.archived },
      failure: 'Could not change the source',
    });
    setBusy(null);
    if (data) onChanged();
  };

  const remove = async () => {
    const yes = await confirm({
      title: `Delete "${source.title}"?`,
      body: `Its ${source.revisionCount === 1 ? 'revision' : `${source.revisionCount} revisions`} and every passage stored from it are deleted from your memory. Archive it instead to keep them.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!yes) return;
    setBusy('delete');
    const data = await request(`/sources/${source.id}`, {
      method: 'DELETE',
      failure: 'Could not delete the source',
    });
    setBusy(null);
    if (!data) return;
    toast.success(
      `Deleted "${source.title}" and ${data.removed} ${data.removed === 1 ? 'passage' : 'passages'}`
    );
    onChanged();
  };

  return (
    <li className="card space-y-2" data-testid="knowledge-source">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h3 className="font-semibold text-text-primary break-words">
            <External href={source.url}>{source.title}</External>
          </h3>
          <div className="flex flex-wrap gap-1">
            <span className="badge badge-info">{kindLabel(source)}</span>
            {source.archived && (
              <span className="badge badge-secondary">Archived: not offered to chat</span>
            )}
            {latest?.flagged > 0 && (
              <span
                className="badge badge-warning"
                title="Passages that look like instructions to a model are stored but never offered to chat"
              >
                {latest.flagged} flagged
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            className="btn btn-secondary btn-sm touch-target disabled:opacity-50"
            onClick={refresh}
            disabled={!graph || Boolean(busy)}
            aria-label={`Refresh ${source.title}`}
            title="Fetch again and store a new revision if it changed"
          >
            {busy === 'refresh' ? (
              <Spinner size="sm" inline label="Refreshing" />
            ) : (
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm touch-target disabled:opacity-50"
            onClick={archive}
            disabled={Boolean(busy)}
            aria-label={
              source.archived ? `Offer ${source.title} to chat again` : `Archive ${source.title}`
            }
            title={
              source.archived ? 'Offer to chat again' : 'Stop offering to chat (its memories stay)'
            }
          >
            {source.archived ? (
              <ArchiveRestore className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Archive className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm touch-target disabled:opacity-50"
            onClick={() => setOpen(o => !o)}
            aria-expanded={open}
            aria-label={`Revisions of ${source.title}`}
            title="Revisions"
          >
            <History className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm touch-target disabled:opacity-50"
            onClick={remove}
            disabled={!graph || Boolean(busy)}
            aria-label={`Delete ${source.title}`}
            title="Delete the source and its passages"
          >
            {busy === 'delete' ? (
              <Spinner size="sm" inline label="Deleting" />
            ) : (
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
      {latest && (
        <p className="text-sm text-text-secondary">
          {revisionLabel(source, latest)} · {passagesLabel(latest)} · {source.revisionCount}{' '}
          {source.revisionCount === 1 ? 'revision' : 'revisions'}
          {changes && ` · last refresh: ${changes}`}
          {source.lastCheckedAt &&
            source.lastCheckedAt !== latest.retrievedAt &&
            ` · checked ${dayOf(source.lastCheckedAt)}`}
        </p>
      )}
      {latest?.license?.title && (
        <p className="text-xs text-text-tertiary">
          Text under{' '}
          {latest.license.url ? (
            <External href={latest.license.url}>{latest.license.title}</External>
          ) : (
            latest.license.title
          )}
        </p>
      )}
      <RefreshSchedule source={source} status={status} onChanged={onChanged} />
      {open && <RevisionList source={source} />}
    </li>
  );
};

// What chat would be sent for a message (the same selection and sizing as the chat provider), and why a matching
// passage would not be
const SearchTester = ({ disabled }) => {
  const { request } = usePluginApi();
  const [q, setQ] = useState('');
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);

  const search = async e => {
    e.preventDefault();
    if (!q.trim()) return;
    setBusy(true);
    const data = await request(`/search?q=${encodeURIComponent(q.trim())}`, {
      failure: 'Search failed',
    });
    setBusy(false);
    if (data) setAnswer({ sent: data.sent, results: data.results });
  };

  return (
    <section className="card space-y-3" aria-labelledby="knowledge-search-title">
      <h2 id="knowledge-search-title" className="text-lg font-semibold text-text-primary">
        What chat would see
      </h2>
      <form onSubmit={search} className="flex gap-2">
        <label htmlFor="knowledge-search" className="sr-only">
          A message to test
        </label>
        <input
          id="knowledge-search"
          className="form-input flex-1 min-w-0"
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="Type a message"
          maxLength={500}
          data-testid="knowledge-search-input"
        />
        <button
          type="submit"
          className="btn btn-secondary min-h-[44px] disabled:opacity-50"
          disabled={disabled || busy || !q.trim()}
          aria-label="Search"
        >
          {busy ? (
            <Spinner size="sm" inline label="Searching" />
          ) : (
            <Search className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </form>
      {answer && (
        <div className="space-y-1" data-testid="knowledge-sent">
          <h3 className="text-sm font-semibold text-text-primary">
            {answer.sent.text
              ? `Sent to chat (about ${answer.sent.tokens} of ${answer.sent.maxTokens} tokens)`
              : 'Chat would be sent nothing'}
          </h3>
          {answer.sent.text && (
            <pre className="rounded border border-border bg-surface p-2 text-xs text-text-secondary whitespace-pre-wrap break-words max-h-80 overflow-y-auto">
              {answer.sent.text}
            </pre>
          )}
        </div>
      )}
      {answer && answer.results.length === 0 && (
        <p className="text-sm text-text-secondary">No passage matches.</p>
      )}
      {answer && answer.results.length > 0 && (
        <ul className="space-y-2" data-testid="knowledge-search-results">
          {answer.results.map(r => (
            <li key={r.id} className="rounded border border-border p-2 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {r.sent ? (
                  <span className="badge badge-success">
                    {r.shortened ? 'Sent, shortened' : 'Sent to chat'}
                  </span>
                ) : (
                  <span className="badge badge-secondary">{reasonLabel(r.reason)}</span>
                )}
                {r.source && <span className="text-text-secondary">{r.source.title}</span>}
              </div>
              <p className="text-sm text-text-primary whitespace-pre-wrap break-words line-clamp-6">
                {r.text}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

// Reference sources for memory: Wikipedia articles and pages the owner adds, stored as memories with provenance,
// refreshed as new revisions, offered to chat when they match.
export default function KnowledgePage() {
  const { json } = usePluginApi();
  const load = useCallback(
    async signal => {
      const [status, list] = await Promise.all([
        json('/status', { signal }),
        json('/sources', { signal }),
      ]);
      return { status, sources: list.sources };
    },
    [json]
  );
  const { data, error, loading, refetch } = useVisibleRefetch(load);

  const header = (
    <PageHeader
      icon={Library}
      title="Knowledge"
      description="Wikipedia articles and pages your memory keeps, with where and when each came from. Refreshing stores a new revision; nothing is overwritten."
    />
  );
  if (error && !data)
    return (
      <div className="space-y-6">
        {header}
        <LoadError title="Could not load the sources" error={error} onRetry={refetch} />
      </div>
    );
  if (loading && !data)
    return (
      <div className="space-y-6">
        {header}
        <Spinner center label="Loading sources" />
      </div>
    );

  const { status, sources } = data;
  return (
    <div className="space-y-6">
      {header}
      {!status.graph && (
        <div
          className="banner-warning rounded-lg p-4 text-sm"
          role="status"
          data-testid="knowledge-graph-banner"
        >
          <strong>The memory graph is not connected.</strong> Sources are stored as memories, so
          adding and refreshing wait until Neo4j runs (see Memories). Chat is offered nothing from
          them meanwhile.
        </div>
      )}
      <AddSource disabled={!status.graph} onAdded={refetch} />
      <section className="space-y-3" aria-labelledby="knowledge-sources-title">
        <h2 id="knowledge-sources-title" className="text-lg font-semibold text-text-primary">
          Sources{' '}
          {sources.length > 0 && <span className="text-text-secondary">({sources.length})</span>}
        </h2>
        {sources.length === 0 ? (
          <EmptyState
            icon={Library}
            title="No sources yet"
            hint={`Add a Wikipedia article or a documentation page. Its passages become memories in the ${status.scope} scope, and chat is offered the ones that match a message.`}
          />
        ) : (
          <ul className="space-y-3">
            {sources.map(source => (
              <SourceCard key={source.id} source={source} status={status} onChanged={refetch} />
            ))}
          </ul>
        )}
      </section>
      {sources.length > 0 && <SearchTester disabled={!status.graph} />}
    </div>
  );
}
