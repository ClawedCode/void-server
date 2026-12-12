/**
 * Plugin Queue
 *
 * ctx.services.queue for plugins that declare the "queue" capability: time-slotted queues kept in
 * data/queues/<plugin-name>/<name>.json. The owner is always the plugin, so a plugin can only open,
 * list or delete its own queues; queue names must match ^[A-Za-z0-9_-]{1,80}$. Errors passed to
 * fail() are scrubbed of secrets before they are stored (the owner sees them on the Jobs page).
 */
const { scrub } = require('../../lib/scrub');
const { getSlotQueueStore } = require('../slot-queue-store');

function createPluginQueue(store = getSlotQueueStore(), pluginName) {
  const handle = (name) => ({
    name,
    get: () => store.get(pluginName, name),
    enqueue: (input) => store.enqueue(pluginName, name, input),
    due: () => store.due(pluginName, name),
    start: (id) => store.start(pluginName, name, id),
    complete: (id) => store.complete(pluginName, name, id),
    fail: (id, error) => store.fail(pluginName, name, id, scrub(String(error?.message ?? error ?? 'Failed'))),
    retry: (id) => store.retry(pluginName, name, id),
    remove: (id) => store.remove(pluginName, name, id),
    reorder: (ids) => store.reorder(pluginName, name, ids)
  });

  return {
    // Creates the queue (or applies new settings to it) and resolves to a handle for it
    open: async (name, options) => {
      await store.open(pluginName, name, options);
      return handle(name);
    },
    list: () => store.list(pluginName),
    delete: (name) => store.drop(pluginName, name)
  };
}

module.exports = { createPluginQueue };
