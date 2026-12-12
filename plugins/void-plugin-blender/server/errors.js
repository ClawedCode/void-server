// Status errors built with ctx.lib.HttpError (the core error handler answers with err.status). The plugin
// entry binds ctx.lib once with useCore, so modules can throw them without holding ctx.
let HttpError = null
let isSafeId = null

const useCore = (lib) => {
  HttpError = lib.HttpError
  isSafeId = lib.isSafeId
}

const withStatus = (status) => (message) => {
  if (!HttpError) throw new Error('void-plugin-blender: core helpers are not bound; the plugin entry calls useCore(ctx.lib)')
  return new HttpError(status, message)
}

const bad = withStatus(400)

// value when it is a safe id (ctx.lib.isSafeId), else a 400 naming the field
const safeId = (value, label) => {
  if (!isSafeId(value)) throw bad(`${label} must be 1-80 letters, digits, _ or -`)
  return value
}

module.exports = {
  useCore,
  safeId,
  bad,
  notFound: withStatus(404),
  conflict: withStatus(409),
  tooLarge: withStatus(413),
  unsupported: withStatus(415),
  unprocessable: withStatus(422),
  tooMany: withStatus(429),
  failed: withStatus(502),
  unavailable: withStatus(503)
}
