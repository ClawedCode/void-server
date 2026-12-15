// Rate limits for the federation routes: one for every route, stricter ones for memory imports and for
// anonymous balance lookups (each may ask the Solana RPC)

const rateLimit = require('express-rate-limit');

// Rate limiting configuration (can be overridden via environment variables)
// Bounded env var parser to prevent DoS via misconfiguration
function boundedInt(envVar, defaultVal, min, max) {
  const val = parseInt(process.env[envVar], 10);
  if (isNaN(val)) return defaultVal;
  return Math.max(min, Math.min(max, val));
}

const RATE_LIMIT_WINDOW_MS = boundedInt('FEDERATION_RATE_LIMIT_WINDOW_MS', 60000, 1000, 3600000); // 1 minute
const RATE_LIMIT_MAX = boundedInt('FEDERATION_RATE_LIMIT_MAX', 60, 1, 1000); // 60 requests per window
const RATE_LIMIT_MEMORY_MAX = boundedInt('FEDERATION_RATE_LIMIT_MEMORY_MAX', 10, 1, 100); // 10 memory ops per window

// General rate limiter for federation routes
// Uses default IP-based key generator which handles IPv6 properly
const federationRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    console.log(`⚠️ Federation rate limit exceeded for ${req.ip}`);
    res.status(429).json({
      success: false,
      error: 'Too many requests. Please slow down.',
      retryAfter: Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)
    });
  }
});

// Stricter rate limiter for memory operations
const memoryOperationRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MEMORY_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    console.log(`⚠️ Memory operation rate limit exceeded for ${req.ip}`);
    res.status(429).json({
      success: false,
      error: 'Too many memory operations. Please slow down.',
      retryAfter: Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)
    });
  }
});

// Sample file fetches (GET /audio/samples/:sha256), per verified peer rather than per address, on top of
// the general limit: each answer may be a file of up to 16 MiB
const audioSampleRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  // Runs after the trust gate, which sets federationPeer for a peer; admin and local callers share one key
  keyGenerator: (req) => `peer:${req.federationPeer?.serverId || 'local'}`,
  handler: (req, res) => {
    console.log(`⚠️ Sample fetch rate limit exceeded for ${req.federationPeer?.serverId || 'a local caller'}`);
    res.status(429).json({
      success: false,
      error: 'Too many sample file requests. Please slow down.',
      retryAfter: Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)
    });
  }
});

// Anonymous balance lookups (GET /token-gate/check): each new wallet is an RPC call, and a caller that
// keeps the RPC rate-limited makes every balance read fail
const BALANCE_CHECK_MAX = 10;
const balanceCheckRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: BALANCE_CHECK_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    console.log(`⚠️ Balance check rate limit exceeded for ${req.ip}`);
    res.status(429).json({
      success: false,
      error: 'Too many balance checks. Please slow down.',
      retryAfter: Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)
    });
  }
});

// The general limit, also applied per sender to sealed messages the relay hub delivers (relay-client-service.js)
const FEDERATION_RATE_LIMIT = Object.freeze({ windowMs: RATE_LIMIT_WINDOW_MS, max: RATE_LIMIT_MAX });

module.exports = { FEDERATION_RATE_LIMIT, federationRateLimiter, memoryOperationRateLimiter, audioSampleRateLimiter, balanceCheckRateLimiter, BALANCE_CHECK_MAX };
