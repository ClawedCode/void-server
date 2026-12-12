import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Clock, GripVertical, RotateCw, Trash2 } from 'lucide-react';
import { isReorderable, moveBy, moveTo, reorderableIds } from '../../lib/slotQueue';

const STATUS_BADGES = {
  queued: 'badge-info',
  running: 'badge-warning',
  done: 'badge-success',
  failed: 'badge-danger',
};

const localTime = iso => (iso ? new Date(iso).toLocaleString() : '');

// Items of a time-slotted queue (server/lib/slot-queue.js) in slot order, with their slot time and
// status. Untimed queued items can be reordered by dragging or with the earlier/later buttons;
// onReorder receives the new order of those items' ids.
function SlotQueueList({
  items,
  onReorder,
  onRetry,
  onRemove,
  busy = false,
  className = '',
  testId = 'slot-queue',
}) {
  const [dragId, setDragId] = useState(null);
  const [overId, setOverId] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const buttons = useRef(new Map());
  const refocus = useRef(null);
  const order = reorderableIds(items);

  // A keyboard move re-renders the rows; put focus back on the button that was pressed (or on the
  // other one when the item reached the end of the line and that button is now disabled)
  useEffect(() => {
    if (!refocus.current) return;
    const { id, direction } = refocus.current;
    refocus.current = null;
    const pressed = buttons.current.get(`${direction}-${id}`);
    const other = buttons.current.get(`${direction === 'up' ? 'down' : 'up'}-${id}`);
    [pressed, other].find(button => button && !button.disabled)?.focus();
  }, [items]);

  const buttonRef = key => node => {
    if (node) buttons.current.set(key, node);
    else buttons.current.delete(key);
  };

  const reorder = (ids, id) => {
    if (!ids) return;
    setAnnouncement(`Moved ${id} to position ${ids.indexOf(id) + 1} of ${ids.length}`);
    onReorder(ids);
  };

  const step = (id, delta) => {
    refocus.current = { id, direction: delta < 0 ? 'up' : 'down' };
    reorder(moveBy(order, id, delta), id);
  };

  const endDrag = () => {
    setDragId(null);
    setOverId(null);
  };

  const drop = targetId => event => {
    event.preventDefault();
    const id = dragId || event.dataTransfer.getData('text/plain');
    endDrag();
    reorder(moveTo(order, id, targetId), id);
  };

  if (!items.length) {
    return (
      <p className={`text-sm text-text-secondary ${className}`} data-testid={`${testId}-empty`}>
        No items in this queue.
      </p>
    );
  }

  return (
    <div className={className} data-testid={testId}>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
      <ol className="divide-y divide-border" aria-label="Queue items in slot order">
        {items.map(item => {
          const movable = isReorderable(item) && !busy;
          const position = order.indexOf(item.id);
          return (
            <li
              key={item.id}
              data-testid={`${testId}-item-${item.id}`}
              draggable={movable}
              onDragStart={
                movable
                  ? event => {
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', item.id);
                      setDragId(item.id);
                    }
                  : undefined
              }
              onDragEnd={endDrag}
              onDragOver={
                movable && dragId
                  ? event => {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      setOverId(item.id);
                    }
                  : undefined
              }
              onDragLeave={() => setOverId(current => (current === item.id ? null : current))}
              onDrop={movable ? drop(item.id) : undefined}
              className={`flex flex-col gap-2 py-2 px-1 sm:flex-row sm:items-center sm:justify-between rounded transition-colors ${
                overId === item.id && dragId !== item.id ? 'bg-primary/10' : ''
              } ${dragId === item.id ? 'opacity-50' : ''}`}
            >
              <div className="flex items-start gap-2 min-w-0">
                <GripVertical
                  aria-hidden="true"
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    movable ? 'text-text-tertiary cursor-grab' : 'invisible'
                  }`}
                />
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm text-text-primary">{item.id}</span>
                    <span
                      className={`badge ${STATUS_BADGES[item.status] || 'badge-secondary'}`}
                      data-testid={`${testId}-status-${item.id}`}
                    >
                      {item.status}
                    </span>
                    {item.scheduledFor && (
                      <span
                        className="badge badge-secondary flex items-center gap-1"
                        title="Fixed time"
                      >
                        <Clock className="w-3 h-3" aria-hidden="true" />
                        fixed
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-text-secondary">
                    <time dateTime={item.slotAt} data-testid={`${testId}-slot-${item.id}`}>
                      {localTime(item.slotAt)}
                    </time>
                    {item.attempts > 0 && <span> · attempt {item.attempts}</span>}
                    {item.status === 'queued' && item.nextAttemptAt && (
                      <span> · retry at {localTime(item.nextAttemptAt)}</span>
                    )}
                  </p>
                  {item.lastError && (
                    <p className="text-xs text-error break-words">{item.lastError}</p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {isReorderable(item) && (
                  <>
                    <button
                      type="button"
                      ref={buttonRef(`up-${item.id}`)}
                      data-testid={`${testId}-up-${item.id}`}
                      className="p-1.5 rounded text-text-secondary hover:text-primary disabled:opacity-40"
                      onClick={() => step(item.id, -1)}
                      disabled={busy || position <= 0}
                      aria-label={`Move ${item.id} earlier`}
                      title="Move earlier"
                    >
                      <ArrowUp className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      ref={buttonRef(`down-${item.id}`)}
                      data-testid={`${testId}-down-${item.id}`}
                      className="p-1.5 rounded text-text-secondary hover:text-primary disabled:opacity-40"
                      onClick={() => step(item.id, 1)}
                      disabled={busy || position === order.length - 1}
                      aria-label={`Move ${item.id} later`}
                      title="Move later"
                    >
                      <ArrowDown className="w-4 h-4" />
                    </button>
                  </>
                )}
                {onRetry && (item.status === 'failed' || item.status === 'running') && (
                  <button
                    type="button"
                    data-testid={`${testId}-retry-${item.id}`}
                    className="p-1.5 rounded text-text-secondary hover:text-primary disabled:opacity-40"
                    onClick={() => onRetry(item)}
                    disabled={busy}
                    aria-label={`Retry ${item.id}`}
                    title="Retry"
                  >
                    <RotateCw className="w-4 h-4" />
                  </button>
                )}
                {onRemove && (
                  <button
                    type="button"
                    data-testid={`${testId}-remove-${item.id}`}
                    className="p-1.5 rounded text-text-secondary hover:text-error disabled:opacity-40"
                    onClick={() => onRemove(item)}
                    disabled={busy}
                    aria-label={`Remove ${item.id}`}
                    title="Remove"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export default SlotQueueList;
