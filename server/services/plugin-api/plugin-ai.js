/**
 * Plugin AI
 *
 * Thin wrapper over the core ai-provider for plugins that declare the "ai"
 * capability: maps a tier to the provider's modelType, validates images and turns
 * provider failures and unparseable JSON into HTTP errors.
 *
 * `preset` (an id from presets()) generates with that preset instead of the chat assignment; presets() lists the
 * enabled presets ({ id, name, vision, chat }) so a plugin can offer the owner a choice.
 *
 * `untrusted` inputs (text the plugin did not write: chat messages, web pages, peer memories) are wrapped
 * between random data markers after the prompt, with a system line telling the model they are data, and
 * checked for injection signals (logged as codes). Replies pass through the output policy when a rule
 * applies to the "plugins" surface (policy-service.js).
 *
 * enforce(text, { surface, tier }) runs the policy for a plugin's own surface (any but "chat"), and
 * templates.list() / templates.render(id, values) read and render the owner's prompt templates.
 */

const { HttpError } = require('../../lib/http-error');
const { parseJsonFromModel } = require('../../lib/fenced-json');
const { wrapUntrusted, detectInjection } = require('../../lib/input-sanitizer');
const { normalizeImages } = require('../ai/images');
const { getPolicyService, revisePrompt, SURFACES } = require('../policy-service');
const { presetSupportsVision } = require('../ai/vision');
const { isSafeId } = require('../../lib/safe-path');

const MAX_UNTRUSTED = 10;
// Surfaces a plugin may enforce on its own text; chat replies belong to the chat executor
const PLUGIN_SURFACES = SURFACES.filter(s => s !== 'chat');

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
// prompts: the prompt service (getTemplates, buildPrompt), loaded on first use
function createPluginAi(aiProvider, pluginName, { policy = getPolicyService(), prompts } = {}) {
  const promptService = () => prompts || require('../prompt-service');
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
  const generate = async (prompt, { tier = 'medium', system, json = false, images, untrusted, preset } = {}) => {
    if (preset !== undefined && !isSafeId(preset)) throw new HttpError(400, 'preset must be a preset id');
    const checked = normalizeImages(images);
    if (!checked.ok) throw new HttpError(400, checked.error);
    const items = untrustedItems(untrusted);
    const withImages = checked.images.length ? { images: checked.images } : {};
    const withPreset = preset === undefined ? {} : { preset };
    const input = withUntrusted(prompt, system, items);
    let content = await call(input.prompt, { modelType: tier, systemPrompt: input.system, ...withImages, ...withPreset });
    if (policy.appliesTo('plugins')) {
      const enforced = await policy.enforce(content, {
        surface: 'plugins',
        revise: (text, violations) => call(revisePrompt(text, violations), { modelType: tier, systemPrompt: undefined, ...withPreset })
      });
      if (!enforced.passed && json) throw new HttpError(502, 'AI reply withheld by output policy');
      content = enforced.text;
    }
    return json ? parseJson(content) : content;
  };

  // { text, passed, outcome, attempts, ruleIds }: the text (or the refusal) after the surface's rules.
  const enforce = async (text, { surface, tier = 'medium' } = {}) => {
    if (!PLUGIN_SURFACES.includes(surface)) throw new HttpError(400, `surface must be one of ${PLUGIN_SURFACES.join(', ')}`);
    if (!policy.appliesTo(surface)) return { text: String(text ?? ''), passed: true, outcome: 'clean', attempts: 0, ruleIds: [] };
    const result = await policy.enforce(text, {
      surface,
      revise: (current, violations) => call(revisePrompt(current, violations), { modelType: tier, systemPrompt: undefined })
    });
    const ruleIds = [...new Set(result.violations.map(v => v.ruleId))];
    return { text: result.text, passed: result.passed, outcome: result.outcome, attempts: result.attempts, ruleIds };
  };

  const templates = {
    list: () => promptService().getTemplates().map(({ id, name, description }) => ({ id, name: name || id, description: description || '' })),
    // The rendered template; 404 for an unknown id, 422 for a template that does not lint
    render: (id, values = {}) => {
      const result = promptService().buildPrompt(id, values);
      if (result.success) return result.prompt;
      throw new HttpError(result.lintErrors ? 422 : 404, result.error);
    }
  };

  const presets = () => {
    const { presets: all, assignments } = aiProvider.getProviders();
    return Object.entries(all)
      .filter(([, preset]) => preset.enabled)
      .map(([id, preset]) => ({ id, name: preset.name || id, vision: presetSupportsVision(preset), chat: id === assignments?.chat?.preset }));
  };

  return { generate, enforce, templates, presets };
}

module.exports = { createPluginAi };
