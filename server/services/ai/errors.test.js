const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyFailure, parseRetryAfter, parseDuration, waitFromText, RETRYABLE_KINDS, FALLBACK_KINDS } = require('./errors');

const NOW = Date.parse('2026-12-10T12:00:00Z');
const kindOf = (failure) => classifyFailure(failure, { now: NOW });

// Failure results as the providers return them (see base-provider httpFailure).
const http = (httpStatus, error, extra = {}) => ({ success: false, httpStatus, error, ...extra });

test('Anthropic 429 rate_limit_error with Retry-After seconds', () => {
  const r = kindOf(http(429, 'Number of request tokens has exceeded your per-minute rate limit', {
    errorType: 'rate_limit_error', headers: { 'retry-after': '30' },
  }));
  assert.deepEqual(r, { kind: 'rate-limit', retryable: true, waitMs: 30000, message: 'Number of request tokens has exceeded your per-minute rate limit' });
});

test('OpenAI 429 rate_limit_exceeded parses "try again in 6.5s"', () => {
  const r = kindOf(http(429, 'Rate limit reached for gpt-x in organization org-1 on tokens per min (TPM): Limit 30000, Used 29000, Requested 2000. Please try again in 6.5s. Visit https://example.invalid to learn more.', {
    errorType: 'tokens rate_limit_exceeded',
  }));
  assert.equal(r.kind, 'rate-limit');
  assert.equal(r.waitMs, 6500);
  assert.equal(r.retryable, true);
});

test('OpenAI 429 insufficient_quota is billing, not a rate limit', () => {
  const r = kindOf(http(429, 'You exceeded your current quota, please check your plan and billing details.', {
    errorType: 'insufficient_quota insufficient_quota',
  }));
  assert.equal(r.kind, 'billing');
  assert.equal(r.retryable, false);
  assert.equal(r.waitMs, undefined);
});

test('Anthropic low credit balance is billing', () => {
  const r = kindOf(http(400, 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.', {
    errorType: 'invalid_request_error',
  }));
  assert.equal(r.kind, 'billing');
});

test('HTTP 402 is billing', () => {
  assert.equal(kindOf(http(402, 'Payment required')).kind, 'billing');
});

test('Gemini RESOURCE_EXHAUSTED with RetryInfo retryDelay', () => {
  const r = kindOf(http(429, 'Resource has been exhausted (e.g. check quota).', {
    errorType: 'RESOURCE_EXHAUSTED',
    errorDetail: JSON.stringify([{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '34s' }]),
  }));
  assert.equal(r.kind, 'rate-limit');
  assert.equal(r.waitMs, 34000);
});

test('Gemini per-day quota is a usage limit', () => {
  const r = kindOf(http(429, 'You exceeded your current quota. Please retry in 21.3s.', {
    errorType: 'RESOURCE_EXHAUSTED',
    errorDetail: JSON.stringify([{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }]),
  }));
  assert.equal(r.kind, 'usage-limit');
  assert.equal(r.waitMs, 21300);
});

test('Anthropic 529 overloaded_error and Gemini 503 UNAVAILABLE are overloaded and retryable', () => {
  assert.deepEqual(kindOf(http(529, 'Overloaded', { errorType: 'overloaded_error' })),
    { kind: 'overloaded', retryable: true, message: 'Overloaded' });
  assert.equal(kindOf(http(503, 'The model is overloaded. Please try again later.', { errorType: 'UNAVAILABLE' })).kind, 'overloaded');
  assert.equal(kindOf(http(502, 'Bad gateway')).kind, 'overloaded');
});

test('auth: Anthropic 401, OpenAI invalid_api_key, Gemini API_KEY_INVALID, CLI sign-in text', () => {
  assert.equal(kindOf(http(401, 'invalid x-api-key', { errorType: 'authentication_error' })).kind, 'auth');
  assert.equal(kindOf(http(401, 'Incorrect API key provided: sk-...abcd.', { errorType: 'invalid_request_error invalid_api_key' })).kind, 'auth');
  assert.equal(kindOf(http(400, 'API key not valid. Please pass a valid API key.', { errorType: 'INVALID_ARGUMENT' })).kind, 'auth');
  assert.equal(kindOf(http(403, 'Permission denied', { errorType: 'permission_error' })).kind, 'auth');
  assert.equal(kindOf({ success: false, error: 'Invalid API key · Please run /login' }).kind, 'auth');
  assert.equal(kindOf({ success: false, error: 'Not logged in. Run codex login.' }).kind, 'auth');
  assert.equal(kindOf(http(401, 'x')).retryable, false);
});

