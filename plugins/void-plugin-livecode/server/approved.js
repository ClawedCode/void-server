// The approved list: suggestions the operator approved, in a time-slotted queue ("approved", one slot a
// minute) through the queue capability. This is what later parts of the plugin (the models that act on
// suggestions) take work from: due() lists the items whose slot has come, then start(id) and complete(id) or
// fail(id, error). The queue is opened on first use, so loading the plugin never touches the queue store.
const QUEUE = 'approved'
const SLOT_MS = 60_000

function createApprovedList (queue) {
  let opening = null
  const handle = () => {
    opening ??= queue.open(QUEUE, { slotMs: SLOT_MS }).catch(err => { opening = null; throw err })
    return opening
  }

  return {
    // suggestion: { id, text, name, signals, sessionId, edited, submittedAt }; resolves to the queue item
    add: async ({ id, ...payload }) => (await handle()).enqueue({ id, payload: { ...payload, approvedAt: new Date().toISOString() } }),
    list: async () => (await (await handle()).get()).items,
    due: async () => (await handle()).due(),
    start: async (id) => (await handle()).start(id),
    complete: async (id) => (await handle()).complete(id),
    fail: async (id, error) => (await handle()).fail(id, error)
  }
}

module.exports = { createApprovedList, QUEUE, SLOT_MS }
