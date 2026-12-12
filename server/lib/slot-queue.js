// Time-slotted job queue: pure state functions for sequenced plugin work (renders, imports).
// Nothing here reads the clock or the disk; every call that needs the time takes `now` (ms), and
// every change returns a new queue (the one passed in is never modified).
//
// Queue: { version: 1, slotMs, retry: { baseMs, factor, capMs, maxAttempts }, items: [...] }
// Item:  { id, payload, scheduledFor, slotAt, status, attempts, nextAttemptAt, lastError, finishedAt }
//
//   - scheduledFor is the time the caller asked for (ISO) or null. A timed item runs at that time.
//   - slotAt is when the item runs: its scheduledFor, or for an untimed item the slot it was given.
//     An untimed item gets the first slot after the last untimed slot in use that does not overlap
//     another queued or running item, never earlier than the next slot boundary from now.
//   - status: queued -> running (start) -> done (complete) or back to queued with a retry delay
//     (fail), failed once maxAttempts runs have failed. retry() puts a failed or running item back.
//   - items are kept sorted by slotAt (ties in insertion order).
const { HttpError } = require('./http-error');
const { isSafeId } = require('./safe-path');

const VERSION = 1;
const MIN_SLOT_MS = 1000;
const MAX_SLOT_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ITEMS = 1000;
const MAX_DONE = 50;
const MAX_PAYLOAD_BYTES = 16 * 1024;
const MAX_ERROR_LENGTH = 500;
const MAX_TIME_MS = 8.64e15; // the largest time a Date can hold
const STATUSES = ['queued', 'running', 'done', 'failed'];
const ACTIVE = new Set(['queued', 'running']);
const DEFAULT_RETRY = { baseMs: 60_000, factor: 2, capMs: 60 * 60_000, maxAttempts: 5 };
const RETRY_KEYS = Object.keys(DEFAULT_RETRY);
const ITEM_INPUT_KEYS = new Set(['id', 'payload', 'scheduledFor']);

const bad = (message) => new HttpError(400, message);
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const iso = (ms) => new Date(ms).toISOString();
const ms = (time) => Date.parse(time);

const checkNow = (now) => {
  if (!Number.isFinite(now) || Math.abs(now) > MAX_TIME_MS) throw bad('now must be a time in milliseconds');
  return now;
};

const checkInt = (value, label, min, max) => {
  if (!Number.isInteger(value) || value < min || value > max) throw bad(`${label} must be a whole number from ${min} to ${max}`);
  return value;
};

const checkRetry = (retry = {}) => {
  if (!isPlainObject(retry)) throw bad('retry must be an object');
  const unknown = Object.keys(retry).filter(key => !RETRY_KEYS.includes(key));
  if (unknown.length) throw bad(`Unknown retry option: ${unknown.join(', ')}`);
  const policy = { ...DEFAULT_RETRY, ...retry };
  checkInt(policy.baseMs, 'retry.baseMs', 1, MAX_SLOT_MS);
  if (typeof policy.factor !== 'number' || !(policy.factor >= 1 && policy.factor <= 10)) throw bad('retry.factor must be from 1 to 10');
  checkInt(policy.capMs, 'retry.capMs', policy.baseMs, MAX_SLOT_MS);
  checkInt(policy.maxAttempts, 'retry.maxAttempts', 1, 100);
  return policy;
};

const createQueue = ({ slotMs, retry } = {}) => ({
  version: VERSION,
  slotMs: checkInt(slotMs, 'slotMs', MIN_SLOT_MS, MAX_SLOT_MS),
  retry: checkRetry(retry),
  items: []
});

const toTime = (value) => {
  const time = typeof value === 'string' ? ms(value) : value;
  if (typeof time !== 'number' || !Number.isFinite(time) || Math.abs(time) > MAX_TIME_MS) {
    throw bad('scheduledFor must be an ISO time, a time in milliseconds or null');
  }
  return iso(time);
};

// A deep copy of a JSON payload, at most MAX_PAYLOAD_BYTES once serialized
const copyPayload = (payload = null) => {
  let text;
  // JSON.stringify throws on circular structures and BigInt values
  try { text = JSON.stringify(payload); } catch { text = undefined; }
  if (text === undefined) throw bad('payload must be JSON');
  if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) throw bad(`payload must be at most ${MAX_PAYLOAD_BYTES} bytes as JSON`);
  return JSON.parse(text);
};

