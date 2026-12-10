class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

// Express 4 does not catch async rejections; forward them to the error handler.
const asyncRoute = (fn) => (req, res, next) =>
  Promise.resolve().then(() => fn(req, res, next)).catch(next)

module.exports = { HttpError, asyncRoute }
