// Express 4 does not catch a rejected async handler: the request hangs and Node reports an unhandled rejection.
// asyncRoute turns any throw or rejection into a 500 JSON answer instead. The home directory is redacted from the
// message, and a corrupt ai-providers.json keeps its CONFIG_CORRUPT code so the client can say what to fix.
const { redactHome } = require('../services/ai/jobs');
const { scrub } = require('./scrub');

// Home directory and secrets (server/lib/scrub.js) removed.
const safeMessage = (err) => scrub(redactHome(err?.message || String(err)));

const errorBody = (err) => ({
  success: false,
  ...(err?.code === 'CONFIG_CORRUPT' ? { code: 'CONFIG_CORRUPT' } : {}),
  error: safeMessage(err),
});

const sendError = (req, res, err) => {
  const id = req.id ? ` (request ${req.id})` : '';
  console.log(`❌ ${req.method} ${req.originalUrl || req.url} failed${id}: ${safeMessage(err)}`);
  if (res.headersSent) {
    // A stream already started (SSE): just close it.
    if (!res.writableEnded) res.end();
    return;
  }
  res.status(500).json(errorBody(err));
};

const asyncRoute = (fn) => (req, res, next) =>
  Promise.resolve().then(() => fn(req, res, next)).catch((err) => sendError(req, res, err));

module.exports = { asyncRoute, errorBody };
