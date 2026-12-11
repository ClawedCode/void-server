// Values shared across the AI services and routes. One definition each.

// Proxy settings a child process may inherit (installers, Splash, harness CLIs), upper and lower case.
const PROXY_VARS = Object.freeze(['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy']);

// The embeddings preset created by migration and by the setup recommendation.
const EMBED_PRESET_ID = 'ollama-embed';

// Model tiers a preset maps to model ids.
const TIERS = Object.freeze(['light', 'medium', 'deep']);

// Preset ids: used in URLs, assignments and fallback lists.
const PRESET_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

module.exports = { PROXY_VARS, EMBED_PRESET_ID, TIERS, PRESET_ID_RE };
