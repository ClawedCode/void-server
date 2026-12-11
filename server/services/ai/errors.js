// One place that turns a provider or runtime failure into { kind, retryable, waitMs?, message }.
// Input is a failed provider result ({ error, httpStatus, headers, errorType, errorDetail, errorCode, stopReason }),
// a thrown Error, or a plain string. Rules run in order; the first match wins.
const { SIGN_IN_PATTERN } = require('./readiness');

// Kinds: rate-limit, usage-limit, overloaded, auth, billing, oom, refusal, truncated, timeout, network,
// output-limit, unsupported-input, unknown (table in docs/AI-PROVIDERS.md).
// unsupported-input (images sent to a preset that can't take them) is neither retried nor a general fallback kind:
// the call chain only moves on from it to fallback presets that support vision (call-chain.js).

// Transient: worth retrying the same preset after a pause.
const RETRYABLE_KINDS = new Set(['rate-limit', 'usage-limit', 'overloaded', 'network', 'timeout']);
// Worth trying a configured fallback preset. OOM is local to one model, so another preset may succeed.
const FALLBACK_KINDS = new Set([...RETRYABLE_KINDS, 'oom']);
// Kinds that carry a wait hint (Retry-After headers, "try again in ..." text).
const WAIT_KINDS = new Set(['rate-limit', 'usage-limit', 'overloaded']);

const MESSAGE_MAX = 500;
// Stop reasons meaning the reply hit its token limit (Anthropic, OpenAI/Ollama, Gemini).
const TRUNCATED_STOP = /^(max_tokens|length|MAX_TOKENS)$/;

const UNIT_MS = {
  ms: 1, millisecond: 1, milliseconds: 1,
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
  m: 60000, min: 60000, mins: 60000, minute: 60000, minutes: 60000,
  h: 3600000, hr: 3600000, hrs: 3600000, hour: 3600000, hours: 3600000,
  d: 86400000, day: 86400000, days: 86400000,
};
const DURATION_TOKEN = /(\d+(?:\.\d+)?)\s*(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)(?![a-z])/gi;

// "6m0s", "1h2m3.5s", "20ms", "2 days 3 hours" -> milliseconds; undefined when nothing parses.
const parseDuration = (text) => {
  let total = 0;
  let found = false;
  for (const [, n, unit] of String(text ?? '').matchAll(DURATION_TOKEN)) {
    total += Number(n) * UNIT_MS[unit.toLowerCase()];
    found = true;
  }
  return found ? Math.round(total) : undefined;
};

const WAIT_PHRASE = /(?:try again|retry|resets?) (?:in|after) ([^\n]{1,80})/i;
// Cut the phrase at the end of its sentence ("6.5s. Visit ..." -> "6.5s"); decimal points don't end it.
const SENTENCE_END = /[.;!?](?=\s|$)|[,(]/;
const RESET_EPOCH = /limit reached\|(\d{10})\b/i;

const waitFromText = (text, now = Date.now()) => {
  const s = String(text ?? '');
  const phrase = WAIT_PHRASE.exec(s);
  if (phrase) {
    const ms = parseDuration(phrase[1].split(SENTENCE_END)[0]);
    if (ms !== undefined) return ms;
  }
  const epoch = RESET_EPOCH.exec(s);
  if (epoch) return Math.max(0, Number(epoch[1]) * 1000 - now);
  return undefined;
};

const header = (headers, name) => {
  if (!headers || typeof headers !== 'object') return undefined;
  const v = headers[name] ?? headers[name.toLowerCase()];
  return v === undefined || v === null ? undefined : String(v).trim();
};

// retry-after-ms, then Retry-After (seconds or an HTTP date), then OpenAI's reset headers for an exhausted limit.
const parseRetryAfter = (headers, now = Date.now()) => {
  const ms = header(headers, 'retry-after-ms');
  if (ms && /^\d+(\.\d+)?$/.test(ms)) return Math.round(Number(ms));
  const ra = header(headers, 'retry-after');
  if (ra) {
    if (/^\d+(\.\d+)?$/.test(ra)) return Math.round(Number(ra) * 1000);
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const resets = ['requests', 'tokens']
    .filter((k) => header(headers, `x-ratelimit-remaining-${k}`) === '0')
    .map((k) => parseDuration(header(headers, `x-ratelimit-reset-${k}`)))
    .filter((v) => v !== undefined);
  return resets.length ? Math.max(...resets) : undefined;
};

const RETRY_DELAY = /"retryDelay"\s*:\s*"([^"]+)"/;

const findWait = (f, now) => {
  const fromHeaders = parseRetryAfter(f.headers, now);
  if (fromHeaders !== undefined) return fromHeaders;
  const delay = RETRY_DELAY.exec(f.detail);
  if (delay) {
    const ms = parseDuration(delay[1]);
    if (ms !== undefined) return ms;
  }
  return waitFromText(f.message, now);
};