test('Ollama out-of-memory payload is oom (no same-preset retry, may fall back)', () => {
  const r = kindOf(http(500, 'model requires more system memory (12.3 GiB) than is available (8.1 GiB)'));
  assert.equal(r.kind, 'oom');
  assert.equal(r.retryable, false);
  assert.ok(FALLBACK_KINDS.has('oom'));
  assert.equal(kindOf({ success: false, error: 'CUDA error: out of memory' }).kind, 'oom');
});

test('refusal: stop reasons and safety blocks', () => {
  assert.equal(kindOf({ success: false, error: 'No content in response', stopReason: 'refusal' }).kind, 'refusal');
  assert.equal(kindOf({ success: false, error: 'No content in response', stopReason: 'content_filter' }).kind, 'refusal');
  assert.equal(kindOf({ success: false, error: 'Generation blocked by safety settings', stopReason: 'SAFETY' }).kind, 'refusal');
  assert.equal(kindOf({ success: false, error: 'Generation blocked by safety settings' }).kind, 'refusal');
});

test('truncated: max tokens and context length', () => {
  for (const stopReason of ['max_tokens', 'length', 'MAX_TOKENS']) {
    assert.equal(kindOf({ success: false, error: 'No content in response', stopReason }).kind, 'truncated');
  }
  assert.equal(kindOf(http(400, "This model's maximum context length is 128000 tokens.", { errorType: 'invalid_request_error context_length_exceeded' })).kind, 'truncated');
  assert.equal(kindOf(http(400, 'x')).kind, 'unknown');
});

test('timeout: thrown AbortError, harness timeout, 408', () => {
  const abort = new DOMException('This operation was aborted', 'AbortError');
  assert.deepEqual(kindOf(abort), { kind: 'timeout', retryable: true, message: 'This operation was aborted' });
  assert.equal(kindOf({ success: false, error: 'Harness timed out after 120000ms', errorCode: 'timeout' }).kind, 'timeout');
  assert.equal(kindOf(http(408, 'Request Timeout')).kind, 'timeout');
});

test('network: fetch failed with a connection error cause', () => {
  const err = new TypeError('fetch failed');
  err.cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' });
  assert.deepEqual(kindOf(err), { kind: 'network', retryable: true, message: 'fetch failed' });
  assert.equal(kindOf(Object.assign(new Error('getaddrinfo ENOTFOUND api.example.invalid'), { code: 'ENOTFOUND' })).kind, 'network');
  assert.equal(kindOf({ success: false, error: 'socket hang up' }).kind, 'network');
});

test('harness output cap is its own non-retryable kind', () => {
  const r = kindOf({ success: false, error: 'Harness output exceeded 50 MiB', errorCode: 'output-limit' });
  assert.equal(r.kind, 'output-limit');
  assert.equal(r.retryable, false);
});

test('CLI usage limits: epoch reset and "try again in" durations', () => {
  const epoch = Math.floor(NOW / 1000) + 3600;
  const claude = kindOf({ success: false, error: `Claude AI usage limit reached|${epoch}` });
  assert.equal(claude.kind, 'usage-limit');
  assert.equal(claude.waitMs, 3600000);
  assert.equal(claude.retryable, true);
  const codex = kindOf({ success: false, error: "You've hit your usage limit. Upgrade to Pro or try again in 2 days 3 hours 4 minutes." });
  assert.equal(codex.kind, 'usage-limit');
  assert.equal(codex.waitMs, ((2 * 24 + 3) * 60 + 4) * 60000);
  const noTime = kindOf({ success: false, error: '5-hour limit reached ∙ resets 3pm' });
  assert.equal(noTime.kind, 'usage-limit');
  assert.equal(noTime.waitMs, undefined);
});

