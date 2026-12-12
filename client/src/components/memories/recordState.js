// Pure helper: which published-record control a memory row shows.
// Order: imported (someone else's record, withdrawn or not), withdrawn record, published record (edited, no longer shared, patchable), legacy pin (Publish as record only when shared, as the server requires), shared and
// publishable, shared but not available, nothing.
import { SHARED, scopeOf } from './memoryScope.js';

// First 8 characters of an author key, for badges
export const shortAuthor = author => `${String(author ?? '').slice(0, 8)}…`;

export const recordState = (memory, status) => {
  const available = Boolean(status?.available);
  const shared = scopeOf(memory) === SHARED;
  const record = memory?.record;
  // Someone else's record: never patched, withdrawn or published from here
  if (record?.imported && record.withdrawnAt) {
    return {
      kind: 'imported-withdrawn',
      cid: record.head,
      at: record.withdrawnAt,
      kept: Boolean(record.kept),
    };
  }
  if (record?.imported) return { kind: 'imported', cid: record.head, author: record.author };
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
