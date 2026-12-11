const test = require('node:test');
const assert = require('node:assert/strict');
const OllamaProvider = require('./ollama-provider');
const OpenAIProvider = require('./openai-provider');
const AnthropicProvider = require('./anthropic-provider');
const GeminiProvider = require('./gemini-provider');

// Records requests and answers with a scripted http-client result ({ ok, status, headers, data }).
const fakeHttp = (reply) => {
  const calls = [];
  const answer = async (method, url, opts) => { calls.push({ method, url, ...opts }); return reply; };
  return { calls, post: (url, opts) => answer('POST', url, opts), get: (url, opts) => answer('GET', url, opts) };
};
const reply = (status, data, headers = {}) => ({ ok: status < 300, status, headers, data });

const ollama = (http, extra = {}) => new OllamaProvider({
  name: 'Ollama', endpoint: 'http://127.0.0.1:11434/v1', models: { medium: 'qwen3:8b', light: 'small' },
  settings: { temperature: 0.2, max_tokens: 512 }, timeout: 5000, http, ...extra,
});

test('Ollama generates through native /api/chat with think:false and no streaming', async () => {
  const http = fakeHttp(reply(200, {
    model: 'qwen3:8b', message: { role: 'assistant', content: 'Hi there' }, done: true, done_reason: 'stop',
    prompt_eval_count: 12, eval_count: 4,
  }));
  const r = await ollama(http).generate('Hello', { systemPrompt: 'Be brief' });
  assert.equal(http.calls.length, 1);
  const call = http.calls[0];
  assert.equal(call.method, 'POST');
  assert.equal(call.url, 'http://127.0.0.1:11434/api/chat');
  assert.deepEqual(call.body, {
    model: 'qwen3:8b',
    messages: [{ role: 'system', content: 'Be brief' }, { role: 'user', content: 'Hello' }],
    stream: false,
    think: false,
    options: { temperature: 0.2, num_predict: 512 },
  });
  assert.equal(call.timeout, 5000);
  assert.equal(r.success, true);
  assert.equal(r.content, 'Hi there');
  assert.equal(r.model, 'qwen3:8b');
  assert.equal(r.stopReason, 'stop');
  assert.deepEqual(r.usage, { prompt_eval_count: 12, eval_count: 4 });
});

test('Ollama: per-call options, tier and message history; endpoint without /v1 also works', async () => {
  const http = fakeHttp(reply(200, { message: { content: 'x' }, done_reason: 'length' }));
  const p = ollama(http, { endpoint: 'http://gpu-box:11434/' });
  const r = await p.generate('ignored', {
    modelType: 'light', temperature: 0.9, max_tokens: 64,
    messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }],
  });
  const call = http.calls[0];
  assert.equal(call.url, 'http://gpu-box:11434/api/chat');
  assert.equal(call.body.model, 'small');
  assert.deepEqual(call.body.options, { temperature: 0.9, num_predict: 64 });
  assert.equal(call.body.messages.length, 3);
  assert.equal(r.stopReason, 'length');
});

test('Ollama: an error body becomes a failure carrying the HTTP status', async () => {
  const http = fakeHttp(reply(500, { error: 'model requires more system memory (12.3 GiB) than is available (8.1 GiB)' }));
  const r = await ollama(http).generate('Hello');
  assert.equal(r.success, false);
  assert.equal(r.httpStatus, 500);
  assert.match(r.error, /more system memory/);
});

test('Ollama: empty content is a failure with the stop reason', async () => {
  const http = fakeHttp(reply(200, { message: { content: '' }, done_reason: 'length' }));
  const r = await ollama(http).generate('Hello');
  assert.equal(r.success, false);
  assert.equal(r.stopReason, 'length');
});

test('Ollama keeps the OpenAI-compatible model listing (unchanged)', async () => {
  const http = fakeHttp(reply(200, { data: [{ id: 'qwen3:8b' }] }));
  const r = await ollama(http).getModels();
  assert.equal(http.calls[0].url, 'http://127.0.0.1:11434/v1/models');
  assert.equal(r.models[0].id, 'qwen3:8b');
});

test('OpenAI failure carries status, rate-limit headers and error type for the classifier', async () => {
  const http = fakeHttp(reply(429, { error: { message: 'Rate limit reached', type: 'tokens', code: 'rate_limit_exceeded' } }, {
    'retry-after': '7', 'x-ratelimit-remaining-tokens': '0', 'x-ratelimit-reset-tokens': '6s', 'content-type': 'application/json', 'set-cookie': 'x',
  }));
  const r = await new OpenAIProvider({ endpoint: 'http://o/v1', models: { medium: 'm' }, http }).generate('hi');
  assert.equal(r.success, false);
  assert.equal(r.error, 'Rate limit reached');
  assert.equal(r.httpStatus, 429);
  assert.equal(r.errorType, 'tokens rate_limit_exceeded');
  assert.deepEqual(r.headers, { 'retry-after': '7', 'x-ratelimit-remaining-tokens': '0', 'x-ratelimit-reset-tokens': '6s' });
});

test('OpenAI success reports finish_reason; empty content keeps it for the classifier', async () => {
  let http = fakeHttp(reply(200, { choices: [{ message: { content: 'ok' }, finish_reason: 'length' }], usage: { prompt_tokens: 1 } }));
  let r = await new OpenAIProvider({ endpoint: 'http://o/v1', models: { medium: 'm' }, http }).generate('hi');
  assert.equal(r.stopReason, 'length');
  http = fakeHttp(reply(200, { choices: [{ message: { content: null, refusal: 'I cannot help with that' }, finish_reason: 'stop' }] }));
  r = await new OpenAIProvider({ endpoint: 'http://o/v1', models: { medium: 'm' }, http }).generate('hi');
  assert.equal(r.success, false);
  assert.equal(r.stopReason, 'refusal');
});

test('Anthropic failure carries error.type; refusal stop reason is kept', async () => {
  let http = fakeHttp(reply(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
  let r = await new AnthropicProvider({ models: { medium: 'c' }, apiKey: 'k', http }).generate('hi');
  assert.equal(r.httpStatus, 529);
  assert.equal(r.errorType, 'overloaded_error');
  http = fakeHttp(reply(200, { content: [], stop_reason: 'refusal' }));
  r = await new AnthropicProvider({ models: { medium: 'c' }, apiKey: 'k', http }).generate('hi');
  assert.equal(r.success, false);
  assert.equal(r.stopReason, 'refusal');
});

test('Gemini failure carries status and details', async () => {
  const http = fakeHttp(reply(429, { error: { code: 429, message: 'Resource has been exhausted', status: 'RESOURCE_EXHAUSTED', details: [{ retryDelay: '34s' }] } }));
  const r = await new GeminiProvider({ models: { medium: 'g' }, apiKey: 'k', http }).generate('hi');
  assert.equal(r.errorType, 'RESOURCE_EXHAUSTED');
  assert.match(r.errorDetail, /34s/);
});