// Normalize every accepted input to the same facts.
const factsOf = (failure) => {
  if (typeof failure === 'string') return { message: failure };
  if (!failure || typeof failure !== 'object') return { message: '' };
  const isResult = 'success' in failure || 'httpStatus' in failure || 'errorCode' in failure;
  if (!isResult) {
    return {
      message: String(failure.message ?? ''),
      name: failure.name,
      code: failure.code || failure.cause?.code,
      causeMessage: failure.cause?.message,
    };
  }
  return {
    message: String(failure.error ?? ''),
    status: failure.httpStatus,
    headers: failure.headers,
    type: String(failure.errorType ?? ''),
    detail: String(failure.errorDetail ?? ''),
    errorCode: failure.errorCode,
    stopReason: failure.stopReason,
  };
};

const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
  'EPIPE', 'UND_ERR_SOCKET', 'ECONNABORTED']);

const P = {
  billing: /credit balance is too low|insufficient (credits|funds|balance)|billing (hard limit|not active)|payment required|add (a )?payment method/i,
  billingType: /insufficient_quota|billing_hard_limit_reached|billing_not_active/,
  usageStrong: /usage limit|\bper ?day|PerDay|(daily|weekly|monthly) (limit|quota)|out of (extra )?usage/i,
  usageWeak: /limit reached|\d+-hour limit/i,
  oom: /out of memory|requires more system memory|insufficient memory|cannot allocate memory|failed to allocate|\bENOMEM\b|\bOOM\b/i,
  rate: /rate.?limit|too many requests|RESOURCE_EXHAUSTED/i,
  overloadedType: /overloaded_error|\bUNAVAILABLE\b/,
  overloaded: /overloaded|server is busy|temporarily unavailable/i,
  authType: /authentication_error|permission_error|invalid_api_key|API_KEY_INVALID|UNAUTHENTICATED|PERMISSION_DENIED/,
  auth: /incorrect api key|api key not valid|invalid (x-)?api[ -]?key|authentication (failed|error)/i,
  refusalStop: /^(refusal|content_filter|SAFETY|PROHIBITED_CONTENT|BLOCKLIST|SPII|RECITATION)$/,
  refusal: /blocked by safety|content.?filter|content (management )?policy|safety (settings|system|filters?)/i,
  truncatedStop: TRUNCATED_STOP,
  truncated: /context_length_exceeded|maximum context length|context window|prompt is too long|too many tokens/i,
  timeout: /timed? ?out|deadline exceeded|DEADLINE_EXCEEDED/i,
  unsupportedInput: /(does not|doesn't|do not|cannot|can't) (support|accept|take) (images?|image input|vision)|image (input|content)s? (is |are )?not supported|image_url is only supported|not a (vision|multimodal) model/i,
  network: /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|socket hang up|fetch failed|network error/i,
};

const kindFor = (f) => {
  const text = `${f.message} ${f.causeMessage ?? ''}`;
  const typed = `${f.type ?? ''} ${f.detail ?? ''}`;
  const both = `${text} ${typed}`;
  if (f.errorCode === 'output-limit') return 'output-limit';
  if (f.errorCode === 'timeout') return 'timeout';
  if (f.errorCode === 'unsupported-input') return 'unsupported-input';
  if (f.stopReason && P.truncatedStop.test(f.stopReason)) return 'truncated';
  if (f.stopReason && P.refusalStop.test(f.stopReason)) return 'refusal';
  if (f.status === 402 || P.billingType.test(typed) || P.billing.test(text)) return 'billing';
  if (P.usageStrong.test(both)) return 'usage-limit';
  if (P.oom.test(text)) return 'oom';
  if (f.status === 429 || P.rate.test(both)) return 'rate-limit';
  if (P.usageWeak.test(text)) return 'usage-limit';
  if ([502, 503, 504, 529].includes(f.status) || P.overloadedType.test(typed) || P.overloaded.test(text)) return 'overloaded';
  if (f.status === 401 || f.status === 403 || P.authType.test(typed) || P.auth.test(text) || SIGN_IN_PATTERN.test(text)) return 'auth';
  if (P.unsupportedInput.test(text)) return 'unsupported-input';
  if (P.refusal.test(text)) return 'refusal';
  if (P.truncated.test(both)) return 'truncated';
  if (f.status === 408 || f.name === 'AbortError' || f.name === 'TimeoutError' || TIMEOUT_CODES.has(f.code) || P.timeout.test(text)) return 'timeout';
  if (NETWORK_CODES.has(f.code) || P.network.test(text)) return 'network';
  return 'unknown';
};

const classifyFailure = (failure, { now = Date.now() } = {}) => {
  const f = factsOf(failure);
  const kind = kindFor(f);
  const result = { kind, retryable: RETRYABLE_KINDS.has(kind) };
  if (WAIT_KINDS.has(kind)) {
    const waitMs = findWait(f, now);
    if (waitMs !== undefined) result.waitMs = waitMs;
  }
  result.message = f.message.trim().slice(0, MESSAGE_MAX);
  return result;
};

module.exports = {
  RETRYABLE_KINDS, FALLBACK_KINDS, TRUNCATED_STOP,
  classifyFailure, parseRetryAfter, parseDuration, waitFromText,
};
