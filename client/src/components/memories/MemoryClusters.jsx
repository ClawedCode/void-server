import { useMemo } from 'react';
import { Boxes, Network, RefreshCw } from 'lucide-react';
import { CustomSelect, EmptyState, LoadError, Spinner } from '../ui';
import { useThemeColors } from '../../hooks/useThemeColors';
import { categoryColor } from './categoryColors';
import { graphScopeLabel, topicColorKey } from '../../lib/memoryGraph.js';

const K_OPTIONS = [
  { value: 'auto', label: 'Auto' },
  ...[4, 6, 8, 12, 16, 24].map(k => ({ value: k, label: `${k} topics` })),
];

const shortText = (text, max = 120) =>
  text && text.length > max ? `${text.slice(0, max)}…` : text || '';

// A thin bar of a group's category mix
function CategoryMix({ categories, size }) {
  const parts = Object.entries(categories).sort((a, b) => b[1] - a[1]);
  return (
    <div className="flex h-2 rounded overflow-hidden bg-border" aria-hidden="true">
      {parts.map(([category, count]) => (
        <span
          key={category}
          style={{ width: `${(count / size) * 100}%`, backgroundColor: categoryColor(category) }}
        />
      ))}
    </div>
  );
}

const topCategories = categories =>
  Object.entries(categories)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([c, n]) => `${c} ${n}`)
    .join(', ');

/**
 * Clusters of the memories the graph holds: by topic (k-means over their local embeddings, named by the tags or
 * words that set each apart) or by category (with each category's most common tags). "Show in graph" switches the
 * 3D view to that grouping and selects a memory of the cluster.
 */
