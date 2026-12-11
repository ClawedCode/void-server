// Errors with an HTTP status, read by the core error handler (err.status): plugin modules stay free of ctx.
const withStatus = (status) => (message) => Object.assign(new Error(message), { status })

module.exports = {
  bad: withStatus(400),
  notFound: withStatus(404),
  conflict: withStatus(409)
}
