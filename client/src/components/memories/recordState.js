// Pure helper: which published-record control a memory row shows.
// Order: withdrawn record, published record (edited, no longer shared, patchable), legacy pin (Publish as record only when shared, as the server requires), shared and
// publishable, shared but not available, nothing.
import { SHARED, scopeOf } from './memoryScope.js';

export const recordState = (memory, status) => {
  const available = Boolean(status?.available);
  const shared = scopeOf(memory) === SHARED;
  const record = memory?.record;
  if (record?.withdrawnAt) return { kind: 'withdrawn', cid: record.head, at: record.withdrawnAt };
  if (record) {
    const edited = Boolean(record.edited);
    return {
      kind: 'published',
      cid: record.head,
      edited,
      shared,
      canPatch: edited && shared && available,
    };
  }
  if (memory?.legacyPin) return { kind: 'legacy', canPublish: available && shared };
  // Status not loaded yet: show no publish action rather than a misleading disabled one
  if (shared && status) {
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

// The status to show when GET /api/federation/records/status fails: not available, with the server's message
export const statusAfterError = err => ({
  available: false,
  reason: err?.message || 'Could not check publishing',
});