function MemoryClusters({ mode, onMode, k, onK, clusters, graphNodes, onShowInGraph }) {
  const colors = useThemeColors();
  const byCategory = useMemo(() => {
    const groups = new Map();
    for (const node of graphNodes) {
      if (node.type !== 'memory') continue;
      const key = node.category || 'uncategorized';
      if (!groups.has(key)) groups.set(key, { label: key, size: 0, tags: new Map(), sample: [] });
      const group = groups.get(key);
      group.size++;
      for (const tag of node.tags || []) group.tags.set(tag, (group.tags.get(tag) || 0) + 1);
      if (group.sample.length < 3) group.sample.push(node);
    }
    return [...groups.values()].sort((a, b) => b.size - a.size);
  }, [graphNodes]);

  return (
    <div className="space-y-4" data-testid="memory-clusters">
      <div className="card flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-medium text-text-primary">Clusters</h3>
          <p className="text-xs text-text-tertiary">
            {mode === 'topic'
              ? 'Memories grouped by meaning: k-means over their embeddings, computed on this server. Each topic is named by the tags, or failing those the words, that set it apart.'
              : 'Memories grouped by category, with the tags each uses most.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex rounded border border-border overflow-hidden"
            role="group"
            aria-label="Cluster by"
          >
            {[
              ['topic', 'Topics'],
              ['category', 'Categories'],
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => onMode(value)}
                aria-pressed={mode === value}
                className={`px-3 min-h-[44px] text-sm ${mode === value ? 'bg-primary/20 text-primary' : 'text-text-secondary hover:bg-border/40'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {mode === 'topic' && (
            <>
              <div className="w-32">
                <CustomSelect label="Topics" options={K_OPTIONS} value={k} onChange={onK} />
              </div>
              <button
                type="button"
                className="btn btn-secondary min-h-[44px] px-3"
                onClick={clusters.reload}
                aria-label="Recompute topics"
                title="Recompute topics"
              >
                {clusters.loading ? <Spinner size={16} inline /> : <RefreshCw size={16} />}
              </button>
            </>
          )}
        </div>
      </div>

      {mode === 'topic' && clusters.error && !clusters.data && (
        <div className="card">
          <LoadError
            title="Could not compute topics"
            error={clusters.error}
            onRetry={clusters.reload}
          />
        </div>
      )}
      {mode === 'topic' && !clusters.data && !clusters.error && (
        <div className="card text-center py-12">
          <Spinner size={28} className="mb-3" />
          <p className="text-text-secondary">Finding topics in your memories...</p>
        </div>
      )}
      {mode === 'topic' && clusters.data && clusters.data.clusters.length === 0 && (
        <div className="card">
          <EmptyState
            icon={Boxes}
            title="Not enough embedded memories for topics"
            hint={
              clusters.data.unclustered
                ? `${clusters.data.unclustered} memories have no embedding of the current model's size. Start Ollama with an embedding model and run Hygiene → Re-embed.`
                : 'Topics appear once a few memories have embeddings.'
            }
          />
        </div>
      )}
      {mode === 'topic' && clusters.data?.clusters.length > 0 && (
        <>
          <p className="text-xs text-text-tertiary px-1">
            {clusters.data.k} topics over the {clusters.data.clustered.toLocaleString()} newest
            embedded memories
            {graphScopeLabel(clusters.data.scope)
              ? ` of ${graphScopeLabel(clusters.data.scope)}`
              : ''}
            {clusters.data.unclustered
              ? `; ${clusters.data.unclustered} without a current embedding are left out (Hygiene → Re-embed)`
              : ''}
            . Cohesion is how close a topic's memories sit to its centre (1 is identical).
          </p>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {clusters.data.clusters.map(cluster => (
              <div
                key={cluster.id}
                className="card space-y-2"
                data-testid={`cluster-${cluster.id}`}
              >
                <div className="flex items-start gap-2">
                  <span
                    className="mt-1 w-3 h-3 rounded-full shrink-0"
                    style={{ backgroundColor: colors[topicColorKey(cluster.id)] }}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-text-primary break-words">{cluster.label}</p>
                    <p className="text-xs text-text-tertiary">
                      {cluster.size} memories · cohesion {cluster.cohesion.toFixed(2)}
                      {cluster.termSource === 'words' ? ' · named from text' : ''}
                    </p>
                  </div>
                </div>
                <CategoryMix categories={cluster.categories} size={cluster.size} />
                <p className="text-xs text-text-tertiary">{topCategories(cluster.categories)}</p>
                <ul className="space-y-1">
                  {cluster.sample.map(memory => (
                    <li key={memory.id} className="text-xs text-text-secondary break-words">
                      {shortText(memory.preview)}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="btn btn-secondary text-sm min-h-[44px] w-full flex items-center justify-center gap-2"
                  onClick={() => onShowInGraph({ mode: 'topic', id: cluster.sample[0]?.id })}
                >
                  <Network size={14} aria-hidden="true" />
                  Show in graph
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {mode === 'category' &&
        (byCategory.length === 0 ? (
          <div className="card">
            <EmptyState
              icon={Boxes}
              title="No memories yet"
              hint="Memories appear here once they exist."
            />
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {byCategory.map(group => (
              <div
                key={group.label}
                className="card space-y-2"
                data-testid={`category-cluster-${group.label}`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className="w-3 h-3 rounded-full shrink-0"
                    style={{ backgroundColor: categoryColor(group.label) }}
                    aria-hidden="true"
                  />
                  <p className="font-medium text-text-primary">{group.label}</p>
                  <span className="text-xs text-text-tertiary">{group.size} memories</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {[...group.tags]
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 6)
                    .map(([tag, count]) => (
                      <span
                        key={tag}
                        className="text-xs px-2 py-0.5 rounded bg-primary/10 text-primary"
                      >
                        #{tag} {count}
                      </span>
                    ))}
                </div>
                <ul className="space-y-1">
                  {group.sample.map(memory => (
                    <li key={memory.id} className="text-xs text-text-secondary break-words">
                      {shortText(memory.contentPreview)}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="btn btn-secondary text-sm min-h-[44px] w-full flex items-center justify-center gap-2"
                  onClick={() => onShowInGraph({ mode: 'category', id: group.sample[0]?.id })}
                >
                  <Network size={14} aria-hidden="true" />
                  Show in graph
                </button>
              </div>
            ))}
          </div>
        ))}
    </div>
  );
}

export default MemoryClusters;
