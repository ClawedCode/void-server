/**
 * Plugin AI
 *
 * Thin wrapper over the core ai-provider for plugins that declare the "ai"
 * capability: maps a tier to the provider's modelType, validates images and turns
 * provider failures and unparseable JSON into HTTP errors.
 */

const { HttpError } = require('../lib/http-error');
const { normalizeImages } = require('./ai/images');

const FENCED = /^```[A-Za-z]*\s*([\s\S]*?)\s*```$/;

// kind is the AI error kind (rate-limit, auth, ...) when the call chain classified the failure.
const unavailable = (reason, kind) => Object.assign(new HttpError(503, `AI provider unavailable: ${reason}`), kind ? { kind } : {});

function parseJson(content) {
  const text = typeof content === 'string' ? content.trim() : '';
  const body = text.match(FENCED)?.[1] ?? text;
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(502, 'AI returned invalid JSON');
  }
}

// pluginName tags each call in the usage ledger (data/ai/usage.jsonl).
function createPluginAi(aiProvider, pluginName) {
  const tag = pluginName ? { feature: 'plugin', plugin: pluginName } : {};
  // images: [{ data: Buffer|base64, mimeType? }] | [{ path }]. Same rules as every AI call (ai/images.js): png, jpeg,
  // webp or gif by magic bytes, at most 8 of 10 MiB each, and a path only inside the data directory. Bad input is a 400.
  const generate = async (prompt, { tier = 'medium', system, json = false, images } = {}) => {
    const checked = normalizeImages(images);
    if (!checked.ok) throw new HttpError(400, checked.error);
    const withImages = checked.images.length ? { images: checked.images } : {};
    const result = await Promise.resolve()
      .then(() => aiProvider.generate(prompt, { modelType: tier, systemPrompt: system, ...tag, ...withImages }))
      .catch((err) => { throw unavailable(err?.message || String(err)); });
    if (!result?.success) throw unavailable(result?.error || 'unknown error', result?.kind);
    return json ? parseJson(result.content) : result.content;
  };
  return { generate };
}

module.exports = { createPluginAi };