const sortItems = (items) => [...items].sort((a, b) => ms(a.slotAt) - ms(b.slotAt));

const find = (queue, id) => {
  const item = queue.items.find(i => i.id === id);
  if (!item) throw new HttpError(404, 'No such item in this queue');
  return item;
};

const replace = (queue, id, changes) => ({
  ...queue,
  items: sortItems(queue.items.map(i => (i.id === id ? { ...i, ...changes } : i)))
});

const ceilToSlot = (now, slotMs) => Math.ceil(now / slotMs) * slotMs;

/**
 * Slot times for `count` untimed items placed one after another from `start`. Each slot is pushed
 * past any obstacle (an active item's slotAt) it would overlap, so the result never collides with one.
 */
const layOut = (count, start, slotMs, obstacles) => {
  const blocked = [...obstacles].sort((a, b) => a - b);
  const result = [];
  let next = start;
  for (let n = 0; n < count; n++) {
    let slot = next;
    for (const t of blocked) {
      if (Math.abs(slot - t) < slotMs) slot = t + slotMs;
    }
    result.push(slot);
    next = slot + slotMs;
  }
  return result;
};

const isActive = (item) => ACTIVE.has(item.status);
const isUntimed = (item) => item.scheduledFor === null;

// The slot a new untimed item would get (items in `exclude` are ignored)
const nextFreeSlot = (queue, now, exclude = new Set()) => {
  const active = queue.items.filter(i => isActive(i) && !exclude.has(i.id));
  const lastUntimed = Math.max(-Infinity, ...active.filter(isUntimed).map(i => ms(i.slotAt)));
  const start = Math.max(ceilToSlot(now, queue.slotMs), lastUntimed + queue.slotMs);
  return layOut(1, start, queue.slotMs, active.map(i => ms(i.slotAt)))[0];
};

const enqueue = (queue, input, now) => {
  checkNow(now);
  if (!isPlainObject(input)) throw bad('item must be an object');
  const unknown = Object.keys(input).filter(key => !ITEM_INPUT_KEYS.has(key));
  if (unknown.length) throw bad(`Unknown item field: ${unknown.join(', ')}`);
  if (!isSafeId(input.id)) throw bad('item id must be 1-80 letters, digits, _ or -');
  const scheduledFor = input.scheduledFor === undefined || input.scheduledFor === null ? null : toTime(input.scheduledFor);
  const payload = copyPayload(input.payload);
  if (queue.items.some(i => i.id === input.id)) throw new HttpError(409, `Item ${input.id} is already in this queue`);
  if (queue.items.length >= MAX_ITEMS) throw new HttpError(409, `The queue is full (${MAX_ITEMS} items); remove finished items first`);

  const item = {
    id: input.id,
    payload,
    scheduledFor,
    slotAt: scheduledFor ?? iso(nextFreeSlot(queue, now)),
    status: 'queued',
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    finishedAt: null
  };
  return { queue: { ...queue, items: sortItems([...queue.items, item]) }, item };
};

// Untimed queued items in slot order: the ones reorder() moves
const reorderableIds = (queue) => queue.items.filter(i => i.status === 'queued' && isUntimed(i)).map(i => i.id);

const reorder = (queue, ids, now) => {
  checkNow(now);
  const current = reorderableIds(queue);
  const valid = Array.isArray(ids) && ids.length === current.length && new Set(ids).size === ids.length &&
    ids.every(id => current.includes(id));
  if (!valid) throw bad('ids must list every untimed queued item exactly once');
  if (!ids.length) return queue;

  const moving = new Set(ids);
  const earliest = Math.min(...queue.items.filter(i => moving.has(i.id)).map(i => ms(i.slotAt)));
  const obstacles = queue.items.filter(i => isActive(i) && !moving.has(i.id)).map(i => ms(i.slotAt));
  const slots = layOut(ids.length, Math.max(earliest, ceilToSlot(now, queue.slotMs)), queue.slotMs, obstacles);
  const slotOf = new Map(ids.map((id, n) => [id, iso(slots[n])]));
  return {
    ...queue,
    items: sortItems(queue.items.map(i => (slotOf.has(i.id) ? { ...i, slotAt: slotOf.get(i.id) } : i)))
  };
};

