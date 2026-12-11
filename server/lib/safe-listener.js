// EventEmitter ignores what a listener returns, so a rejected async listener becomes an unhandled
// rejection, which stops the Node process. safeListener wraps one: a throw or rejection is logged
// with the label and, when given, passed to onError(err, ...args) so the caller can report it.
const safeListener = (label, fn, { onError } = {}) => (...args) => {
  const logFailure = (err) => console.log(`❌ ${label} failed: ${err?.message || String(err)}`)
  Promise.resolve()
    .then(() => fn(...args))
    .catch((err) => {
      logFailure(err)
      return onError?.(err, ...args)
    })
    .catch(logFailure)
}

module.exports = { safeListener }
