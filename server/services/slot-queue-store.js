/**
 * Slot queue store
 *
 * Time-slotted queues (server/lib/slot-queue.js) kept as one JSON file each:
 * data/queues/<owner>/<name>.json (0600, written atomically). The owner is a plugin name; owner and
 * queue names must match ^[A-Za-z0-9_-]{1,80}$, so a path never leaves the queues directory. Every
 * change is a serialized read-modify-write of its file (updateJson), so concurrent calls never lose
 * an item. Plugins reach their own queues through the `queue` capability (plugin-queue.js); the owner
 * through /api/queues.
 */
const fsp = require('fs').promises;
const path = require('path');
const { dataPath } = require('../utils/data-dir');
const { readJson, updateJson } = require('../lib/atomic-json');
const { assertSafeId, isSafeId, resolveInside } = require('../lib/safe-path');
const { HttpError } = require('../lib/http-error');
const slotQueue = require('../lib/slot-queue');

const FILE_MODE = 0o600;

const readDir = (dir) => fsp.readdir(dir, { withFileTypes: true }).catch((err) => {
  if (err.code === 'ENOENT') return [];
  throw err;
});

function createSlotQueueStore({ dir = dataPath('queues'), now = Date.now } = {}) {
  const fileFor = (owner, name) => {
    assertSafeId(owner, 'queue owner');
    assertSafeId(name, 'queue name');
    return resolveInside(dir, owner, `${name}.json`);
  };

  const view = (owner, name, queue) => ({ owner, name, slotMs: queue.slotMs, retry: queue.retry, items: queue.items });

  const read = async (owner, name) => {
    const raw = await readJson(fileFor(owner, name), null);
    return raw === null ? null : slotQueue.loadQueue(raw);
  };

  // Creates the queue, or takes new settings for an existing one (its items stay)
  const open = async (owner, name, options) => {
    const config = slotQueue.createQueue(options);
    const next = await updateJson(fileFor(owner, name), null, (raw) => (
      raw === null ? config : { ...config, items: slotQueue.loadQueue(raw).items }
    ), { mode: FILE_MODE });
    return view(owner, name, next);
  };

  const get = async (owner, name) => {
    const queue = await read(owner, name);
    return queue && view(owner, name, queue);
  };

  // Applies change(queue, now) -> queue to an existing queue and returns the updated view
  const change = async (owner, name, fn) => {
    const next = await updateJson(fileFor(owner, name), null, (raw) => {
      if (raw === null) throw new HttpError(404, 'No such queue');
      return fn(slotQueue.loadQueue(raw), now());
    }, { mode: FILE_MODE });
    return view(owner, name, next);
  };

  const enqueue = async (owner, name, input) => {
    let item;
    await change(owner, name, (queue, at) => {
      const result = slotQueue.enqueue(queue, input, at);
      item = result.item;
      return result.queue;
    });
    return item;
  };

  const due = async (owner, name) => {
    const queue = await read(owner, name);
    if (!queue) throw new HttpError(404, 'No such queue');
    return slotQueue.due(queue, now());
  };

  const summary = (owner, name, queue) => ({ owner, name, slotMs: queue.slotMs, counts: slotQueue.counts(queue) });

  // Summaries of every queue, or of one owner's; a file that cannot be read is logged and skipped
  const list = async (owner) => {
    const owners = owner === undefined
      ? (await readDir(dir)).filter(e => e.isDirectory() && isSafeId(e.name)).map(e => e.name).sort()
      : [assertSafeId(owner, 'queue owner')];
    const perOwner = await Promise.all(owners.map(async (o) => {
      const names = (await readDir(path.join(dir, o)))
        .filter(e => e.isFile() && e.name.endsWith('.json') && isSafeId(e.name.slice(0, -5)))
        .map(e => e.name.slice(0, -5))
        .sort();
      const queues = await Promise.all(names.map(name => read(o, name).then(
        queue => queue && summary(o, name, queue),
        (err) => { console.log(`⚠️ Skipping queue ${o}/${name}: ${err.message}`); return null; }
      )));
      return queues.filter(Boolean);
    }));
    return perOwner.flat();
  };

  // Deletes the queue file; false when there was none
  const drop = async (owner, name) => fsp.unlink(fileFor(owner, name)).then(() => true, (err) => {
    if (err.code === 'ENOENT') return false;
    throw err;
  });

  return {
    open,
    get,
    list,
    drop,
    enqueue,
    due,
    reorder: (owner, name, ids) => change(owner, name, (queue, at) => slotQueue.reorder(queue, ids, at)),
    start: (owner, name, id) => change(owner, name, (queue, at) => slotQueue.start(queue, id, at)),
    complete: (owner, name, id) => change(owner, name, (queue, at) => slotQueue.complete(queue, id, at)),
    fail: (owner, name, id, error) => change(owner, name, (queue, at) => slotQueue.fail(queue, id, error, at)),
    retry: (owner, name, id) => change(owner, name, (queue, at) => slotQueue.retry(queue, id, at)),
    remove: (owner, name, id) => change(owner, name, (queue) => slotQueue.remove(queue, id))
  };
}

let shared = null;
const getSlotQueueStore = () => {
  if (!shared) shared = createSlotQueueStore();
  return shared;
};

module.exports = { createSlotQueueStore, getSlotQueueStore };
