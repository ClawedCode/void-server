// Outbound sender with a dry-run mode that cannot send. createSender picks one of two builders; the
// dry-run builder is never given the real send function, so no flag check, bug or caller can reach it from
// a dry-run sender. Dry run is the default: only `dryRun: false` (the boolean) builds a live sender.
const DEFAULT_MAX_OUTBOX = 200

// Records each message (newest maxOutbox kept, in memory) for the operator to review.
const createDryRunSender = ({ now, maxOutbox }) => {
  let outbox = []
  return {
    dryRun: true,
    send: async (message) => {
      outbox = [...outbox, { at: now().toISOString(), message }].slice(-maxOutbox)
      return { sent: false, dryRun: true }
    },
    outbox: () => [...outbox],
    clear: () => { outbox = [] }
  }
}

const createLiveSender = (send) => ({
  dryRun: false,
  send: (message) => send(message),
  outbox: () => [],
  clear: () => {}
})

const createSender = ({ send, dryRun = true, now = () => new Date(), maxOutbox = DEFAULT_MAX_OUTBOX } = {}) => {
  if (dryRun !== false) return createDryRunSender({ now, maxOutbox })
  if (typeof send !== 'function') throw new TypeError('a live sender needs a send function')
  return createLiveSender(send)
}

module.exports = { createSender }
