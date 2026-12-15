import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Boxes,
  CalendarClock,
  Crosshair,
  Info,
  Layers,
  Network,
  Pause,
  Play,
  Route,
  Search,
  Tag,
  Users,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { categoryColor, categoryColorKey, categoryTint } from './categoryColors';
import { useThemeColors } from '../../hooks/useThemeColors';
import { useSessionState } from '../../hooks/useSessionState';
import { CustomSelect, LoadError, Spinner, Tabs } from '../ui';
import { apiJson } from '../../utils/api';
import MemoryGraph3D from './MemoryGraph3D';
import MemoryPathPanel from './MemoryPathPanel';
import MemoryTimeline from './MemoryTimeline';
import MemoryClusters from './MemoryClusters';
import MemoryOverview from './MemoryOverview';
import {
  EDGE,
  edgeColorKey,
  edgeMask,
  indexGraph,
  linkedTo,
  listedNodes,
  isGraphScoped,
  layoutGroups,
  mixColors,
  nodeColorSpec,
  pathInGraph,
  graphScopeLabel,
  graphScopeParams,
  timeRange,
  visibilityMask,
} from '../../lib/memoryGraph.js';

const VIEWS = [
  { id: 'graph', label: 'Graph', icon: Network, testId: 'viz-view-graph' },
  { id: 'timeline', label: 'Timeline', icon: CalendarClock, testId: 'viz-view-timeline' },
  { id: 'clusters', label: 'Clusters', icon: Boxes, testId: 'viz-view-clusters' },
];

const GROUP_OPTIONS = [
  { value: 'none', label: 'Free' },
  { value: 'category', label: 'By category' },
  { value: 'topic', label: 'By topic' },
];
const COLOR_OPTIONS = [
  { value: 'category', label: 'Category' },
  { value: 'topic', label: 'Topic' },
  { value: 'age', label: 'Age' },
];
const SIZE_OPTIONS = [
  { value: 2000, label: 'Newest 2,000' },
  { value: 5000, label: 'Newest 5,000' },
];
const PLAY_MS = 12000;
const DAY_MS = 86400000;

const shortLabel = text => (text.length > 60 ? `${text.slice(0, 60)}…` : text);

// Topic clusters over the memories the graph holds (`limit` of the scope, `scopeQuery` its query string), fetched once
// when first needed and kept while the tab is open
function useClusters(k, limit, scopeQuery) {
  const [state, setState] = useState({ data: null, error: null, loading: false });
  const wanted = useRef(false);
  const load = useCallback(async () => {
    wanted.current = true;
    setState(previous => ({ ...previous, loading: true }));
    const params = new URLSearchParams(scopeQuery);
    params.set('k', String(k));
    params.set('limit', String(limit));
    const answer = await apiJson(`/api/memories/graph/clusters?${params}`).then(
      data => ({ data, error: null }),
      error => ({ error })
    );
    setState(previous => ({
      data: answer.data ?? previous.data,
      error: answer.error,
      loading: false,
    }));
  }, [k, limit, scopeQuery]);
  // A new k, graph size or scope recomputes only once topics were asked for
  useEffect(() => {
    if (wanted.current) load();
  }, [load]);
  const ensure = useCallback(() => {
    if (!wanted.current) load();
  }, [load]);
  return { ...state, reload: load, ensure };
}

function Toggle({ pressed, onClick, children, label }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      aria-label={label}
      className={`flex items-center gap-2 px-3 min-h-[44px] rounded text-sm border transition-colors ${pressed ? 'border-primary text-primary bg-primary/10' : 'border-border text-text-secondary hover:bg-border/40'}`}
    >
      {children}
    </button>
  );
}

// What the edge colors mean, in the theme's colors
const EDGE_LEGEND = [
  [EDGE.relates, 'related'],
  [EDGE.typed, 'supports / elaborates'],
  [EDGE.supersedes, 'supersedes (fades toward the older)'],
  [EDGE.contradicts, 'contradicts'],
  [EDGE.mentions, 'mentions a user'],
  [EDGE.entity, 'names an entity'],
];

function EdgeLegend({ colors }) {
  return (
    <ul
      className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-tertiary"
      aria-label="Line colors"
    >
      {EDGE_LEGEND.map(([code, label]) => (
        <li key={code} className="flex items-center gap-1">
          <span
            className="inline-block w-4 h-0.5"
            style={{ backgroundColor: colors[edgeColorKey(code)] }}
            aria-hidden="true"
          />
          {label}
        </li>
      ))}
    </ul>
  );
}

