import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, FolderOpen, Layers, RefreshCw } from 'lucide-react';
import { CustomSelect, EmptyState, LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import { useThemeColors } from '../../hooks/useThemeColors';
import { categoryColorKey } from './categoryColors';
import MemoryGraph3D from './MemoryGraph3D';
import {
  groupLabel,
  indexGraph,
  mixColors,
  nodeColorSpec,
  overviewGraph,
  timeRange,
} from '../../lib/memoryGraph.js';

const BY_OPTIONS = [
  { value: 'category', label: 'By category' },
  { value: 'period', label: 'By period' },
];

const dateOf = value => (value ? String(value).slice(0, 10) : '');

/**
 * The level of detail above the explorer: every memory grouped by category or by period (month, or year when there
 * are many), drawn as one sphere per group sized by its memories, with the relationships between groups as edges.
 * Opening a group loads its memories (the newest `limit` of them) into the explorer.
 */
function MemoryOverview({ by, onBy, limit, onOpen, onBack }) {
  const colors = useThemeColors();
  const [state, setState] = useState({ data: null, error: null, loading: true, loads: 0 });
  const [selected, setSelected] = useState(null);
  const [focus, setFocus] = useState({ index: null, nonce: 0 });
  const [settling, setSettling] = useState(false);

  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    setState(previous => ({ ...previous, loading: true }));
    const answer = await apiJson(`/api/memories/graph/overview?by=${by}`).then(
      data => ({ data, error: null }),
      error => ({ data: null, error })
    );
    // A newer request (another grouping, a refresh) answers instead
    if (request !== latest.current) return;
    setSelected(null);
    setFocus(f => ({ index: null, nonce: f.nonce }));
    setState(previous => ({
      data: answer.data ?? previous.data,
      error: answer.error,
      loading: false,
      loads: previous.loads + (answer.data ? 1 : 0),
    }));
  }, [by]);

  useEffect(() => {
    load();
  }, [load]);

  const data = state.data?.by === by ? state.data : null;
  const shape = useMemo(() => (data ? overviewGraph(data) : null), [data]);
  const graph = useMemo(() => (shape ? indexGraph(shape) : null), [shape]);
  const mask = useMemo(() => (graph ? new Uint8Array(graph.nodes.length).fill(1) : null), [graph]);
  const range = useMemo(() => (graph ? timeRange(graph.nodes) : null), [graph]);
  const colorOf = useMemo(() => {
    const mode = by === 'period' ? 'age' : 'category';
    const context = { categoryKeyOf: categoryColorKey, range };
    return node => {
      const spec = nodeColorSpec(node, mode, context);
      return spec.from ? mixColors(colors[spec.from], colors[spec.to], spec.t) : colors[spec.key];
    };
  }, [by, range, colors]);
  const highlight = useMemo(
    () => (graph && selected !== null ? new Set([selected, ...graph.neighbors[selected]]) : null),
    [graph, selected]
  );

  const select = index => {
    setSelected(index);
    if (index !== null) setFocus(f => ({ index, nonce: f.nonce + 1 }));
  };

  const group = data && selected !== null ? data.groups[selected] : null;
  // The groups a selected one links to most
  const strongest = useMemo(() => {
    if (!group) return [];
    return data.links
      .filter(l => l.source === group.id || l.target === group.id)
      .slice(0, 5)
      .map(l => ({ id: l.source === group.id ? l.target : l.source, count: l.count }));
  }, [data, group]);
  const indexOf = id => graph.indexById.get(id);

  const openLabel = g =>
    g.count > limit
      ? `Open its newest ${limit.toLocaleString()} of ${g.count.toLocaleString()}`
      : `Open its ${g.count.toLocaleString()} memories`;

  const open = g => onOpen({ ...g.scope });

  const body = () => {
    if (state.error && !data) {
      return (
        <div className="card">
          <LoadError title="Could not load the overview" error={state.error} onRetry={load} />
        </div>
      );
    }
    if (!data) {
      return (
        <div className="card text-center py-16">
          <Spinner size={32} className="mb-4" />
          <p className="text-text-secondary">Grouping every memory...</p>
        </div>
      );
    }
    if (!data.groups.length) {
      return (
        <div className="card">
          <EmptyState
            icon={Layers}
            title="No memories yet"
            hint="Memories appear here as chats and the Memories tab create them."
          />
        </div>
      );
    }
    const largest = Math.max(...data.groups.map(g => g.count));
    return (
      <div className="grid lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-4">
          <div
            data-testid="overview-graph"
            className="rounded-lg border border-border bg-background overflow-hidden relative h-[60vh] min-h-[320px] lg:h-[600px]"
          >
            <MemoryGraph3D
              key={`${by}:${state.loads}`}
              graph={graph}
              grouping={shape.grouping}
              mask={mask}
              colorOf={colorOf}
              colors={colors}
              highlight={highlight}
              pathSegments={[]}
              selected={selected}
              onSelect={select}
              focus={focus.index}
              focusNonce={focus.nonce}
              onSettling={setSettling}
            />
            <div className="absolute top-2 left-2 text-xs text-text-tertiary bg-background/70 rounded px-2 py-1 pointer-events-none">
              {data.groups.length.toLocaleString()} groups · {data.total.toLocaleString()} memories
              {settling ? ' · arranging…' : ''}
            </div>
          </div>
          {data.undated > 0 && (
            <p className="text-xs text-text-tertiary">
              {data.undated.toLocaleString()} memories have no readable date (missing, or stored in
              a form this cannot read) and are in no period.
            </p>
          )}
          {data.others.groups > 0 && (
            <p className="text-xs text-text-tertiary">
              {data.others.groups.toLocaleString()} more categories (
              {data.others.memories.toLocaleString()} memories: the smallest, or names over 1,000
              characters) are left out of the overview; the Clusters tab lists every category.
            </p>
          )}
        </div>

        <div className="space-y-4">
          {group ? (
            <div className="card space-y-3" data-testid="overview-selected">
              <div>
                <h3 className="text-text-primary font-medium break-words">
                  {groupLabel(data.by, group)}
                </h3>
                <p className="text-xs text-text-tertiary">
                  {group.count.toLocaleString()} memories · {dateOf(group.first)} to{' '}
                  {dateOf(group.last)}
                  {group.internal > 0 &&
                    ` · ${group.internal.toLocaleString()} relationships within`}
                </p>
              </div>
              {strongest.length > 0 && (
                <div>
                  <p className="text-xs text-text-secondary mb-1">Most related</p>
                  <ul className="space-y-1">
                    {strongest.map(link => (
                      <li key={link.id}>
                        <button
                          type="button"
                          className="w-full flex items-center justify-between gap-2 text-sm text-left min-h-[44px] px-2 rounded hover:bg-border/40"
                          onClick={() => select(indexOf(link.id))}
                        >
                          <span className="truncate text-text-primary">
                            {groupLabel(data.by, data.groups[indexOf(link.id)])}
                          </span>
                          <span className="text-xs text-text-tertiary shrink-0">
                            {link.count.toLocaleString()} links
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <button
                type="button"
                className="btn btn-primary w-full min-h-[44px] flex items-center justify-center gap-2"
                onClick={() => open(group)}
              >
                <FolderOpen size={16} aria-hidden="true" /> {openLabel(group)}
              </button>
            </div>
          ) : (
            <p className="card text-sm text-text-secondary">
              Select a group to see how it relates to the others, then open its memories in the
              graph.
            </p>
          )}

          <div className="card p-0 overflow-hidden">
            <ul
              className="max-h-[420px] overflow-y-auto divide-y divide-border"
              aria-label="Groups"
            >
              {data.groups.map((g, i) => (
                <li key={g.id} className="flex items-center gap-2 px-3">
                  <button
                    type="button"
                    className={`flex-1 min-w-0 text-left min-h-[44px] py-2 ${i === selected ? 'text-primary' : 'text-text-primary'}`}
                    aria-pressed={i === selected}
                    onClick={() => select(i)}
                  >
                    <span className="flex items-center justify-between gap-2 text-sm">
                      <span className="truncate">{groupLabel(data.by, g)}</span>
                      <span className="text-xs text-text-tertiary shrink-0">
                        {g.count.toLocaleString()}
                      </span>
                    </span>
                    <span className="block h-1 mt-1 rounded bg-border overflow-hidden">
                      <span
                        className="block h-full bg-primary/60"
                        style={{ width: `${(g.count / largest) * 100}%` }}
                      />
                    </span>
                  </button>
                  <button
                    type="button"
                    className="touch-target text-text-tertiary hover:text-primary"
                    aria-label={`Open ${groupLabel(data.by, g)} in the graph`}
                    title={openLabel(g)}
                    onClick={() => open(g)}
                  >
                    <FolderOpen size={16} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4" data-testid="memory-overview">
      <div className="card flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-secondary min-h-[44px] flex items-center gap-2"
          onClick={onBack}
        >
          <ArrowLeft size={16} aria-hidden="true" /> Back to the graph
        </button>
        <p className="flex-1 min-w-[12rem] text-sm text-text-secondary">
          Every memory, grouped. Each sphere is a group, sized by how many memories it holds; lines
          are relationships between groups.
        </p>
        <div className="w-44">
          <CustomSelect label="Group" options={BY_OPTIONS} value={by} onChange={onBy} />
        </div>
        <button
          type="button"
          className="touch-target text-text-tertiary hover:text-primary"
          onClick={load}
          aria-label="Refresh the overview"
          disabled={state.loading}
        >
          {state.loading ? <Spinner size={16} inline /> : <RefreshCw size={16} />}
        </button>
      </div>
      {body()}
    </div>
  );
}

export default MemoryOverview;