const isDue = (item, now) => item.status === 'queued' && ms(item.slotAt) <= now &&
  (item.nextAttemptAt === null || ms(item.nextAttemptAt) <= now);

const due = (queue, now) => {
  checkNow(now);
  return queue.items.filter(i => isDue(i, now)).map(i => ({ ...i }));
};

const requireStatus = (item, statuses, wording) => {
  if (!statuses.includes(item.status)) throw new HttpError(409, `Item ${item.id} is not ${wording}`);
  return item;
};

const start = (queue, id, now) => {
  checkNow(now);
  const item = requireStatus(find(queue, id), ['queued'], 'queued');
  return replace(queue, id, { status: 'running', attempts: item.attempts + 1, nextAttemptAt: null });
};

// The wait after the attempt-th failed run: baseMs * factor^(attempt - 1), at most capMs
const retryDelayMs = (retry, attempt) => Math.min(retry.capMs, Math.round(retry.baseMs * retry.factor ** (attempt - 1)));

// Completed items past the most recent MAX_DONE are dropped
const pruneDone = (queue) => {
  const done = queue.items.filter(i => i.status === 'done').sort((a, b) => ms(b.finishedAt) - ms(a.finishedAt));
  if (done.length <= MAX_DONE) return queue;
  const dropped = new Set(done.slice(MAX_DONE).map(i => i.id));
  return { ...queue, items: queue.items.filter(i => !dropped.has(i.id)) };
};

const complete = (queue, id, now) => {
  checkNow(now);
  requireStatus(find(queue, id), ['running'], 'running');
  return pruneDone(replace(queue, id, { status: 'done', lastError: null, finishedAt: iso(now) }));
};

const errorText = (error) => String(error?.message ?? error ?? 'Failed').slice(0, MAX_ERROR_LENGTH);

const fail = (queue, id, error, now) => {
  checkNow(now);
  const item = requireStatus(find(queue, id), ['running'], 'running');
  const lastError = errorText(error);
  if (item.attempts >= queue.retry.maxAttempts) {
    return replace(queue, id, { status: 'failed', lastError, nextAttemptAt: null, finishedAt: iso(now) });
  }
  return replace(queue, id, { status: 'queued', lastError, nextAttemptAt: iso(now + retryDelayMs(queue.retry, item.attempts)) });
};

const retry = (queue, id, now) => {
  checkNow(now);
  const item = requireStatus(find(queue, id), ['failed', 'running'], 'failed or running');
  return replace(queue, id, {
    status: 'queued',
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    finishedAt: null,
    slotAt: item.scheduledFor ?? iso(nextFreeSlot(queue, now, new Set([id])))
  });
};

const remove = (queue, id) => {
  find(queue, id);
  return { ...queue, items: queue.items.filter(i => i.id !== id) };
};

const counts = (queue) => Object.fromEntries(STATUSES.map(s => [s, queue.items.filter(i => i.status === s).length]));

const isTimeOrNull = (value) => value === null || (typeof value === 'string' && Number.isFinite(ms(value)));

const isStoredItem = (i) => isPlainObject(i) && isSafeId(i.id) && STATUSES.includes(i.status) &&
  Number.isInteger(i.attempts) && i.attempts >= 0 && typeof i.slotAt === 'string' && Number.isFinite(ms(i.slotAt)) &&
  [i.scheduledFor, i.nextAttemptAt, i.finishedAt].every(isTimeOrNull) && (i.lastError === null || typeof i.lastError === 'string');

// A queue read back from disk, checked; throws HttpError(400) when it is not one
const loadQueue = (raw) => {
  if (!isPlainObject(raw) || raw.version !== VERSION) throw bad('Not a queue file (version 1)');
  if (!Array.isArray(raw.items) || !raw.items.every(isStoredItem)) throw bad('Queue file has invalid items');
  return { ...createQueue({ slotMs: raw.slotMs, retry: raw.retry }), items: sortItems(raw.items) };
};

module.exports = {
  createQueue,
  loadQueue,
  enqueue,
  reorder,
  reorderableIds,
  due,
  start,
  complete,
  fail,
  retry,
  remove,
  counts,
  retryDelayMs,
  MAX_ITEMS,
  MAX_DONE,
  MAX_PAYLOAD_BYTES,
  MAX_ERROR_LENGTH
};
