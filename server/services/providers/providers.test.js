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

// --- Images (already normalized by the call chain: { mimeType, base64, data, bytes }) ----------------------------
const IMG = [
  { mimeType: 'image/png', base64: 'iVBORw0KGgo=', bytes: 8 },
  { mimeType: 'image/jpeg', base64: '/9j/4A==', bytes: 4 },
];
const okOpenAI = () => fakeHttp(reply(200, { choices: [{ message: { content: 'seen' }, finish_reason: 'stop' }] }));

test('OpenAI-compatible: images become image_url parts with data URLs on the user message', async () => {
  const http = okOpenAI();
  const r = await new OpenAIProvider({ endpoint: 'http://o/v1', models: { medium: 'm' }, http })
    .generate('What is this?', { images: IMG, systemPrompt: 'Be brief' });
  assert.equal(r.success, true);
  assert.deepEqual(http.calls[0].body.messages, [
    { role: 'system', content: 'Be brief' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'What is this?' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/4A==' } },
      ],
    },
  ]);
  assert.equal('images' in http.calls[0].body, false);
});

test('OpenAI-compatible: with a message history, images attach to the last user message only', async () => {
  const http = okOpenAI();
  const messages = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }];
  await new OpenAIProvider({ endpoint: 'http://o/v1', models: { medium: 'm' }, http }).generate('ignored', { messages, images: [IMG[0]] });
  const sent = http.calls[0].body.messages;
  assert.equal(sent[0].content, 'a');
  assert.deepEqual(sent[2].content, [{ type: 'text', text: 'c' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }]);
  assert.equal(messages[2].content, 'c'); // the caller's array is not mutated
});

test('OpenAI-compatible: text-only bodies are exactly as before', async () => {
  const http = okOpenAI();
  await new OpenAIProvider({ endpoint: 'http://o/v1', models: { medium: 'm' }, http }).generate('hi', { images: [] });
  assert.deepEqual(http.calls[0].body.messages, [{ role: 'user', content: 'hi' }]);
});

test('NVIDIA NIM goes through the OpenAI provider: bearer key, /chat/completions, same image parts', async () => {
  const http = okOpenAI();
  await new OpenAIProvider({ endpoint: 'https://integrate.api.nvidia.com/v1', apiKey: 'nvapi-k', models: { medium: 'vlm' }, http })
    .generate('see', { images: [IMG[1]] });
  assert.equal(http.calls[0].url, 'https://integrate.api.nvidia.com/v1/chat/completions');
  assert.equal(http.calls[0].headers.Authorization, 'Bearer nvapi-k');
  assert.deepEqual(http.calls[0].body.messages[0].content[1], { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/4A==' } });
});

test('Anthropic: images become base64 image source blocks before the text', async () => {
  const http = fakeHttp(reply(200, { content: [{ type: 'text', text: 'seen' }], stop_reason: 'end_turn' }));
  const r = await new AnthropicProvider({ models: { medium: 'c' }, apiKey: 'k', http }).generate('What is this?', { images: IMG });
  assert.equal(r.success, true);
  assert.deepEqual(http.calls[0].body.messages, [{
    role: 'user',
    content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/4A==' } },
      { type: 'text', text: 'What is this?' },
    ],
  }]);
});

test('Anthropic: text-only body unchanged', async () => {
  const http = fakeHttp(reply(200, { content: [{ type: 'text', text: 'x' }] }));
  await new AnthropicProvider({ models: { medium: 'c' }, apiKey: 'k', http }).generate('hi');
  assert.deepEqual(http.calls[0].body.messages, [{ role: 'user', content: 'hi' }]);
});

test('Gemini: images become inline_data parts after the text', async () => {
  const http = fakeHttp(reply(200, { candidates: [{ content: { parts: [{ text: 'seen' }] }, finishReason: 'STOP' }] }));
  const r = await new GeminiProvider({ models: { medium: 'g' }, apiKey: 'k', http }).generate('What is this?', { images: IMG });
  assert.equal(r.success, true);
  assert.deepEqual(http.calls[0].body.contents, [{
    role: 'user',
    parts: [
      { text: 'What is this?' },
      { inline_data: { mime_type: 'image/png', data: 'iVBORw0KGgo=' } },
      { inline_data: { mime_type: 'image/jpeg', data: '/9j/4A==' } },
    ],
  }]);
});

test('Gemini: text-only contents unchanged', async () => {
  const http = fakeHttp(reply(200, { candidates: [{ content: { parts: [{ text: 'x' }] } }] }));
  await new GeminiProvider({ models: { medium: 'g' }, apiKey: 'k', http }).generate('hi');
  assert.deepEqual(http.calls[0].body.contents, [{ role: 'user', parts: [{ text: 'hi' }] }]);
});

test('Ollama native /api/chat: images go in the user message images field as bare base64', async () => {
  const http = fakeHttp(reply(200, { message: { content: 'seen' }, done_reason: 'stop' }));
  const r = await ollama(http).generate('What is this?', { images: IMG, systemPrompt: 'Be brief' });
  assert.equal(r.success, true);
  assert.deepEqual(http.calls[0].body.messages, [
    { role: 'system', content: 'Be brief' },
    { role: 'user', content: 'What is this?', images: ['iVBORw0KGgo=', '/9j/4A=='] },
  ]);
});
