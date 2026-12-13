// Pure helpers for the patch editor of an own record no memory points at (RecordHistory): the form filled from the
// current version, and the fields a patch changes. The limits are the server's record limits
// (server/services/memory-inbox.js LIMITS); the server checks them again.
const MAX_TEXT = 4000;
const MAX_CONTEXT = 1000;
const MAX_TAGS = 20;
const MAX_TAG = 50;
const CATEGORY = /^[a-z][a-z0-9_-]{0,31}$/;

// The editor's fields, as text, from a version's memory snapshot
export const patchFormOf = memory => ({
  text: memory?.text ?? '',
  context: memory?.context ?? '',
  category: memory?.category ?? '',
  tags: (memory?.tags ?? []).join(', '),
  importance: memory?.importance === undefined ? '' : String(memory.importance),
});

// Tags typed as a comma-separated list: trimmed, without empty ones or duplicates, sorted like a record's
export const tagsOf = text =>
  [
    ...new Set(
      String(text ?? '')
        .split(',')
        .map(tag => tag.trim())
        .filter(Boolean)
    ),
  ].sort();

const problemOf = next => {
  if (!next.text) return 'The text cannot be empty.';
  if (next.text.length > MAX_TEXT) return `The text can be at most ${MAX_TEXT} characters.`;
  if (next.context.length > MAX_CONTEXT)
    return `The context can be at most ${MAX_CONTEXT} characters.`;
  if (!CATEGORY.test(next.category))
    return 'The category must be a lowercase label such as social.';
  if (next.tags.length > MAX_TAGS) return `At most ${MAX_TAGS} tags.`;
  if (next.tags.some(tag => tag.length > MAX_TAG))
    return `A tag can be at most ${MAX_TAG} characters.`;
  if (!Number.isFinite(next.importance) || next.importance < 0 || next.importance > 1) {
    return 'Importance must be a number from 0 to 1.';
  }
  return null;
};

// What the patch sends as `memory`: only the fields that differ from the current version. `problem` is a sentence
// for the owner when the form cannot be sent (invalid, or nothing changed), else null.
export const patchFieldsOf = (current, form) => {
  const importance = String(form.importance ?? '').trim();
  const next = {
    text: String(form.text ?? '').trim(),
    context: String(form.context ?? '').trim(),
    category: String(form.category ?? '').trim(),
    tags: tagsOf(form.tags),
    importance: importance === '' ? NaN : Number(importance),
  };
  const problem = problemOf(next);
  if (problem) return { memory: null, problem };
  const memory = {};
  for (const key of ['text', 'context', 'category', 'importance']) {
    if (next[key] !== (current?.[key] ?? '')) memory[key] = next[key];
  }
  if (next.tags.join('\n') !== [...(current?.tags ?? [])].sort().join('\n')) {
    memory.tags = next.tags;
  }
  if (Object.keys(memory).length === 0) {
    return { memory: null, problem: 'Nothing has changed from the current version.' };
  }
  return { memory, problem: null };
};
