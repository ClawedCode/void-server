// Express 4 calls route handlers and middleware without looking at what they return, so a rejected promise
// from an async handler (any failing await, such as a service that is down) never reached next(err): it
// became an unhandled rejection, which stops the Node process. Loading this module once, before any
// router handles a request, forwards those rejections to next(err), where the JSON error handler
// (server/middleware/error-handler.js) answers. Express 5 does the same natively.
const Layer = require('express/lib/router/layer')

const PATCHED = Symbol.for('void.asyncRoutes')

if (!Layer.prototype[PATCHED]) {
  // Same contract as Express's own handle_request, plus the returned promise.
  Layer.prototype.handle_request = function handleRequest (req, res, next) {
    const fn = this.handle
    if (fn.length > 3) return next() // an error handler: not for a normal request
    let result
    try {
      result = fn(req, res, next)
    } catch (err) {
      return next(err)
    }
    if (typeof result?.then === 'function') {
      result.then(undefined, err => next(err ?? new Error('Route handler rejected without a reason')))
    }
  }
  Layer.prototype[PATCHED] = true
}
