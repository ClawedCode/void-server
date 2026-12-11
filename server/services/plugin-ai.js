/**
 * Plugin AI
 *
 * Thin wrapper over the core ai-provider for plugins that declare the "ai"
 * capability: maps a tier to the provider's modelType, validates images and turns
 * provider failures and unparseable JSON into HTTP errors.
 *
 * `untrusted` inputs (text the plugin did not write: chat messages, web pages, peer memories) are wrapped
 * between random data markers after the prompt, with a system line telling the model they are data, and
 * checked for injection signals (logged as codes). Replies pass through the output policy when a rule
 * applies to the "plugins" surface (policy-service.js).
 */

const { HttpError } = require('../lib/http-error');
const { parseJsonFromModel } = require('../lib/fenced-json');
const { wrapUntrusted, detectInjection } = require('../lib/input-sanitizer');
const { normalizeImages } = require('./ai/images');
const { getPolicyService, revisePrompt } = require('./policy-service');

const MAX_UNTRUSTED = 10;

// kind is the AI error kind (rate-limit, auth, ...) when the call chain classified the failure.
const unavailable = (reason, kind) => Object.assign(new HttpError(503, `AI provider unavailable: ${reason}`), kind ? { kind } : {});

function parseJson(content) {
  const parsed = parseJsonFromModel(content);
  if (!parsed.ok) throw new HttpError(502, 'AI returned invalid JSON');
  return parsed.value;
}

// A string, or a list of { label?, text }; anything else is the plugin's error (400).
function untrustedItems(untrusted) {
  if (untrusted === undefined) return [];
  const list = typeof untrusted === 'string' ? [{ label: 'input', text: untrusted }] : untrusted;
  const valid = Array.isArray(list) && list.length <= MAX_UNTRUSTED && list.every(i => i && typeof i.text === 'string');
  if (!valid) throw new HttpError(400, `untrusted must be a string or a list of at most ${MAX_UNTRUSTED} { label, text } items`);
  return list;
}

// pluginName tags each call in the usage ledger (data/ai/usage.jsonl).
function createPluginAi(aiProvider, pluginName, { policy = getPolicyService() } = {}) {
  const tag = pluginName ? { feature: 'plugin', plugin: pluginName } : {};

  const call = async (prompt, options) => {
    const result = await Promise.resolve()
      .then(() => aiProvider.generate(prompt, { ...options, ...tag }))
      .catch((err) => { throw unavailable(err?.message || String(err)); });
    if (!result?.success) throw unavailable(result?.error || 'unknown error', result?.kind);
    return result.content;
  };

  // The prompt and system prompt with untrusted inputs wrapped; unchanged when there are none.
  const withUntrusted = (prompt, system, items) => {
    if (!items.length) return { prompt, system };
    const wrapped = items.map(i => wrapUntrusted(i.text, { label: i.label }));
    const signals = [...new Set(items.flatMap(i => detectInjection(i.text).signals.map(s => s.code)))];
    if (signals.length) console.log(`⚠️ ${pluginName || 'plugin'} AI input has injection signals ${signals.join(',')}`);
    return {
      prompt: [prompt, ...wrapped.map(w => w.text)].join('\n\n'),
      system: [system, ...wrapped.map(w => w.instruction)].filter(Boolean).join('\n')
    };
  };

  // images: [{ data: Buffer|base64, mimeType? }] | [{ path }]. Same rules as every AI call (ai/images.js): png, jpeg,
  // webp or gif by magic bytes, at most 8 of 10 MiB each, and a path only inside the data directory. Bad input is a 400.
  const generate = async (prompt, { tier = 'medium', system, json = false, images, untrusted } = {}) => {
    const checked = normalizeImages(images);
    if (!checked.ok) throw new HttpError(400, checked.error);
    const items = untrustedItems(untrusted);
    const withImages = checked.images.length ? { images: checked.images } : {};
    const input = withUntrusted(prompt, system, items);
    let content = await call(input.prompt, { modelType: tier, systemPrompt: input.system, ...withImages });
    if (policy.appliesTo('plugins')) {
      const enforced = await policy.enforce(content, {
        surface: 'plugins',
        revise: (text, violations) => call(revisePrompt(text, violations), { modelType: tier, systemPrompt: undefined })
      });
      if (!enforced.passed && json) throw new HttpError(502, 'AI reply withheld by output policy');
      content = enforced.text;
    }
    return json ? parseJson(content) : content;
  };
  return { generate };
}

module.exports = { createPluginAi };