function SelectedDetails({
  node,
  neighbors,
  onClose,
  onPathFrom,
  onPathTo,
  onFocus,
  entityFocused,
  onEntityFocus,
}) {
  if (node.type === 'entity') {
    return (
      <div className="card space-y-2 text-sm" data-testid="graph-selected">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-lg font-bold text-text-primary">{node.name}</h3>
            <p className="text-xs text-text-tertiary">{node.entityKind}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="touch-target text-text-tertiary hover:text-text-primary"
            aria-label="Close details"
          >
            <X size={18} />
          </button>
        </div>
        <p className="text-text-secondary">Named by {neighbors} memories in the graph.</p>
        <button
          type="button"
          className="btn btn-secondary text-sm min-h-[44px] flex items-center gap-1"
          onClick={onEntityFocus}
          aria-pressed={entityFocused}
          data-testid="graph-entity-focus"
        >
          <Tag size={14} aria-hidden="true" />
          {entityFocused ? 'Show the whole graph' : 'Show only the memories that name it'}
        </button>
      </div>
    );
  }
  if (node.type === 'user') {
    return (
      <div className="card" data-testid="graph-selected">
        <div className="flex items-start justify-between mb-2">
          <h3 className="text-lg font-bold text-text-primary">@{node.username}</h3>
          <button
            type="button"
            onClick={onClose}
            className="touch-target text-text-tertiary hover:text-text-primary"
            aria-label="Close details"
          >
            <X size={18} />
          </button>
        </div>
        <p className="text-sm text-text-secondary">
          Mentioned by {neighbors} memories in the graph.
        </p>
      </div>
    );
  }
  return (
    <div className="card space-y-2 text-sm" data-testid="graph-selected">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="px-2 py-1 rounded text-xs"
            style={{
              backgroundColor: categoryTint(node.category),
              color: categoryColor(node.category),
            }}
          >
            {node.category}
          </span>
          <span className="text-xs text-text-tertiary">
            stage {node.stage} · importance {Number(node.importance ?? 0.5).toFixed(2)} ·{' '}
            {new Date(node.timestamp).toLocaleDateString()}
          </span>
          {node.recorded && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-primary/10 text-primary">
              {node.source === 'record' ? 'imported record' : 'published'}
            </span>
          )}
          {node.withdrawn && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-warning/10 text-warning">
              withdrawn
            </span>
          )}
          {node.superseded && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-warning/10 text-warning">
              superseded
            </span>
          )}
          {node.merged > 0 && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-success/10 text-success">
              {node.merged} merged in
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="touch-target text-text-tertiary hover:text-text-primary"
          aria-label="Close details"
        >
          <X size={18} />
        </button>
      </div>
      <p className="text-text-secondary break-words">{node.contentPreview}</p>
      {node.tags?.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {node.tags.map(tag => (
            <span key={tag} className="px-2 py-0.5 text-xs rounded bg-primary/10 text-primary">
              #{tag}
            </span>
          ))}
        </div>
      )}
      <p className="text-xs text-text-tertiary">{neighbors} connections in the graph</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-secondary text-sm min-h-[44px] flex items-center gap-1"
          onClick={onFocus}
        >
          <Crosshair size={14} aria-hidden="true" /> Focus
        </button>
        <button
          type="button"
          className="btn btn-secondary text-sm min-h-[44px] flex items-center gap-1"
          onClick={onPathFrom}
          data-testid="path-from-here"
        >
          <Route size={14} aria-hidden="true" /> Path from here
        </button>
        <button
          type="button"
          className="btn btn-secondary text-sm min-h-[44px] flex items-center gap-1"
          onClick={onPathTo}
          data-testid="path-to-here"
        >
          <Route size={14} aria-hidden="true" /> Path to here
        </button>
      </div>
    </div>
  );
}

