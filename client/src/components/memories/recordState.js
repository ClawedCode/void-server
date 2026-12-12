// Pure helper: which published-record control a memory row shows.
// Order: published record, legacy pin, shared and publishable, shared but not available, nothing.
import { SHARED, scopeOf } from './memoryScope.js';

export const recordState = (memory, status) => {
  const available = Boolean(status?.available);
  if (memory?.record) return { kind: 'published', cid: memory.record.head };
  if (memory?.legacyPin) return { kind: 'legacy', canPublish: available };
  // Status not loaded yet: show no publish action rather than a misleading disabled one
  if (scopeOf(memory) === SHARED && status) {
    return available
      ? { kind: 'publish', disabled: false }
      : {
          kind: 'publish',
          disabled: true,
          reason: status?.reason || 'Publishing is not available',
        };
  }
  return { kind: 'none' };
};
