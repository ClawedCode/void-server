// Errors with an HTTP status; the core error handler answers { success: false, error } with err.status.
const httpError = (status, message) => Object.assign(new Error(message), { status })

module.exports = { httpError }
