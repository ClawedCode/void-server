/**
 * Plugin AI
 *
 * Thin wrapper over the core ai-provider for plugins that declare the "ai"
 * capability: maps a tier to the provider's modelType and turns provider
 * failures and unparseable JSON into HTTP errors.
 */

const { HttpError } = require('../lib/http-error');

const FENCED = /^```[A-Za-z]*\s*([\s\S]*?)\s*```$/;

const unavailable = (reason) => new HttpError(503, `AI provider unavailable: ${reason}`);

function parseJson(content) {
  const text = typeof content === 'string' ? content.trim() : '';
  const body = text.match(FENCED)?.[1] ?? text;
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(502, 'AI returned invalid JSON');
  }
}

function createPluginAi(aiProvider) {
  const generate = async (prompt, { tier = 'medium', system, json = false } = {}) => {
    const result = await Promise.resolve()
      .then(() => aiProvider.generate(prompt, { modelType: tier, systemPrompt: system }))
      .catch((err) => { throw unavailable(err?.message || String(err)); });
    if (!result?.success) throw unavailable(result?.error || 'unknown error');
    return json ? parseJson(result.content) : result.content;
  };
  return { generate };
}

module.exports = { createPluginAi };