test('a CLI relaying an API rate limit or overload is classified from its text', () => {
  assert.equal(kindOf({ success: false, error: 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}' }).kind, 'rate-limit');
  assert.equal(kindOf({ success: false, error: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' }).kind, 'overloaded');
});

test('anything else is unknown and not retryable; messages are capped', () => {
  const r = kindOf({ success: false, error: 'x'.repeat(2000) });
  assert.equal(r.kind, 'unknown');
  assert.equal(r.retryable, false);
  assert.equal(r.message.length, 500);
  assert.equal(kindOf(undefined).kind, 'unknown');
  assert.equal(kindOf('plain string failure').message, 'plain string failure');
});

test('retryable kinds are exactly the transient ones', () => {
  assert.deepEqual([...RETRYABLE_KINDS].sort(), ['network', 'overloaded', 'rate-limit', 'timeout', 'usage-limit']);
  for (const k of ['auth', 'billing', 'refusal', 'truncated']) assert.ok(!FALLBACK_KINDS.has(k), k);
});

test('parseRetryAfter: seconds, HTTP date, ms header, OpenAI reset headers', () => {
  assert.equal(parseRetryAfter({ 'retry-after': '12' }, NOW), 12000);
  assert.equal(parseRetryAfter({ 'retry-after': new Date(NOW + 90000).toUTCString() }, NOW), 90000);
  assert.equal(parseRetryAfter({ 'retry-after': new Date(NOW - 5000).toUTCString() }, NOW), 0);
  assert.equal(parseRetryAfter({ 'retry-after-ms': '1500', 'retry-after': '9' }, NOW), 1500);
  assert.equal(parseRetryAfter({ 'x-ratelimit-remaining-tokens': '0', 'x-ratelimit-reset-tokens': '6m0s', 'x-ratelimit-remaining-requests': '10', 'x-ratelimit-reset-requests': '1h' }, NOW), 360000);
  assert.equal(parseRetryAfter({ 'retry-after': 'soon' }, NOW), undefined);
  assert.equal(parseRetryAfter({}, NOW), undefined);
  assert.equal(parseRetryAfter(undefined, NOW), undefined);
});

test('parseDuration and waitFromText', () => {
  assert.equal(parseDuration('20ms'), 20);
  assert.equal(parseDuration('1h2m3.5s'), 3723500);
  assert.equal(parseDuration('1.5 minutes'), 90000);
  assert.equal(parseDuration('nothing'), undefined);
  assert.equal(waitFromText('Please try again in 20 seconds.', NOW), 20000);
  assert.equal(waitFromText('Please retry in 34.123s.', NOW), 34123);
  assert.equal(waitFromText('retry after 1m30s', NOW), 90000);
  assert.equal(waitFromText('no hint here', NOW), undefined);
});

test('unsupported-input: a harness that cannot take images, by code; never retried, not a general fallback kind', () => {
  const r = kindOf({ success: false, errorCode: 'unsupported-input', error: 'Antigravity cannot take images' });
  assert.deepEqual(r, { kind: 'unsupported-input', retryable: false, message: 'Antigravity cannot take images' });
  assert.equal(RETRYABLE_KINDS.has('unsupported-input'), false);
  assert.equal(FALLBACK_KINDS.has('unsupported-input'), false);
});

test('unsupported-input: a provider saying the model cannot see images', () => {
  for (const msg of [
    'model llama3 does not support images',
    "This model doesn't support image input",
    'Image input is not supported for this model',
    'image_url is only supported by certain models',
    'Invalid content type. image_url is only supported by certain models.',
  ]) {
    assert.equal(kindOf(http(400, msg)).kind, 'unsupported-input', msg);
  }
  // Ordinary 400s and unrelated image mentions stay where they were.
  assert.equal(kindOf(http(400, 'Invalid request: messages is required')).kind, 'unknown');
  assert.equal(kindOf(http(429, 'Too many image requests')).kind, 'rate-limit');
});
