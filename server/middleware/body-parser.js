// App-wide JSON body parser, registered before every route (federation auth reads the parsed body).
// Core routes keep express's 100 kB default unless CORE_BODY_LIMITS lists them; requests under a
// loaded plugin's apiPath use that plugin's manifest bodyLimit when it declares one (getPlugins lists
// them: plugin-loader's getLoadedPlugins in the app).

// Byte count from an env var, clamped to [min, max]; the default when unset or not a number
const boundedBytes = (envVar, defaultVal, min, max) => {
  const val = parseInt(process.env[envVar], 10);
  return Number.isNaN(val) ? defaultVal : Math.max(min, Math.min(max, val));
};

const MB = 1024 * 1024;
const FEDERATION_MAX_BODY_SIZE = boundedBytes('FEDERATION_MAX_BODY_SIZE', 5 * MB, 1024, 100 * MB);
const FEDERATION_MAX_MEMORY_IMPORT_SIZE = boundedBytes('FEDERATION_MAX_MEMORY_IMPORT_SIZE', 10 * MB, 1024, 100 * MB);

// Core routes whose JSON body cap differs from express's 100 kB default
const CORE_BODY_LIMITS = [
  // The owner's dashboard layout: at most 100 short entries (server/services/dashboard-layout.js)
  { prefix: '/api/dashboard/layout', limit: '16kb' },
  // Render requests carry up to 200 kB of code (server/lib/media-render/validate.js), JSON-escaped
  { prefix: '/api/media/renders', limit: '1mb' },
  // Audio code checks, live-player previews and library tracks carry up to 200 kB of code
  // (server/lib/audio-render/validate.js)
  { prefix: '/api/audio/render/check', limit: '1mb' },
  { prefix: '/api/audio/engines', limit: '1mb' },
  { prefix: '/api/audio/library', limit: '1mb' },
  // An init image (at most 10 MiB, base64) and an uploaded ComfyUI workflow
  { prefix: '/api/imagegen/generate', limit: '16mb' },
  { prefix: '/api/imagegen/config', limit: '1mb' },
  // Peer exports and messages (docs/FEDERATION.md, Payload Size Limits)
  { prefix: '/api/federation/memories/import', limit: FEDERATION_MAX_MEMORY_IMPORT_SIZE },
  { prefix: '/api/federation/gated/memories/import', limit: FEDERATION_MAX_MEMORY_IMPORT_SIZE },
  { prefix: '/api/federation/audio/import', limit: FEDERATION_MAX_BODY_SIZE },
  { prefix: '/api/federation/gated/audio/import', limit: FEDERATION_MAX_BODY_SIZE },
  { prefix: '/api/federation/message', limit: FEDERATION_MAX_BODY_SIZE },
  { prefix: '/api/federation/secure-message', limit: FEDERATION_MAX_BODY_SIZE }
];

// Routes that read the body themselves, after their owner check: the IPFS file upload, a Strudel sample
// upload and a dictation recording take raw bytes (a .json file must not be parsed) and a backup restore
// upload is larger than any cap here.
const ROUTE_PARSED_PATHS = ['/api/ipfs/pin/file', '/api/audio/samples', '/api/speech/transcribe', '/api/backup/restore/upload'];

// True when a lower-cased request path is the prefix itself or below it (express mounts match case-insensitively)
const isUnderPrefix = (requestPath, prefix) => requestPath === prefix || requestPath.startsWith(`${prefix}/`);

// express.json()'s cap when nothing above sets one
const DEFAULT_JSON_LIMIT = '100kb';

// The JSON body cap for a request path: its CORE_BODY_LIMITS entry, else the plugin's manifest
// bodyLimit, else null (express's default); false when the route reads the body itself.
// The API explorer (services/api-catalog.js) reports the same value per route.
const jsonBodyLimitFor = (path, getPlugins) => {
  const requestPath = path.toLowerCase();
  if (ROUTE_PARSED_PATHS.some(prefix => isUnderPrefix(requestPath, prefix))) return false;
  const core = CORE_BODY_LIMITS.find(entry => isUnderPrefix(requestPath, entry.prefix));
  if (core) return core.limit;
  return getPlugins().find(p => p.bodyLimit && isUnderPrefix(requestPath, `/api${p.mountPath}`.toLowerCase()))?.bodyLimit || null;
};

function createJsonBodyParser(expressModule, { getPlugins = () => [] } = {}) {
  const parsers = new Map();
  const parserFor = (limit) => {
    if (!parsers.has(limit)) parsers.set(limit, limit ? expressModule.json({ limit }) : expressModule.json());
    return parsers.get(limit);
  };
  return (req, res, next) => {
    const limit = jsonBodyLimitFor(req.path, getPlugins);
    if (limit === false) return next();
    parserFor(limit)(req, res, next);
  };
}

module.exports = {
  createJsonBodyParser,
  jsonBodyLimitFor,
  isUnderPrefix,
  DEFAULT_JSON_LIMIT,
  FEDERATION_MAX_BODY_SIZE,
  FEDERATION_MAX_MEMORY_IMPORT_SIZE
};
