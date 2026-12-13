// Pure helper: which published-record control a memory row shows.
// Order: imported (someone else's record, withdrawn or not), withdrawn record (Publish again when shared and
// available), published record (edited, no longer shared, patchable), legacy pin (Publish as record only when shared, as the server requires), shared and
// publishable, shared but not available, nothing. A memory with the record source came from someone else's record:
// it is never offered Publish, even when its record pointers are missing.
// Also what the memory inbox shows when reviewing a record item (fieldText, correctionChanges, correctionLines,
// recordFields) and the CID its import form sends (importCidOf).
import { SHARED, scopeOf } from './memoryScope.js';
import { lineDiff } from './lineDiff.js';

// The source of a memory imported from someone else's record (the server's RECORD_SOURCE)
const RECORD_SOURCE = 'record';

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
  // Publish again (a new record) only while shared and publishing is available, as the server requires
  if (record?.withdrawnAt) {
    return {
      kind: 'withdrawn',
      cid: record.head,
      at: record.withdrawnAt,
      canRepublish: shared && available,
    };
  }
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
  if (memory?.source === RECORD_SOURCE) return { kind: 'none' };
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

// A field of a memory as plain text for the inbox review: tags joined, an empty value as (none)
export const fieldText = value => {
  const text = Array.isArray(value) ? value.join(', ') : String(value ?? '');
  return text || '(none)';
};

const REVIEWED = [
  ['context', 'Context'],
  ['category', 'Category'],
  ['tags', 'Tags'],
  ['importance', 'Importance'],
];
const sameValue = (a, b) =>
  Array.isArray(a) || Array.isArray(b)
    ? fieldText([...(a ?? [])].sort()) === fieldText([...(b ?? [])].sort())
    : fieldText(a) === fieldText(b);

// What a correction changes besides the text: each reviewed field the memory has now (`previous`) that differs
// from what approving would write (`now`). A field `previous` lacks (an item held before it was kept) is skipped.
export const correctionChanges = (previous, now) =>
  REVIEWED.filter(
    ([key]) => previous && key in previous && !sameValue(previous[key], now[key])
  ).map(([key, field]) => ({ field, was: fieldText(previous[key]), now: fieldText(now[key]) }));

// The text diff of a correction: none when the text (as it would be saved, trimmed) is what the memory has now
export const correctionLines = (previousText, text) => {
  const next = String(text ?? '').trim();
  return (previousText ?? '') === next ? [] : lineDiff(previousText, next);
};

// The fields of a record item shown under its text: context only when there is one, then tags and importance
export const recordFields = proposed => [
  ...(proposed?.context ? [{ key: 'context', label: 'Context', text: proposed.context }] : []),
  { key: 'tags', label: 'Tags', text: fieldText(proposed?.tags) },
  { key: 'importance', label: 'Importance', text: fieldText(proposed?.importance) },
];

// The CID the import form sends: the typed value trimmed, or null when there is nothing to import
export const importCidOf = value => String(value ?? '').trim() || null;
