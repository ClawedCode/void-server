// Tags every request with an id (req.id and the X-Request-Id response header) so a client report
// and a server log line can be matched. An incoming X-Request-Id is kept only when it is a short
// plain token (it ends up in log lines); otherwise a random UUID is used.
const crypto = require('crypto')

const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/

const requestId = (req, res, next) => {
  const incoming = req.get('X-Request-Id')
  req.id = incoming && SAFE_ID.test(incoming) ? incoming : crypto.randomUUID()
  res.setHeader('X-Request-Id', req.id)
  next()
}

module.exports = { requestId }
