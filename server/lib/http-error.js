// Throw from a route or service to answer with that status and message (middleware/error-handler.js).
class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

module.exports = { HttpError }
