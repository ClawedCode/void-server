// Ordering helpers for time-slotted queues (server/lib/slot-queue.js). Only untimed queued items
// can be reordered: timed items keep their time and running or finished items have left the line.

export const isReorderable = item => item.status === 'queued' && item.scheduledFor === null;

// Ids of the reorderable items, in the order given (the server sends items in slot order)
export const reorderableIds = items => items.filter(isReorderable).map(item => item.id);

// ids with `id` moved to where `targetId` is; null when nothing would change
export const moveTo = (ids, id, targetId) => {
  const from = ids.indexOf(id);
  const to = ids.indexOf(targetId);
  if (from === -1 || to === -1 || from === to) return null;
  const next = ids.filter(other => other !== id);
  next.splice(to, 0, id);
  return next;
};

// ids with `id` moved one step earlier (-1) or later (1); null at either end
export const moveBy = (ids, id, delta) => {
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from === -1 || to < 0 || to >= ids.length) return null;
  return moveTo(ids, id, ids[to]);
};