// A side panel listing graph nodes (users or entities), most linked first; choosing one calls onPick with its index.
// `icon` is a rendered icon element
function NodeListPanel({
  title,
  icon,
  testId,
  empty,
  graph,
  indices,
  mask,
  activeId,
  showRevoked,
  onPick,
  onClose,
}) {
  // Live links first; revoked ones are counted apart (the panel lists a node reached only by those while they show)
  const rows = useMemo(
    () =>
      indices
        .map(i => ({
          i,
          node: graph.nodes[i],
          links: graph.neighbors[i].length,
          revoked: graph.revokedNeighbors[i].length,
        }))
        .sort((a, b) => b.links - a.links || b.revoked - a.revoked),
    [graph, indices]
  );
  return (
    <div className="card p-0 overflow-hidden" data-testid={testId}>
      <div className="flex items-center justify-between p-3 border-b border-border">
        <div className="flex items-center gap-2">
          {icon}
          <h3 className="font-bold text-text-primary">{title}</h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="touch-target text-text-tertiary hover:text-text-primary"
          aria-label={`Close ${title.toLowerCase()}`}
        >
          <X size={18} />
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="p-3 text-sm text-text-tertiary">{empty}</p>
      ) : (
        <ul className="max-h-96 overflow-y-auto">
          {rows.map(({ i, node, links, revoked }) => (
            <li key={node.id}>
              <button
                type="button"
                onClick={() => onPick(i)}
                aria-pressed={activeId === undefined ? undefined : activeId === node.id}
                className={`w-full min-h-[44px] text-left px-3 py-2 border-b border-border hover:bg-border/30 flex items-center justify-between gap-2 ${activeId === node.id ? 'text-primary' : 'text-text-primary'}`}
                style={{ opacity: mask[i] ? 1 : 0.5 }}
              >
                <span className="text-sm truncate">
                  {node.type === 'user' ? (
                    `@${node.username}`
                  ) : (
                    <>
                      {node.name}{' '}
                      <span className="text-xs text-text-tertiary">{node.entityKind}</span>
                    </>
                  )}
                </span>
                <span className="text-xs text-text-tertiary shrink-0">
                  {node.type === 'user'
                    ? `${links} mention${links === 1 ? '' : 's'}`
                    : `${links} memor${links === 1 ? 'y' : 'ies'}`}
                  {showRevoked && revoked > 0 && ` · ${revoked} revoked`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function GraphExplorer({
  graphData,
  limit,
  onLimit,
  clusters,
  focusRequest,
  onOverview,
  onAllMemories,
}) {
  const colors = useThemeColors();
  const graph = useMemo(() => indexGraph(graphData), [graphData]);
  const range = useMemo(() => timeRange(graph.nodes), [graph]);
  const [groupMode, setGroupMode] = useSessionState('memories:graph:group', 'none');
  const [colorMode, setColorMode] = useSessionState('memories:graph:color', 'category');
  const [hiddenCategories, setHiddenCategories] = useState({});
  const [showUsers, setShowUsers] = useState(true);
  const [showEntities, setShowEntities] = useState(true);
  const [showRevoked, setShowRevoked] = useState(false);
  const [entityFocusId, setEntityFocusId] = useState(null);
  const [showEntitiesPanel, setShowEntitiesPanel] = useState(false);
  const [search, setSearch] = useState('');
  const [until, setUntil] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [selected, setSelected] = useState(null);
  const [focus, setFocus] = useState({ index: null, nonce: 0 });
  const [showInfo, setShowInfo] = useSessionState('memories:graph:info', true);
  const [showUsersPanel, setShowUsersPanel] = useState(false);
  const [settling, setSettling] = useState(false);
  const [pathEnds, setPathEnds] = useState({ from: null, to: null });
  const [depth, setDepth] = useState(6);
  const [path, setPath] = useState(null);
  const [pathLoading, setPathLoading] = useState(false);

  const needsTopics = groupMode === 'topic' || colorMode === 'topic';
  const { ensure } = clusters;
  useEffect(() => {
    if (needsTopics) ensure();
  }, [needsTopics, ensure]);

  const grouping = useMemo(
    () => layoutGroups(graph.nodes, groupMode, clusters.data),
    [graph, groupMode, clusters.data]
  );

  // One entity's neighbourhood, by id so a reloaded graph keeps it while the entity is still there
  const entityFocus = entityFocusId === null ? null : (graph.indexById.get(entityFocusId) ?? null);
  const mask = useMemo(
    () =>
      visibilityMask(graph, {
        categories: hiddenCategories,
        showUsers,
        showEntities,
        search,
        until,
        entityFocus,
        showRevoked,
      }),
    [graph, hiddenCategories, showUsers, showEntities, search, until, entityFocus, showRevoked]
  );
  // Users and entities a shown link reaches: one named only by revoked links is listed while those show
  const listedUsers = useMemo(
    () => listedNodes(graph, graph.userIdx, { showRevoked }),
    [graph, showRevoked]
  );
  const listedEntities = useMemo(
    () => listedNodes(graph, graph.entityIdx, { showRevoked }),
    [graph, showRevoked]
  );
  const shownEdges = useMemo(() => edgeMask(graph, { showRevoked }), [graph, showRevoked]);
  const revokedCount = useMemo(() => graph.edgeRevoked.reduce((n, r) => n + r, 0), [graph]);

  const pathShown = useMemo(() => pathInGraph(path, graph.indexById), [path, graph]);
  const highlight = useMemo(() => {
    if (pathShown.nodes.size) return pathShown.nodes;
    if (selected === null) return null;
    return new Set([selected, ...linkedTo(graph, selected, showRevoked)]);
  }, [pathShown, selected, graph, showRevoked]);

  const colorOf = useMemo(() => {
    const context = {
      categoryKeyOf: categoryColorKey,
      assignments: clusters.data?.assignments,
      range,
    };
    return node => {
      const spec = nodeColorSpec(node, colorMode, context);
      return spec.from ? mixColors(colors[spec.from], colors[spec.to], spec.t) : colors[spec.key];
    };
  }, [colorMode, clusters.data, range, colors]);

  // Time playback: the cutoff sweeps from the oldest memory to the newest
  useEffect(() => {
    if (!playing || !range) return undefined;
    let frame;
    const started = performance.now();
    const span = Math.max(range.max - range.min, DAY_MS);
    const tick = now => {
      const t = Math.min(1, (now - started) / PLAY_MS);
      setUntil(range.min + span * t);
      if (t < 1) frame = requestAnimationFrame(tick);
      else {
        setPlaying(false);
        setUntil(null);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, range]);

  const canvasBox = useRef(null);
  // Bring the graph into view (on a phone the panels below it fill the screen)
  const revealGraph = useCallback(() => {
    const box = canvasBox.current?.getBoundingClientRect();
    if (box && (box.top < 0 || box.bottom > window.innerHeight)) {
      canvasBox.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, []);

  const focusOn = useCallback(
    index => {
      if (index === null || index === undefined) return;
      setSelected(index);
      setFocus(previous => ({ index, nonce: previous.nonce + 1 }));
      revealGraph();
    },
    [revealGraph]
  );

  // A request from the Clusters view: group and color that way, then fly to one of the cluster's memories
  useEffect(() => {
    if (!focusRequest) return;
    setGroupMode(focusRequest.mode);
    setColorMode(focusRequest.mode === 'topic' ? 'topic' : 'category');
    const index = graph.indexById.get(focusRequest.id);
    if (index !== undefined) focusOn(index);
  }, [focusRequest, graph, focusOn, setGroupMode, setColorMode]);

  const findPath = async () => {
    setPathLoading(true);
    const params = new URLSearchParams({
      from: pathEnds.from,
      to: pathEnds.to,
      maxDepth: String(depth),
    });
    const answer = await apiJson(`/api/memories/graph/path?${params}`).catch(err => {
      toast.error(err.message);
      return null;
    });
    setPathLoading(false);
    if (answer) {
      setPath(answer);
      setSelected(null);
      // Fly to the middle of the path, as far as the graph holds it
      const shown = answer.found
        ? answer.nodes.map(n => graph.indexById.get(n.id)).filter(i => i !== undefined)
        : [];
      if (shown.length) {
        const index = shown[Math.floor(shown.length / 2)];
        setFocus(previous => ({ index, nonce: previous.nonce + 1 }));
      }
    }
  };

  const categoryCounts = useMemo(() => {
    const all = {};
    const shown = {};
    graph.memoryIdx.forEach(i => {
      const c = graph.nodes[i].category;
      all[c] = (all[c] || 0) + 1;
      if (mask[i]) shown[c] = (shown[c] || 0) + 1;
    });
    return { all, shown };
  }, [graph, mask]);

  const visibleCount = useMemo(() => mask.reduce((sum, v) => sum + v, 0), [mask]);
  const selectedNode = selected !== null ? graph.nodes[selected] : null;
  const topicError = needsTopics && clusters.error && !clusters.data;

  return (
    <div className="space-y-4">
      {showInfo && (
        <div className="card bg-info/10 border-info/20">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <Info size={20} className="flex-shrink-0 mt-0.5 text-info" aria-hidden="true" />
              <p className="text-sm text-text-secondary">
                Spheres are memories (larger is more important; dimmed when a newer memory
                supersedes them), cubes are users, diamonds are entities (people, projects, places).
                Line colors show the kind of link; links you revoked are hidden unless you show
                them. Drag to rotate, scroll or pinch to zoom, select a node for details and its
                connections. Group by category or topic to pull related memories together; play the
                timeline to watch the graph grow.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowInfo(false)}
              className="touch-target text-text-tertiary hover:text-text-secondary"
              aria-label="Hide help"
            >
              <X size={18} />
            </button>
          </div>
        </div>
      )}

      {(graphData.truncated || isGraphScoped(graphData.scope)) && (
        <div className="card flex flex-wrap items-center gap-2 text-sm" data-testid="graph-scope">
          <Layers size={16} className="shrink-0 text-primary" aria-hidden="true" />
          <span className="flex-1 min-w-[12rem] text-text-secondary">
            {isGraphScoped(graphData.scope) ? (
              <>
                Showing{' '}
                <strong className="text-text-primary">{graphScopeLabel(graphData.scope)}</strong>:{' '}
                {graphData.truncated
                  ? `the newest ${graphData.limit.toLocaleString()} of its ${graphData.total.toLocaleString()} memories.`
                  : `all ${graphData.total.toLocaleString()} of its memories.`}
              </>
            ) : (
              <>
                Showing the newest {graphData.limit.toLocaleString()} of{' '}
                {graphData.total.toLocaleString()} memories. The overview groups all of them by
                category or period, and opens any group here.
              </>
            )}
          </span>
          {graphData.truncated && limit < 5000 && (
            <button
              type="button"
              className="btn btn-secondary text-sm min-h-[44px]"
              onClick={() => onLimit(5000)}
            >
              Load 5,000
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary text-sm min-h-[44px] flex items-center gap-2"
            onClick={onOverview}
          >
            <Layers size={16} aria-hidden="true" /> Overview
          </button>
          {isGraphScoped(graphData.scope) && (
            <button
              type="button"
              className="btn btn-secondary text-sm min-h-[44px]"
              onClick={onAllMemories}
            >
              All memories
            </button>
          )}
        </div>
      )}

      <div className="card space-y-3">
        <div className="flex items-center gap-3">
          <Search size={18} className="text-text-tertiary shrink-0" aria-hidden="true" />
          <input
            type="text"
            placeholder="Filter by text, tag, category, user or entity..."
            aria-label="Filter the graph"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="flex-1 min-w-0 bg-transparent border-b border-border px-2 py-2 focus:outline-none focus:border-primary transition-colors text-text-primary"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="touch-target text-text-tertiary hover:text-primary"
              aria-label="Clear filter"
            >
              <X size={18} />
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-2">
          <CustomSelect
            label="Layout"
            options={GROUP_OPTIONS}
            value={groupMode}
            onChange={setGroupMode}
          />
          <CustomSelect
            label="Color"
            options={COLOR_OPTIONS}
            value={colorMode}
            onChange={setColorMode}
          />
          <CustomSelect label="Memories" options={SIZE_OPTIONS} value={limit} onChange={onLimit} />
          <Toggle
            pressed={showUsersPanel}
            onClick={() => setShowUsersPanel(v => !v)}
            label="Show users"
          >
            <Users size={16} aria-hidden="true" />
            Users ({listedUsers.length})
          </Toggle>
          <Toggle
            pressed={showEntitiesPanel}
            onClick={() => setShowEntitiesPanel(v => !v)}
            label="Show entities"
          >
            <Tag size={16} aria-hidden="true" />
            Entities ({listedEntities.length})
          </Toggle>
        </div>
        {graphData.entitiesLeftOut > 0 && (
          <p className="text-xs text-text-tertiary" data-testid="graph-entities-cut">
            Showing the {listedEntities.length.toLocaleString()} most named entities;{' '}
            {graphData.entitiesLeftOut.toLocaleString()} more are named by these memories but left
            out of the graph. The History tab lists every entity.
          </p>
        )}
        {entityFocus !== null && (
          <div
            className="flex flex-wrap items-center gap-2 text-sm"
            data-testid="graph-entity-filter"
          >
            <span className="text-text-secondary">
              Only memories that name{' '}
              <strong className="text-text-primary">{graph.nodes[entityFocus].name}</strong>
            </span>
            <button
              type="button"
              className="touch-target text-text-tertiary hover:text-primary flex items-center gap-1"
              onClick={() => setEntityFocusId(null)}
              aria-label="Show the whole graph"
            >
              <X size={16} /> Clear
            </button>
          </div>
        )}
        {needsTopics && clusters.loading && !clusters.data && (
          <p className="text-xs text-text-tertiary flex items-center gap-2">
            <Spinner size={12} inline /> Finding topics...
          </p>
        )}
        {topicError && (
          <p className="text-xs text-warning">Topics are not available: {clusters.error.message}</p>
        )}
      </div>

      <div className="flex flex-col lg:flex-row gap-4">
        <div className="flex-1 min-w-0 space-y-4">
          <div
            ref={canvasBox}
            data-testid="graph"
            className="rounded-lg border border-border bg-background overflow-hidden relative h-[60vh] min-h-[320px] lg:h-[600px]"
          >
            {visibleCount === 0 ? (
              <div className="flex items-center justify-center h-full p-6">
                <div className="text-center text-text-secondary">
                  <p className="text-lg mb-2">No nodes to display</p>
                  <p className="text-sm">
                    {graph.memoryIdx.length === 0
                      ? 'No memories yet: they appear here as chats and the Memories tab create them.'
                      : entityFocus !== null
                        ? 'No memory in the graph names this entity.'
                        : search
                          ? 'Nothing matches the filter. Try a different term.'
                          : until !== null
                            ? 'No memories existed yet at this point in time.'
                            : 'Switch on some categories to see the graph.'}
                  </p>
                </div>
              </div>
            ) : (
              <MemoryGraph3D
                graph={graph}
                grouping={grouping}
                mask={mask}
                shownEdges={shownEdges}
                colorOf={colorOf}
                colors={colors}
                highlight={highlight}
                pathSegments={pathShown.segments}
                selected={selected}
                onSelect={setSelected}
                focus={focus.index}
                focusNonce={focus.nonce}
                onSettling={setSettling}
              />
            )}
            <div className="absolute top-2 left-2 text-xs text-text-tertiary bg-background/70 rounded px-2 py-1 pointer-events-none">
              {visibleCount.toLocaleString()} of {graph.nodes.length.toLocaleString()} nodes
              {settling ? ' · arranging…' : ''}
            </div>
          </div>
          <div className="card space-y-3" data-testid="graph-filters">
            {range && (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setPlaying(p => !p)}
                  className="btn btn-secondary min-h-[44px] min-w-[44px] flex items-center justify-center"
                  aria-label={playing ? 'Pause the timeline' : 'Play the graph growing over time'}
                  title={playing ? 'Pause' : 'Play the graph growing over time'}
                >
                  {playing ? <Pause size={16} /> : <Play size={16} />}
                </button>
                <input
                  type="range"
                  min={range.min}
                  max={range.max}
                  step={Math.max(1, Math.floor((range.max - range.min) / 500))}
                  value={until ?? range.max}
                  onChange={e => {
                    setPlaying(false);
                    const value = Number(e.target.value);
                    setUntil(value >= range.max ? null : value);
                  }}
                  className="flex-1 min-w-0 accent-primary h-11"
                  aria-label="Show memories created up to"
                />
                <span className="text-xs text-text-secondary w-24 text-right shrink-0">
                  {until === null ? 'All time' : new Date(until).toLocaleDateString()}
                </span>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {Object.entries(categoryCounts.all)
                .sort((a, b) => b[1] - a[1])
                .map(([category, total]) => {
                  const on = hiddenCategories[category] !== false;
                  return (
                    <button
                      key={category}
                      type="button"
                      onClick={() => setHiddenCategories(prev => ({ ...prev, [category]: !on }))}
                      aria-pressed={on}
                      className="flex items-center gap-2 px-3 min-h-[44px] sm:min-h-0 sm:py-2 rounded text-xs transition-all"
                      style={{
                        backgroundColor: on ? categoryTint(category) : 'transparent',
                        color: on ? categoryColor(category) : 'var(--color-text-secondary)',
                        border: `1px solid ${on ? categoryColor(category) : 'var(--color-border)'}`,
                        opacity: on ? 1 : 0.5,
                      }}
                    >
                      <span
                        className="w-3 h-3 rounded-full"
                        style={{ backgroundColor: categoryColor(category) }}
                        aria-hidden="true"
                      />
                      <span className="font-medium">{category}</span>
                      <span className="opacity-60">
                        {categoryCounts.shown[category] || 0}/{total}
                      </span>
                    </button>
                  );
                })}
              <button
                type="button"
                onClick={() => setShowUsers(v => !v)}
                aria-pressed={showUsers}
                className={`flex items-center gap-2 px-3 min-h-[44px] sm:min-h-0 sm:py-2 rounded text-xs border text-text-primary ${showUsers ? 'border-text-primary' : 'border-border opacity-50'}`}
              >
                <span className="w-3 h-3 bg-text-primary" aria-hidden="true" />
                <span className="font-medium">users</span>
              </button>
              <button
                type="button"
                onClick={() => setShowEntities(v => !v)}
                aria-pressed={showEntities}
                className={`flex items-center gap-2 px-3 min-h-[44px] sm:min-h-0 sm:py-2 rounded text-xs border text-secondary ${showEntities ? 'border-secondary' : 'border-border opacity-50'}`}
              >
                <span className="w-3 h-3 bg-secondary rotate-45" aria-hidden="true" />
                <span className="font-medium">entities</span>
              </button>
              <button
                type="button"
                onClick={() => setShowRevoked(v => !v)}
                aria-pressed={showRevoked}
                disabled={!revokedCount}
                data-testid="graph-show-revoked"
                className={`flex items-center gap-2 px-3 min-h-[44px] sm:min-h-0 sm:py-2 rounded text-xs border text-text-secondary disabled:opacity-40 ${showRevoked ? 'border-text-secondary' : 'border-border opacity-70'}`}
              >
                <span className="font-medium">revoked links ({revokedCount})</span>
              </button>
            </div>
            <EdgeLegend colors={colors} />
            {colorMode === 'age' && (
              <div className="flex items-center gap-2 text-xs text-text-tertiary">
                <span>older</span>
                <span
                  className="flex-1 max-w-xs h-2 rounded"
                  style={{
                    background:
                      'linear-gradient(to right, var(--color-text-tertiary), var(--color-primary))',
                  }}
                  aria-hidden="true"
                />
                <span>newer</span>
              </div>
            )}
          </div>
          {selectedNode && (
            <SelectedDetails
              node={selectedNode}
              neighbors={graph.neighbors[selected].length}
              onClose={() => setSelected(null)}
              onFocus={() => focusOn(selected)}
              entityFocused={entityFocusId === selectedNode.id}
              onEntityFocus={() =>
                setEntityFocusId(id => (id === selectedNode.id ? null : selectedNode.id))
              }
              onPathFrom={() => {
                setPathEnds(ends => ({ ...ends, from: selectedNode.id }));
                setPath(null);
              }}
              onPathTo={() => {
                setPathEnds(ends => ({ ...ends, to: selectedNode.id }));
                setPath(null);
              }}
            />
          )}
          <MemoryPathPanel
            nodes={graph.nodes}
            from={pathEnds.from}
            to={pathEnds.to}
            onFrom={id => {
              setPathEnds(ends => ({ ...ends, from: id }));
              setPath(null);
            }}
            onTo={id => {
              setPathEnds(ends => ({ ...ends, to: id }));
              setPath(null);
            }}
            depth={depth}
            onDepth={setDepth}
            onFind={findPath}
            onClear={() => {
              setPathEnds({ from: null, to: null });
              setPath(null);
            }}
            path={path}
            loading={pathLoading}
            inGraph={pathShown}
            onFocus={id => focusOn(graph.indexById.get(id))}
          />
        </div>
        {(showUsersPanel || showEntitiesPanel) && (
          <div className="lg:w-80 shrink-0 space-y-4">
            {showEntitiesPanel && (
              <NodeListPanel
                title="Entities"
                icon={<Tag size={18} className="text-primary" aria-hidden="true" />}
                testId="graph-entities"
                empty="No memory in the graph names an entity. Add people, projects and places on the History tab."
                graph={graph}
                indices={listedEntities}
                showRevoked={showRevoked}
                mask={mask}
                activeId={entityFocusId}
                onPick={i => {
                  setEntityFocusId(graph.nodes[i].id);
                  focusOn(i);
                }}
                onClose={() => setShowEntitiesPanel(false)}
              />
            )}
            {showUsersPanel && (
              <NodeListPanel
                title="Users in memory"
                icon={<Users size={18} className="text-primary" aria-hidden="true" />}
                testId="graph-users"
                empty="No memory in the graph mentions a user."
                graph={graph}
                indices={listedUsers}
                showRevoked={showRevoked}
                mask={mask}
                onPick={focusOn}
                onClose={() => setShowUsersPanel(false)}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The Visualization tab: the 3D graph explorer (layout by category or topic, colors, time playback, relationship
 * paths), the timeline of how memories grew and changed, and the clusters by topic or category.
 */
function VisualizationTab() {
  const [view, setView] = useSessionState('memories:viz:view', 'graph');
  const [limit, setLimit] = useSessionState('memories:graph:limit', 2000);
  const [graphData, setGraphData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [clusterMode, setClusterMode] = useSessionState('memories:clusters:mode', 'topic');
  const [k, setK] = useSessionState('memories:clusters:k', 'auto');
  const [focusRequest, setFocusRequest] = useState(null);
  // The part of the graph the explorer holds (a category and/or a period, null for every memory) and whether the
  // overview of every memory shows instead. `scope` is the one loaded, kept for the session; `requested` is the one
  // being opened, which becomes `scope` only once it loads, so a scope that fails never sticks.
  const [scope, setScope] = useSessionState('memories:graph:scope', null);
  const [requested, setRequested] = useState(scope);
  const [graphMode, setGraphMode] = useSessionState('memories:graph:mode', 'explorer');
  const [overviewBy, setOverviewBy] = useSessionState('memories:overview:by', 'category');
  const requestedQuery = new URLSearchParams(graphScopeParams(requested)).toString();
  const clusters = useClusters(k, limit, new URLSearchParams(graphScopeParams(scope)).toString());
  const latestLoad = useRef(0);

  const fetchGraphData = useCallback(async () => {
    const load = ++latestLoad.current;
    setLoading(true);
    const params = new URLSearchParams(requestedQuery);
    params.set('limit', String(limit));
    const answer = await apiJson(`/api/memories/graph?${params}`).then(
      data => ({ data }),
      error => ({ error })
    );
    if (load !== latestLoad.current) return; // a newer request answers instead
    if (answer.data) {
      const data = answer.data;
      setLoadError(null);
      setScope(isGraphScoped(data.scope) ? data.scope : null);
      setGraphData({
        nodes: data.nodes || [],
        edges: data.edges || [],
        truncated: data.truncated,
        total: data.total ?? 0,
        limit: data.limit,
        entitiesLeftOut: data.entitiesLeftOut ?? 0,
        scope: data.scope ?? null,
      });
    } else {
      setLoadError({ error: answer.error, scope: requested });
    }
    setLoading(false);
  }, [limit, requestedQuery, requested, setScope]);

  // Opening a scope or the overview starts at the top of the graph panel (on a phone the page was scrolled down a
  // list of groups or panels)
  const graphTop = useRef(null);
  const showGraphTop = () =>
    requestAnimationFrame(() => {
      const box = graphTop.current?.getBoundingClientRect();
      if (box && box.top < 0) graphTop.current.scrollIntoView({ block: 'start' });
    });
  const switchMode = mode => {
    setGraphMode(mode);
    showGraphTop();
  };
  const openScope = next => {
    setRequested(isGraphScoped(next) ? next : null);
    switchMode('explorer');
  };

  useEffect(() => {
    fetchGraphData();
  }, [fetchGraphData]);

  const ensureClusters = clusters.ensure;
  useEffect(() => {
    if (view === 'clusters' && clusterMode === 'topic') ensureClusters();
  }, [view, clusterMode, ensureClusters]);

  const graphPanel = () => {
    if (graphMode === 'overview') {
      return (
        <MemoryOverview
          by={overviewBy}
          onBy={setOverviewBy}
          limit={limit}
          onOpen={openScope}
          onBack={() => switchMode('explorer')}
        />
      );
    }
    // A scope that fails to open says so and offers every memory instead, over the graph last loaded if any
    const failed = loadError && (
      <div className="card mb-4" data-testid="graph-load-error">
        <LoadError
          title={
            isGraphScoped(loadError.scope)
              ? `Could not open ${shortLabel(graphScopeLabel(loadError.scope))}`
              : 'Could not load the memory graph'
          }
          error={loadError.error}
          onRetry={fetchGraphData}
        />
        {isGraphScoped(loadError.scope) && (
          <div className="flex justify-center pb-4">
            <button
              type="button"
              className="btn btn-primary min-h-[44px]"
              onClick={() => openScope(null)}
            >
              All memories
            </button>
          </div>
        )}
      </div>
    );
    if (failed && !graphData) return failed;
    if (!graphData) {
      return (
        <div className="card text-center py-16">
          <Spinner size={32} className="mb-4" />
          <p className="text-text-secondary">Loading graph data...</p>
        </div>
      );
    }
    return (
      <>
        {failed}
        {loading && (
          <p className="text-xs text-text-tertiary flex items-center gap-2 mb-2">
            <Spinner size={12} inline /> Loading the newest {limit.toLocaleString()} memories
            {isGraphScoped(requested) ? ` of ${graphScopeLabel(requested)}` : ''}...
          </p>
        )}
        <GraphExplorer
          graphData={graphData}
          limit={limit}
          onLimit={setLimit}
          clusters={clusters}
          focusRequest={focusRequest}
          onOverview={() => switchMode('overview')}
          onAllMemories={() => openScope(null)}
        />
      </>
    );
  };

  return (
    <Tabs
      tabs={VIEWS}
      value={view}
      onChange={setView}
      label="Visualization views"
      testId="viz-views"
    >
      {active => (
        <div className="pt-4">
          {active === 'graph' && (
            <div ref={graphTop} className="scroll-mt-4">
              {graphPanel()}
            </div>
          )}
          {active === 'timeline' && (
            <MemoryTimeline
              onOpenInGraph={next => {
                openScope(next);
                setView('graph');
              }}
            />
          )}
          {active === 'clusters' && (
            <MemoryClusters
              mode={clusterMode}
              onMode={setClusterMode}
              k={k}
              onK={setK}
              clusters={clusters}
              graphNodes={graphData?.nodes ?? []}
              onShowInGraph={request => {
                setFocusRequest({ ...request, at: Date.now() });
                setGraphMode('explorer');
                setView('graph');
              }}
            />
          )}
        </div>
      )}
    </Tabs>
  );
}

export default VisualizationTab;
