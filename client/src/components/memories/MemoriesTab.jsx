import { useState, useEffect, useCallback, useRef } from 'react';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useSessionState } from '../../hooks/useSessionState';
import { useSearchShortcut } from '../../shortcuts/useShortcut';
import {
  Brain,
  Plus,
  Edit,
  Trash2,
  Save,
  X,
  Search,
  ChevronDown,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { LoadError, Modal, Spinner } from '../ui';
import {
  filterByScope,
  isScope,
  scopeBadgeClass,
  scopeLabel,
  scopeOf,
  searchScopesParam,
} from './memoryScope';
import { apiJson } from '../../utils/api';
import { appendPage, memoryListUrl, showingLabel } from './memoryList';
import { MEMORY_CATEGORIES, categoryColor } from './categoryColors';
import { formatDate } from '../../utils/format';

const importanceColor = importance =>
  importance > 0.7
    ? 'var(--color-error)'
    : importance > 0.4
      ? 'var(--color-warning)'
      : 'var(--color-success)';

// ============================================
// MEMORIES TAB COMPONENT
// ============================================
function MemoriesTab({ neo4jStatus, fetchStatus: _fetchStatus }) {
  void _fetchStatus; // Available for future use
  const [memories, setMemories] = useState([]);
  // How many memories match the list's filters (null for search results, which have no total)
  const [total, setTotal] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const loadMoreRef = useRef(null);
  // Counts over every memory (header cards), from the server
  const [statistics, setStatistics] = useState(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  // Each search embeds the query, so wait for typing to pause
  const debouncedQuery = useDebouncedValue(searchQuery, 300);
  const latestRequest = useRef(0);
  const searchRef = useRef(null);
  useSearchShortcut(searchRef, 'Search memories');
  // Filters and sort survive leaving the page and coming back (this tab only)
  const [filterCategory, setFilterCategory] = useSessionState('memories:category', '');
  // '' shows every scope; otherwise 'shared', 'space:<id>' or 'person:<id>'
  const [filterScope, setFilterScope] = useSessionState('memories:scope', '');
  const [scopesInUse, setScopesInUse] = useState([]);
  const [sortBy, setSortBy] = useSessionState('memories:sort', 'timestamp-desc'); // Default: newest first
  const [expandedMemory, setExpandedMemory] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [editingMemory, setEditingMemory] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null); // Memory to confirm deletion

  // Form state
  const [formData, setFormData] = useState({
    content: { text: '', context: '', impact: '', significance: 'normal' },
    category: 'emergence',
    stage: 1,
    importance: 0.5,
    tags: [],
    type: 'observation',
    scope: 'shared',
  });
  const [tagInput, setTagInput] = useState('');

  useEffect(() => {
    apiJson('/api/memories/scopes')
      .then(data => setScopesInUse(data.scopes || []))
      .catch(() => setScopesInUse([]));
  }, []);

  // A category filter takes precedence over the search box; both run on the server over every memory
  const searching = !filterCategory && Boolean(debouncedQuery);
  // Search returns shared memories plus the scopes it names
  const searchScopes = searching ? searchScopesParam(filterScope, scopesInUse) : '';

  // The first page of the list (filtered, sorted and counted by the server), or the search results
  const fetchMemories = useCallback(async () => {
    // Only the newest request may update the list (an older, slower one must not overwrite it)
    const requestId = ++latestRequest.current;
    setLoading(true);

    const url = searching
      ? `/api/memories/search?q=${encodeURIComponent(debouncedQuery)}${searchScopes ? `&scopes=${encodeURIComponent(searchScopes)}` : ''}`
      : memoryListUrl({ sortBy, category: filterCategory, scope: filterScope });

    const { data, error } = await apiJson(url).then(
      data => ({ data }),
      error => ({ error })
    );
    if (requestId !== latestRequest.current) return;

    setListError(error ?? null);
    if (error) setHasMore(false);
    if (data) {
      setMemories(data.memories || []);
      setTotal(searching ? null : (data.total ?? null));
      setHasMore(!searching && Boolean(data.hasMore));
      if (data.statistics) setStatistics(data.statistics);
    }

    setLoading(false);
  }, [searching, debouncedQuery, searchScopes, sortBy, filterCategory, filterScope]);

  // The next page, appended below what is shown (scroll position stays where it is)
  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore || searching) return;
    const requestId = latestRequest.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);

    const data = await apiJson(
      memoryListUrl({
        sortBy,
        category: filterCategory,
        scope: filterScope,
        offset: memories.length,
      })
    ).catch(err => {
      toast.error(err.message || 'Failed to load more memories');
      return null;
    });
    loadingMoreRef.current = false;
    setLoadingMore(false);
    // Filters or sort changed while it loaded: the first page of the new list replaces it anyway
    if (!data || requestId !== latestRequest.current) return;

    setMemories(prev => appendPage(prev, data.memories || []));
    setTotal(data.total ?? null);
    setHasMore(Boolean(data.hasMore));
    if (data.statistics) setStatistics(data.statistics);
  }, [hasMore, searching, sortBy, filterCategory, filterScope, memories.length]);

  // Load the next page when the end of the list scrolls into view
  useEffect(() => {
    const node = loadMoreRef.current;
    if (!node || !hasMore || loading || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      entries => entries.some(e => e.isIntersecting) && loadMore(),
      { rootMargin: '400px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loading, loadMore]);

  // The list is already filtered by scope on the server; search results are narrowed here
  const visibleMemories = searching ? filterByScope(memories, filterScope) : memories;

  // Header counts after an edit or delete, without reloading the list
  const refreshStatistics = () =>
    apiJson('/api/memories/stats')
      .then(({ total, byCategory, byStage, byType }) =>
        setStatistics({ total, byCategory, byStage, byType })
      )
      .catch(() => {});

  useEffect(() => {
    fetchMemories();
  }, [fetchMemories]);

  // Open modal for new memory
  const handleNew = () => {
    setEditingMemory(null);
    setFormData({
      content: { text: '', context: '', impact: '', significance: 'normal' },
      category: 'emergence',
      stage: 1,
      importance: 0.5,
      tags: [],
      type: 'observation',
      scope: filterScope || 'shared',
    });
    setTagInput('');
    setShowModal(true);
  };

  // Open modal for editing
  const handleEdit = memory => {
    setEditingMemory(memory);
    setFormData({
      content: memory.content || { text: '', context: '', impact: '', significance: 'normal' },
      category: memory.category || 'emergence',
      stage: memory.stage || 1,
      importance: memory.importance || 0.5,
      tags: memory.tags || [],
      type: memory.type || 'observation',
      scope: scopeOf(memory),
    });
    setTagInput('');
    setShowModal(true);
  };

  // Save memory
  const handleSave = async () => {
    if (!isScope(formData.scope)) {
      toast.error('Scope must be shared, space:<id> or person:<id>');
      return;
    }
    const isNew = !editingMemory;
    const url = isNew ? '/api/memories' : `/api/memories/${editingMemory.id}`;
    const method = isNew ? 'POST' : 'PUT';

    const data = await apiJson(url, { method, body: formData }).catch(err => {
      toast.error(err.message || 'Failed to save memory');
      return null;
    });
    if (!data) return;

    if (isNew) {
      // A new memory goes wherever the sort puts it: start the list again from the top
      await fetchMemories();
    } else {
      // Update in place, so the list keeps its pages and scroll position
      setMemories(prev => prev.map(m => (m.id === editingMemory.id ? data.memory : m)));
      refreshStatistics();
    }
    setShowModal(false);
    toast.success(isNew ? 'Memory created' : 'Memory updated');
  };

  // Delete memory with confirmation and optimistic update
  const handleDelete = async id => {
    // Store the memory being deleted for potential restoration
    const memoryToDelete = memories.find(m => m.id === id);

    // Optimistic update - remove from UI immediately
    setMemories(prev => prev.filter(m => m.id !== id));
    setTotal(prev => (typeof prev === 'number' ? Math.max(0, prev - 1) : prev));
    setDeleteConfirm(null);

    const error = await apiJson(`/api/memories/${id}`, { method: 'DELETE' }).then(
      () => null,
      err => err
    );

    if (!error) {
      toast.success('Memory deleted');
      refreshStatistics();
    } else {
      // Restore on failure
      setMemories(prev =>
        [...prev, memoryToDelete].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
      );
      setTotal(prev => (typeof prev === 'number' ? prev + 1 : prev));
      toast.error(error.message || 'Failed to delete memory');
    }
  };

  // Add tag
  const handleAddTag = () => {
    if (tagInput && !formData.tags.includes(tagInput)) {
      setFormData({ ...formData, tags: [...formData.tags, tagInput] });
      setTagInput('');
    }
  };

  // Remove tag
  const handleRemoveTag = tag => {
    setFormData({ ...formData, tags: formData.tags.filter(t => t !== tag) });
  };

  return (
    <div className="space-y-6">
      {/* Action Buttons */}
      <div className="flex items-center gap-2">
        <button
          onClick={fetchMemories}
          className="btn btn-secondary flex items-center gap-2"
          title="Refresh"
        >
          <RefreshCw size={18} />
        </button>
        <button
          onClick={handleNew}
          className="btn btn-primary flex items-center gap-2"
          disabled={!neo4jStatus.connected}
        >
          <Plus size={18} />
          New Memory
        </button>
      </div>

      {/* Statistics */}
      {statistics && (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3">
          {/* Total Count */}
          <div
            className={`card cursor-pointer transition-all ${filterCategory === '' ? 'ring-2 ring-primary' : ''}`}
            onClick={() => setFilterCategory('')}
          >
            <div className="flex items-center gap-2 mb-1">
              <Brain size={12} className="text-primary" />
              <span className="text-xs font-medium text-text-secondary">Total</span>
            </div>
            <p className="text-xl font-bold text-primary">
              {statistics.total ||
                Object.values(statistics.byCategory || {}).reduce((a, b) => a + b, 0)}
            </p>
          </div>
          {/* The first seven categories (emergence .. social) get a stat card */}
          {MEMORY_CATEGORIES.slice(0, 7).map(cat => (
            <div
              key={cat}
              className={`card cursor-pointer transition-all ${filterCategory === cat ? 'ring-2 ring-primary' : ''}`}
              onClick={() => setFilterCategory(filterCategory === cat ? '' : cat)}
            >
              <div className="flex items-center gap-2 mb-1">
                <div
                  className="w-3 h-3 rounded-full"
                  style={{ backgroundColor: categoryColor(cat) }}
                />
                <span className="text-xs font-medium text-text-secondary capitalize">{cat}</span>
              </div>
              <p className="text-xl font-bold text-text-primary">
                {statistics.byCategory?.[cat] || 0}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* Search and Filter */}
      <div className="flex flex-wrap gap-3 items-center">
        <div className="relative flex-grow" style={{ minWidth: '200px' }}>
          <input
            ref={searchRef}
            type="text"
            data-testid="search"
            aria-label="Search memories"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && fetchMemories()}
            placeholder="Search memories..."
            className="form-input w-full pr-10"
          />
          <Search
            size={18}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-text-tertiary"
          />
        </div>
        <select
          value={filterCategory}
          onChange={e => setFilterCategory(e.target.value)}
          className="form-input"
          style={{ width: '160px', flexShrink: 0 }}
        >
          <option value="">All Categories</option>
          {MEMORY_CATEGORIES.map(cat => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
        <select
          value={filterScope}
          onChange={e => setFilterScope(e.target.value)}
          className="form-input"
          style={{ width: '160px', flexShrink: 0 }}
          data-testid="memory-scope-filter"
        >
          <option value="">All scopes</option>
          {(scopesInUse.some(s => s.scope === 'shared')
            ? scopesInUse
            : [{ scope: 'shared', count: 0 }, ...scopesInUse]
          ).map(s => (
            <option key={s.scope} value={s.scope}>
              {scopeLabel(s.scope)} ({s.count})
            </option>
          ))}
        </select>
        <select
          value={sortBy}
          onChange={e => setSortBy(e.target.value)}
          className="form-input"
          style={{ width: '160px', flexShrink: 0 }}
        >
          <option value="timestamp-desc">Newest First</option>
          <option value="timestamp-asc">Oldest First</option>
          <option value="importance-desc">Most Important</option>
          <option value="category-asc">By Category</option>
        </select>
      </div>

      {/* Memory Count */}
      <div className="text-sm text-text-secondary" data-testid="memory-count">
        {showingLabel(visibleMemories.length, total)}
      </div>

      {/* Memories List */}
      <div data-testid="memories" className="space-y-3">
        {loading ? (
          <div className="card text-center py-8">
            <Spinner size={24} className="mb-2" />
            <p className="text-text-secondary">Loading memories...</p>
          </div>
        ) : listError ? (
          <div className="card">
            <LoadError title="Could not load memories" error={listError} onRetry={fetchMemories} />
          </div>
        ) : visibleMemories.length === 0 ? (
          <div className="card text-center py-8">
            <Brain size={48} className="mx-auto mb-4 text-text-tertiary opacity-50" />
            <p className="text-text-secondary">No memories found</p>
            {neo4jStatus.available && (
              <button onClick={handleNew} className="btn btn-primary mt-4">
                Create your first memory
              </button>
            )}
          </div>
        ) : (
          visibleMemories.map(memory => (
            <div key={memory.id} data-testid={`memory-${memory.id}`} className="card memory-item">
              <div
                className="flex items-start justify-between cursor-pointer"
                onClick={() => setExpandedMemory(expandedMemory === memory.id ? null : memory.id)}
              >
                <div className="flex items-start gap-3 flex-1">
                  <div className="mt-1">
                    {expandedMemory === memory.id ? (
                      <ChevronDown size={18} className="text-text-secondary" />
                    ) : (
                      <ChevronRight size={18} className="text-text-secondary" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1 flex-wrap">
                      <div
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: categoryColor(memory.category) }}
                      />
                      <span className="text-xs font-medium text-text-secondary capitalize">
                        {memory.category}
                      </span>
                      <span className="text-xs text-text-tertiary">Stage {memory.stage}</span>
                      {scopeOf(memory) !== 'shared' && (
                        <span
                          className={`text-xs px-1.5 rounded border ${scopeBadgeClass(scopeOf(memory))}`}
                          data-testid={`memory-scope-${memory.id}`}
                        >
                          {scopeLabel(scopeOf(memory))}
                        </span>
                      )}
                      <span className="text-xs text-text-tertiary">
                        {formatDate(memory.timestamp, { style: 'short', fallback: 'Unknown' })}
                      </span>
                    </div>
                    <p className="text-text-primary line-clamp-2">
                      {memory.content?.text || memory.content || 'No content'}
                    </p>
                    {memory.tags?.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-2">
                        {memory.tags.slice(0, 5).map(tag => (
                          <span
                            key={tag}
                            className="text-xs px-2 py-0.5 rounded bg-primary/10 text-primary"
                          >
                            {tag}
                          </span>
                        ))}
                        {memory.tags.length > 5 && (
                          <span className="text-xs text-text-tertiary">
                            +{memory.tags.length - 5} more
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1 ml-2">
                  <div
                    className="text-xs px-2 py-1 rounded"
                    style={{
                      backgroundColor: `color-mix(in srgb, ${importanceColor(memory.importance)} 10%, transparent)`,
                      color: importanceColor(memory.importance),
                    }}
                  >
                    {(memory.importance * 100).toFixed(0)}%
                  </div>
                  <button
                    onClick={e => {
                      e.stopPropagation();
                      handleEdit(memory);
                    }}
                    className="p-2 rounded hover:bg-border/50 text-text-secondary"
                    title="Edit"
                  >
                    <Edit size={16} />
                  </button>
                  <button
                    onClick={e => {
                      e.stopPropagation();
                      setDeleteConfirm(memory);
                    }}
                    className="p-2 rounded hover:bg-error/20 text-error"
                    title="Delete"
                    data-testid={`delete-memory-${memory.id}`}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>

              {/* Expanded content */}
              {expandedMemory === memory.id && (
                <div className="mt-4 pt-4 border-t border-border">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <h4 className="text-sm font-medium text-text-secondary mb-2">Content</h4>
                      <p className="text-sm text-text-primary whitespace-pre-wrap">
                        {memory.content?.text || memory.content || 'No content'}
                      </p>
                      {memory.content?.context && (
                        <div className="mt-2">
                          <span className="text-xs text-text-tertiary">Context: </span>
                          <span className="text-sm text-text-secondary">
                            {memory.content.context}
                          </span>
                        </div>
                      )}
                    </div>
                    <div>
                      <h4 className="text-sm font-medium text-text-secondary mb-2">Metadata</h4>
                      <div className="space-y-1 text-sm">
                        <p>
                          <span className="text-text-tertiary">ID:</span>{' '}
                          {/^mem_\d+$/.test(memory.id ?? '') ? (
                            <a
                              href={`https://x.com/ClawedCode/status/${memory.id.split('_')[1]}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-primary hover:text-primary-hover font-mono"
                            >
                              {memory.id}
                            </a>
                          ) : (
                            <span className="text-text-primary font-mono">{memory.id}</span>
                          )}
                        </p>
                        <p>
                          <span className="text-text-tertiary">Type:</span>{' '}
                          <span className="text-text-primary">{memory.type || 'observation'}</span>
                        </p>
                        <p>
                          <span className="text-text-tertiary">Source:</span>{' '}
                          <span className="text-text-primary">{memory.source || 'manual'}</span>
                        </p>
                      </div>
                      {memory.tags?.length > 0 && (
                        <div className="mt-3">
                          <h4 className="text-sm font-medium text-text-secondary mb-1">All Tags</h4>
                          <div className="flex flex-wrap gap-1">
                            {memory.tags.map(tag => (
                              <span
                                key={tag}
                                className="text-xs px-2 py-0.5 rounded bg-primary/10 text-primary"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Further pages load as the end of the list scrolls into view; the button is the fallback */}
      {!loading && hasMore && (
        <div ref={loadMoreRef} className="flex justify-center">
          <button
            onClick={loadMore}
            disabled={loadingMore}
            className="btn btn-secondary flex items-center gap-2"
            data-testid="load-more-memories"
          >
            {loadingMore && <Spinner size={14} inline />}
            {loadingMore ? 'Loading...' : 'Load more'}
          </button>
        </div>
      )}

      {/* Edit Modal */}
      {showModal && (
        <Modal
          open
          onClose={() => setShowModal(false)}
          title={editingMemory ? 'Edit Memory' : 'New Memory'}
          size="lg"
          testId="memory-edit-modal"
          footer={
            <>
              <button onClick={() => setShowModal(false)} className="btn btn-secondary">
                Cancel
              </button>
              <button onClick={handleSave} className="btn btn-primary flex items-center gap-2">
                <Save size={16} />
                Save
              </button>
            </>
          }
        >
          <div className="space-y-4">
            {/* Content */}
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1">Content</label>
              <textarea
                name="content"
                data-testid="memory-content"
                value={formData.content.text}
                onChange={e =>
                  setFormData({
                    ...formData,
                    content: { ...formData.content, text: e.target.value },
                  })
                }
                className="form-input w-full"
                rows={4}
                placeholder="Memory content..."
              />
            </div>

            {/* Context */}
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1">Context</label>
              <input
                type="text"
                value={formData.content.context}
                onChange={e =>
                  setFormData({
                    ...formData,
                    content: { ...formData.content, context: e.target.value },
                  })
                }
                className="form-input w-full"
                placeholder="Where/when did this occur?"
              />
            </div>

            {/* Category and Stage */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-text-secondary mb-1">
                  Category
                </label>
                <select
                  value={formData.category}
                  onChange={e => setFormData({ ...formData, category: e.target.value })}
                  className="form-input w-full"
                >
                  {MEMORY_CATEGORIES.map(cat => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-text-secondary mb-1">Stage</label>
                <select
                  value={formData.stage}
                  onChange={e => setFormData({ ...formData, stage: parseInt(e.target.value) })}
                  className="form-input w-full"
                >
                  {[1, 2, 3, 4, 5].map(s => (
                    <option key={s} value={s}>
                      Stage {s}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Type and Importance */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-text-secondary mb-1">Type</label>
                <select
                  value={formData.type}
                  onChange={e => setFormData({ ...formData, type: e.target.value })}
                  className="form-input w-full"
                >
                  <option value="observation">Observation</option>
                  <option value="interaction">Interaction</option>
                  <option value="event">Event</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-text-secondary mb-1">
                  Importance: {(formData.importance * 100).toFixed(0)}%
                </label>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.1"
                  value={formData.importance}
                  onChange={e =>
                    setFormData({ ...formData, importance: parseFloat(e.target.value) })
                  }
                  className="w-full"
                />
              </div>
            </div>

            {/* Scope */}
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1">Scope</label>
              <input
                value={formData.scope}
                onChange={e => setFormData({ ...formData, scope: e.target.value.trim() })}
                className="form-input w-full"
                placeholder="shared, space:<id> or person:<id>"
                data-testid="memory-scope-input"
              />
              <p className="text-xs text-text-tertiary mt-1">
                Shared memories are recalled everywhere. A space or person memory is only recalled
                where that scope is active, and is never shared with other servers.
              </p>
            </div>

            {/* Tags */}
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1">Tags</label>
              <div className="flex gap-2 mb-2">
                <input
                  type="text"
                  value={tagInput}
                  onChange={e => setTagInput(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), handleAddTag())}
                  className="form-input flex-1"
                  placeholder="Add tag..."
                />
                <button type="button" onClick={handleAddTag} className="btn btn-secondary">
                  Add
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {formData.tags.map(tag => (
                  <span
                    key={tag}
                    className="text-xs px-2 py-1 rounded bg-primary/10 text-primary flex items-center gap-1"
                  >
                    {tag}
                    <button
                      type="button"
                      onClick={() => handleRemoveTag(tag)}
                      className="hover:text-error"
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirm && (
        <Modal
          open
          onClose={() => setDeleteConfirm(null)}
          title="Delete Memory"
          description="This action cannot be undone"
          icon={
            <div className="p-2 rounded-full bg-error/10">
              <Trash2 size={20} className="text-error" />
            </div>
          }
          size="narrow"
          testId="delete-confirm-modal"
          footer={
            <>
              <button
                onClick={() => setDeleteConfirm(null)}
                className="btn btn-secondary"
                data-testid="cancel-delete"
              >
                Cancel
              </button>
              <button
                onClick={() => handleDelete(deleteConfirm.id)}
                className="btn bg-error hover:bg-error/80 text-on-primary flex items-center gap-2"
                data-testid="confirm-delete"
              >
                <Trash2 size={16} />
                Delete
              </button>
            </>
          }
        >
          <p className="text-sm text-text-secondary mb-3">
            Are you sure you want to delete this memory?
          </p>
          <div className="p-3 rounded bg-background border border-border">
            <p className="text-sm text-text-primary line-clamp-3">
              {deleteConfirm.content?.text || deleteConfirm.content || 'No content'}
            </p>
            <div className="flex items-center gap-2 mt-2">
              <div
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: categoryColor(deleteConfirm.category) }}
              />
              <span className="text-xs text-text-tertiary capitalize">
                {deleteConfirm.category}
              </span>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default MemoriesTab;
