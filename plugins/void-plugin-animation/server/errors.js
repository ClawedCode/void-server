// Errors with an HTTP status (err.status, read by the plugin router and the core error handler), so
// modules stay free of ctx. extra fields (line, origin, reasons) are passed to the client as they are.
const withStatus = (status) => (message, extra = {}) => Object.assign(new Error(message), { status }, extra)

module.exports = {
  bad: withStatus(400),
  notFound: withStatus(404),
  conflict: withStatus(409),
  unprocessable: withStatus(422)
}
