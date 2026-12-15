import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  GitCommitVertical,
  GitMerge,
  History,
  MessageSquare,
  Network,
  RefreshCw,
  Upload,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { CustomSelect, EmptyState, LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import { categoryColor } from './categoryColors';
import RecordHistory from './RecordHistory';
import { shortAuthor } from './recordState.js';
import {
  EVENT_KINDS,
  bucketAtX,
  eventsInBucket,
  runningTotals,
  timelineCategories,
  timelineColumns,
} from '../../lib/memoryGraph.js';

const UNITS = [
  { value: 'auto', label: 'Auto' },
  { value: 'day', label: 'Days' },
  { value: 'week', label: 'Weeks' },
  { value: 'month', label: 'Months' },
  { value: 'year', label: 'Years' },
];

// What each change on the record means, in the owner's words
const EVENT_INFO = {
  publish: { icon: Upload, label: 'Published', className: 'text-primary' },
  patch: { icon: GitCommitVertical, label: 'Patched', className: 'text-info' },
  withdraw: { icon: XCircle, label: 'Withdrawn', className: 'text-warning' },
  note: { icon: MessageSquare, label: 'Note', className: 'text-text-secondary' },
  merge: { icon: GitMerge, label: 'Merged', className: 'text-success' },
};

const CHART_WIDTH = 1000;
const CHART_HEIGHT = 220;
const MARKER_ROW = 18;

const formatBucket = (bucket, unit) => {
  if (!bucket) return '';
  const start = new Date(`${bucket.start}T00:00:00Z`);
  const options = { timeZone: 'UTC' };
  if (unit === 'year') return String(start.getUTCFullYear());
  if (unit === 'month')
    return start.toLocaleDateString(undefined, { ...options, month: 'long', year: 'numeric' });
  const day = start.toLocaleDateString(undefined, {
    ...options,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return unit === 'week' ? `Week of ${day}` : day;
};

const eventText = event => {
  const info = EVENT_INFO[event.kind];
  if (event.kind === 'patch') {
    return event.status === 'current'
      ? 'Patched: now the current version'
      : 'Patched: since superseded';
  }
  if (event.kind === 'publish') {
    return event.status === 'current'
      ? 'Published: still the current version'
      : 'Published: since superseded';
  }
  if (event.kind === 'merge')
    return `Merged ${event.merged} duplicate${event.merged === 1 ? '' : 's'} into it`;
  if (event.kind === 'withdraw') return event.imported ? 'Withdrawn by its author' : 'Withdrawn';
  if (event.kind === 'note' && event.author) {
    return event.byAuthor ? 'Note by its author' : `Note by ${shortAuthor(event.author)}`;
  }
  return info?.label || event.kind;
};

function EventRow({ event, onHistory }) {
  const info = EVENT_INFO[event.kind] || EVENT_INFO.note;
  const Icon = info.icon;
  return (
    <li className="flex items-start gap-3 py-2 border-b border-border last:border-b-0">
      <Icon size={16} className={`mt-0.5 shrink-0 ${info.className}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-text-primary">
          {eventText(event)}
          {event.status === 'superseded' && (
            <span className="ml-2 text-xs px-1.5 py-0.5 rounded bg-border text-text-tertiary">
              superseded
            </span>
          )}
        </p>
        <p className="text-xs text-text-secondary break-words">{event.preview}</p>
        <p className="text-xs text-text-tertiary">
          {new Date(event.at).toLocaleString()} · {event.category}
        </p>
      </div>
      {event.root && (
        <button
          type="button"
          onClick={() => onHistory(event.root)}
          className="btn btn-secondary text-xs min-h-[44px] px-3 shrink-0 flex items-center gap-1"
        >
          <History size={14} aria-hidden="true" />
          History
        </button>
      )}
    </li>
  );
}

/**
 * How the memory graph grew and changed: memories created per day, week, month or year, stacked by category, a
 * running total, and the record changes (publish, patch, withdraw, note) and merges on each bucket. Select a
 * bucket to list its memories and changes; zoom into it for a finer scale.
 */
function MemoryTimeline({ onOpenInGraph }) {
  const [unit, setUnit] = useState('auto');
  const [range, setRange] = useState(null); // { from, to } while zoomed in
  const [zoomStack, setZoomStack] = useState([]);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [bucketMemories, setBucketMemories] = useState(null);
  const [historyRoot, setHistoryRoot] = useState(null);
  const chart = useRef(null);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ bucket: unit });
    if (range?.from) params.set('from', range.from);
    if (range?.to) params.set('to', range.to);
    const answer = await apiJson(`/api/memories/graph/timeline?${params}`).catch(err => {
      setError(err);
      return null;
    });
    if (answer) {
      setError(null);
      setData(answer);
      setSelected(answer.buckets.length ? answer.buckets.length - 1 : null);
    }
    setLoading(false);
  }, [unit, range]);

  useEffect(() => {
    load();
  }, [load]);

  const buckets = useMemo(() => data?.buckets ?? [], [data]);
  const order = useMemo(() => timelineCategories(buckets), [buckets]);
  const geometry = useMemo(
    () => timelineColumns(buckets, { width: CHART_WIDTH, height: CHART_HEIGHT, order }),
    [buckets, order]
  );
  const totals = useMemo(() => runningTotals(buckets, data?.before ?? 0), [buckets, data]);
  const bucket = selected !== null ? buckets[selected] : null;

  // The memories of the selected bucket, newest first (one page)
  useEffect(() => {
    if (!bucket) {
      setBucketMemories(null);
      return undefined;
    }
    let live = true;
    setBucketMemories({ loading: true });
    // The last bucket of year 9999 has no end
    const params = new URLSearchParams({ from: bucket.start, limit: '20' });
    if (bucket.end) params.set('to', bucket.end);
    apiJson(`/api/memories?${params}`).then(
      answer => live && setBucketMemories({ memories: answer.memories, total: answer.total }),
      err => live && setBucketMemories({ error: err })
    );
    return () => {
      live = false;
    };
  }, [bucket]);

  const zoomIn = () => {
    if (!bucket) return;
    setZoomStack(stack => [...stack, { range, unit }]);
    setRange({ from: bucket.start, to: bucket.end });
    setUnit('auto');
  };
  const zoomOut = () => {
    const previous = zoomStack.at(-1);
    setZoomStack(stack => stack.slice(0, -1));
    setRange(previous?.range ?? null);
    setUnit(previous?.unit ?? 'auto');
  };

  const pick = event => {
    const svg = chart.current;
    if (!svg || !buckets.length) return;
    const box = svg.getBoundingClientRect();
    setSelected(bucketAtX(event.clientX - box.left, box.width, buckets.length));
  };
  const onKeyDown = event => {
    if (!buckets.length) return;
    if (event.key === 'ArrowLeft') setSelected(i => Math.max(0, (i ?? 0) - 1));
    else if (event.key === 'ArrowRight')
      setSelected(i => Math.min(buckets.length - 1, (i ?? 0) + 1));
    else if (event.key === 'Home') setSelected(0);
    else if (event.key === 'End') setSelected(buckets.length - 1);
    else return;
    event.preventDefault();
  };

  if (error && !data) {
    return (
      <div className="card">
        <LoadError title="Could not load the memory timeline" error={error} onRetry={load} />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="card text-center py-16">
        <Spinner size={32} className="mb-4" />
        <p className="text-text-secondary">Loading the timeline...</p>
      </div>
    );
  }

  const bucketEvents = eventsInBucket(data.events, bucket);
  const eventCounts = bucket ? EVENT_KINDS.filter(kind => bucket.events?.[kind]) : [];
  // The running total from where the range starts to where it ends, so a zoomed span still shows its growth
  const lineBase = data.before ?? 0;
  const lineSpan = Math.max(1, (totals.at(-1) ?? lineBase) - lineBase);
  const totalLine = totals
    .map(
      (t, i) =>
        `${(i + 0.5) * geometry.columnWidth},${CHART_HEIGHT - ((t - lineBase) / lineSpan) * CHART_HEIGHT}`
    )
    .join(' ');

  return (
    <div className="space-y-4" data-testid="memory-timeline">
      <div className="card space-y-3">
        <div className="flex flex-wrap items-center gap-2 justify-between">
          <div>
            <h3 className="font-medium text-text-primary">Memory evolution</h3>
            <p className="text-xs text-text-tertiary">
              {data.total.toLocaleString()} memories
              {range ? ` from ${range.from}${range.to ? ` to ${range.to}` : ''}` : ''}, by{' '}
              {data.bucket}; the line is the running total. Markers below the bars count publishes,
              patches (each supersedes the version before), withdrawals, notes and merges.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-32">
              <CustomSelect label="Scale" options={UNITS} value={unit} onChange={setUnit} />
            </div>
            <button
              type="button"
              onClick={zoomIn}
              disabled={!bucket || data.bucket === 'day'}
              className="btn btn-secondary min-h-[44px] px-3 flex items-center gap-1"
              title="Zoom into the selected bucket"
            >
              <ZoomIn size={16} aria-hidden="true" />
              <span className="hidden sm:inline">Zoom in</span>
            </button>
            <button
              type="button"
              onClick={zoomOut}
              disabled={!range}
              className="btn btn-secondary min-h-[44px] px-3 flex items-center gap-1"
            >
              <ZoomOut size={16} aria-hidden="true" />
              <span className="hidden sm:inline">Zoom out</span>
            </button>
            <button
              type="button"
              onClick={load}
              className="btn btn-secondary min-h-[44px] px-3"
              aria-label="Refresh"
              title="Refresh"
            >
              {loading ? <Spinner size={16} inline /> : <RefreshCw size={16} />}
            </button>
          </div>
        </div>
        {error && (
          <p className="text-xs text-warning">
            Showing the last timeline; the latest refresh failed: {error.message}
          </p>
        )}
        {data.clipped && (
          <p className="text-xs text-warning">
            Some memories are dated so long ago that only the newest {buckets.length} years are
            drawn.
          </p>
        )}

        {buckets.length === 0 ? (
          <EmptyState
            title={range ? 'No memories in this range' : 'No memories yet'}
            hint={
              range
                ? 'Zoom out to see the rest of the timeline.'
                : 'Memories appear here as they are created in chat or on the Memories tab.'
            }
          />
        ) : (
          <>
            <svg
              ref={chart}
              viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT + MARKER_ROW}`}
              preserveAspectRatio="none"
              className="w-full h-56 sm:h-64 cursor-pointer touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
              role="slider"
              tabIndex={0}
              aria-label="Timeline: arrow keys move between buckets"
              aria-valuemin={0}
              aria-valuemax={buckets.length - 1}
              aria-valuenow={selected ?? 0}
              aria-valuetext={
                bucket ? `${formatBucket(bucket, data.bucket)}: ${bucket.total} memories` : ''
              }
              onClick={pick}
              onKeyDown={onKeyDown}
              data-testid="timeline-chart"
            >
              {bucket && (
                <rect
                  x={selected * geometry.columnWidth}
                  y={0}
                  width={geometry.columnWidth}
                  height={CHART_HEIGHT + MARKER_ROW}
                  style={{ fill: 'var(--color-primary)', opacity: 0.12 }}
                />
              )}
              {geometry.columns.map((column, i) =>
                column.segments.map(segment => (
                  <rect
                    key={`${i}-${segment.category}`}
                    x={column.x + geometry.columnWidth * 0.1}
                    y={segment.y}
                    width={Math.max(geometry.columnWidth * 0.8, 0.5)}
                    height={segment.height}
                    style={{ fill: categoryColor(segment.category) }}
                  />
                ))
              )}
              <polyline
                points={totalLine}
                fill="none"
                vectorEffect="non-scaling-stroke"
                style={{ stroke: 'var(--color-text-primary)', strokeWidth: 1.5, opacity: 0.7 }}
              />
              {buckets.map((b, i) => {
                const count = EVENT_KINDS.reduce((sum, kind) => sum + (b.events?.[kind] || 0), 0);
                if (!count) return null;
                const radius = Math.min(MARKER_ROW / 2 - 2, 3 + Math.log2(count + 1));
                return (
                  <ellipse
                    key={`event-${b.start}`}
                    cx={(i + 0.5) * geometry.columnWidth}
                    cy={CHART_HEIGHT + MARKER_ROW / 2}
                    rx={Math.min(radius, geometry.columnWidth / 2 + 1)}
                    ry={radius}
                    style={{
                      fill: b.events.withdraw ? 'var(--color-warning)' : 'var(--color-info)',
                    }}
                  />
                );
              })}
            </svg>
            <div className="flex items-center justify-between text-xs text-text-tertiary">
              <span>{formatBucket(buckets[0], data.bucket)}</span>
              <span>{formatBucket(buckets.at(-1), data.bucket)}</span>
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {order.map(category => (
                <span
                  key={category}
                  className="flex items-center gap-1 text-xs text-text-secondary"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-sm"
                    style={{ backgroundColor: categoryColor(category) }}
                    aria-hidden="true"
                  />
                  {category}
                </span>
              ))}
            </div>
          </>
        )}
      </div>

      {bucket && (
        <div className="card space-y-3" data-testid="timeline-bucket">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              className="btn btn-secondary min-h-[44px] px-3"
              onClick={() => setSelected(i => Math.max(0, i - 1))}
              disabled={selected === 0}
              aria-label="Previous bucket"
            >
              <ChevronLeft size={16} />
            </button>
            <div className="text-center min-w-0">
              <p className="font-medium text-text-primary">{formatBucket(bucket, data.bucket)}</p>
              <p className="text-xs text-text-tertiary">
                {bucket.total} new · {totals[selected].toLocaleString()} in all by its end
                {eventCounts.length > 0 &&
                  ` · ${eventCounts.map(kind => `${bucket.events[kind]} ${EVENT_INFO[kind].label.toLowerCase()}`).join(', ')}`}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary min-h-[44px] px-3"
              onClick={() => setSelected(i => Math.min(buckets.length - 1, i + 1))}
              disabled={selected === buckets.length - 1}
              aria-label="Next bucket"
            >
              <ChevronRight size={16} />
            </button>
          </div>

          {onOpenInGraph && bucket.total > 0 && (
            <button
              type="button"
              className="btn btn-secondary w-full sm:w-auto min-h-[44px] flex items-center justify-center gap-2"
              onClick={() => onOpenInGraph({ category: null, from: bucket.start, to: bucket.end })}
            >
              <Network size={16} aria-hidden="true" /> Open these {bucket.total.toLocaleString()}{' '}
              memories in the graph
            </button>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="min-w-0">
              <h4 className="text-sm font-medium text-text-primary mb-2">Created</h4>
              {bucketMemories?.loading && <Spinner size={20} />}
              {bucketMemories?.error && (
                <LoadError
                  compact
                  title="Could not list these memories"
                  error={bucketMemories.error}
                />
              )}
              {bucketMemories?.memories && bucketMemories.memories.length === 0 && (
                <p className="text-sm text-text-tertiary">No memories were created in this span.</p>
              )}
              {bucketMemories?.memories?.length > 0 && (
                <ul className="space-y-2">
                  {bucketMemories.memories.map(memory => (
                    <li
                      key={memory.id}
                      className="text-sm p-2 rounded border border-border bg-background"
                    >
                      <span
                        className="text-xs px-1.5 py-0.5 rounded mr-2"
                        style={{ color: categoryColor(memory.category) }}
                      >
                        {memory.category}
                      </span>
                      <span className="text-text-secondary break-words">
                        {(memory.content?.text || '').slice(0, 160)}
                      </span>
                    </li>
                  ))}
                  {bucketMemories.total > bucketMemories.memories.length && (
                    <li className="text-xs text-text-tertiary">
                      and {bucketMemories.total - bucketMemories.memories.length} more
                    </li>
                  )}
                </ul>
              )}
            </div>
            <div className="min-w-0">
              <h4 className="text-sm font-medium text-text-primary mb-2">Changes</h4>
              {bucketEvents.length === 0 ? (
                <p className="text-sm text-text-tertiary">
                  {eventCounts.length
                    ? 'These changes are older than the newest ones listed; zoom in to see them.'
                    : 'Nothing was published, patched, withdrawn or merged in this span.'}
                </p>
              ) : (
                <ul>
                  {bucketEvents.map(event => (
                    <EventRow
                      key={`${event.kind}-${event.cid || event.memoryId}-${event.at}`}
                      event={event}
                      onHistory={setHistoryRoot}
                    />
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {data.events.length > 0 && (
        <div className="card">
          <h3 className="font-medium text-text-primary mb-1">Latest changes</h3>
          <p className="text-xs text-text-tertiary mb-2">
            {data.eventsTotal > data.events.length
              ? `The newest ${data.events.length} of ${data.eventsTotal}. `
              : ''}
            Records are dated when they reached this server; nothing here is ever deleted, a patch
            only supersedes the version before it.
          </p>
          <ul>
            {data.events.slice(0, 20).map(event => (
              <EventRow
                key={`${event.kind}-${event.cid || event.memoryId}-${event.at}`}
                event={event}
                onHistory={setHistoryRoot}
              />
            ))}
          </ul>
        </div>
      )}

      {historyRoot && (
        <RecordHistory
          root={historyRoot}
          open
          onClose={() => setHistoryRoot(null)}
          onChanged={load}
        />
      )}
    </div>
  );
}

export default MemoryTimeline;
