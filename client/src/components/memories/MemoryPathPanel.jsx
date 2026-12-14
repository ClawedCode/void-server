import { useId, useMemo, useState } from 'react';
import { ArrowDown, ArrowLeftRight, Route, Search, User, X } from 'lucide-react';
import { CustomSelect, EmptyState, Spinner } from '../ui';
import { categoryColor } from './categoryColors';
import { matchMemories } from '../../lib/memoryGraph.js';

const DEPTHS = [2, 3, 4, 5, 6, 7, 8].map(d => ({ value: d, label: `${d} steps` }));

const shortText = (text, max = 90) =>
  text && text.length > max ? `${text.slice(0, max)}…` : text || '';

// A memory chosen by typing part of its text: suggestions from the memories the graph holds
function MemoryPicker({ label, nodes, value, onChange, testId }) {
  const [query, setQuery] = useState('');
  const inputId = useId();
  const matches = useMemo(() => matchMemories(nodes, query, 6), [nodes, query]);
  const chosen = value ? nodes.find(n => n.id === value) : null;

  if (value) {
    return (
      <div className="min-w-0 flex-1" data-testid={testId}>
        <p className="text-xs text-text-tertiary mb-1">{label}</p>
        <div className="flex items-start gap-2 p-2 rounded border border-border bg-background">
          <span
            className="mt-1.5 w-2.5 h-2.5 rounded-full shrink-0"
            style={{ backgroundColor: categoryColor(chosen?.category) }}
            aria-hidden="true"
          />
          <p className="text-sm text-text-secondary flex-1 min-w-0 break-words">
            {chosen ? shortText(chosen.contentPreview) : value}
          </p>
          <button
            type="button"
            onClick={() => onChange(null)}
            className="touch-target text-text-tertiary hover:text-text-primary"
            aria-label={`Clear ${label.toLowerCase()}`}
          >
            <X size={16} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 flex-1 relative" data-testid={testId}>
      <label htmlFor={inputId} className="block text-xs text-text-tertiary mb-1">
        {label}
      </label>
      <div className="flex items-center gap-2 px-2 rounded border border-border bg-background focus-within:border-primary">
        <Search size={14} className="text-text-tertiary shrink-0" aria-hidden="true" />
        <input
          id={inputId}
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Type part of a memory…"
          className="flex-1 min-w-0 bg-transparent py-2 text-sm text-text-primary focus:outline-none"
          autoComplete="off"
        />
      </div>
      {query.trim() && (
        <ul className="absolute z-10 left-0 right-0 mt-1 rounded border border-border bg-surface shadow-lg max-h-72 overflow-y-auto">
          {matches.length === 0 && (
            <li className="p-3 text-sm text-text-tertiary">
              No memory in the graph matches. Older memories than the graph holds cannot be picked
              here.
            </li>
          )}
          {matches.map(node => (
            <li key={node.id}>
              <button
                type="button"
                onClick={() => {
                  onChange(node.id);
                  setQuery('');
                }}
                className="w-full min-h-[44px] text-left px-3 py-2 text-sm text-text-secondary hover:bg-border/40 flex items-start gap-2"
              >
                <span
                  className="mt-1.5 w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: categoryColor(node.category) }}
                  aria-hidden="true"
                />
                <span className="min-w-0 break-words">{shortText(node.contentPreview)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Relationship names read from the node above to the node below; `forward` false means it points upward
const STEP_LABEL = {
  relates_to: ['relates to', 'relates to'],
  mentions: ['mentions', 'is mentioned by'],
};

// One step of the path between two nodes: the relationship and which way it points
function StepArrow({ step }) {
  const [down, up] = STEP_LABEL[step.type] || [step.type, step.type];
  return (
    <div className="flex items-center gap-2 pl-4 py-1 text-xs text-text-tertiary">
      <ArrowDown size={14} aria-hidden="true" />
      <span>{step.forward ? down : up}</span>
    </div>
  );
}

/**
 * The relationship path finder: pick two memories, get the shortest RELATES_TO/MENTIONS path between them, see it
 * as a list (and highlighted in the graph by the caller). `path` is the API answer.
 */
function MemoryPathPanel({
  nodes,
  from,
  to,
  onFrom,
  onTo,
  depth,
  onDepth,
  onFind,
  onClear,
  path,
  loading,
  inGraph,
  onFocus,
}) {
  return (
    <div className="card space-y-3" data-testid="memory-path">
      <div className="flex items-center gap-2">
        <Route size={18} className="text-primary" aria-hidden="true" />
        <h3 className="font-medium text-text-primary">Relationship path</h3>
      </div>
      <p className="text-xs text-text-tertiary">
        The shortest chain of relationships and shared mentions between two memories. Pick them
        here, or select a memory in the graph and use Path from / Path to.
      </p>
      <div className="flex flex-col md:flex-row gap-3 md:items-end">
        <MemoryPicker
          label="From"
          nodes={nodes}
          value={from}
          onChange={onFrom}
          testId="path-from"
        />
        <button
          type="button"
          onClick={() => {
            onFrom(to);
            onTo(from);
          }}
          disabled={!from && !to}
          className="btn btn-secondary self-start md:self-end min-h-[44px] px-3"
          aria-label="Swap from and to"
          title="Swap"
        >
          <ArrowLeftRight size={16} />
        </button>
        <MemoryPicker label="To" nodes={nodes} value={to} onChange={onTo} testId="path-to" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-36">
          <CustomSelect label="Longest path" options={DEPTHS} value={depth} onChange={onDepth} />
        </div>
        <button
          type="button"
          className="btn btn-primary min-h-[44px]"
          onClick={onFind}
          disabled={!from || !to || from === to || loading}
          data-testid="path-find"
        >
          {loading ? <Spinner size={16} inline /> : 'Find path'}
        </button>
        {(from || to || path) && (
          <button type="button" className="btn btn-secondary min-h-[44px]" onClick={onClear}>
            Clear
          </button>
        )}
      </div>

      {path && !path.found && (
        <EmptyState
          compact
          icon={Route}
          title={`No path within ${path.maxDepth} steps`}
          hint={
            path.similarity !== null && path.similarity !== undefined
              ? `These memories are not linked through relationships or shared mentions. By meaning, their embeddings are ${Math.round(path.similarity * 100)}% similar.`
              : 'These memories are not linked through relationships or shared mentions. Try a longer path, or Smart Connect on the Maintenance tab.'
          }
          testId="path-none"
        />
      )}

      {path?.found && (
        <div data-testid="path-result">
          <p className="text-sm text-text-secondary mb-2">
            {path.length} step{path.length === 1 ? '' : 's'}
            {path.similarity !== null && path.similarity !== undefined && (
              <span className="text-text-tertiary">
                {' '}
                · embeddings {Math.round(path.similarity * 100)}% similar
              </span>
            )}
            {inGraph.missing > 0 && (
              <span className="text-text-tertiary">
                {' '}
                · {inGraph.missing} on the path {inGraph.missing === 1 ? 'is' : 'are'} older than
                the graph holds
              </span>
            )}
          </p>
          <ol className="space-y-0">
            {path.nodes.map((node, i) => (
              <li key={`${node.id}-${i}`}>
                {node.kind === 'memory' ? (
                  <button
                    type="button"
                    onClick={() => onFocus(node.id)}
                    className="w-full min-h-[44px] text-left p-2 rounded border border-border bg-background hover:border-primary flex items-start gap-2"
                  >
                    <span
                      className="mt-1.5 w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: categoryColor(node.category) }}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm text-text-secondary break-words">
                        {shortText(node.preview, 160)}
                      </span>
                      <span className="block text-xs text-text-tertiary">
                        {node.category}
                        {node.timestamp
                          ? ` · ${new Date(node.timestamp).toLocaleDateString()}`
                          : ''}
                      </span>
                    </span>
                  </button>
                ) : (
                  <div className="flex items-center gap-2 p-2 text-sm text-text-primary">
                    <User size={14} aria-hidden="true" />
                    {node.id ? node.id : 'another node'}
                  </div>
                )}
                {i < path.steps.length && <StepArrow step={path.steps[i]} />}
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

export default MemoryPathPanel;
