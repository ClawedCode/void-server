/**
 * Anthropic API Provider
 * Direct API access to Claude models via Anthropic's API
 */

const BaseProvider = require('./base-provider');
const { backendById } = require('../ai/backends');

class AnthropicProvider extends BaseProvider {
  constructor(config) {
    super(config);
    this.endpoint = config.endpoint || 'https://api.anthropic.com/v1';
    this.apiKey = config.apiKey || '';
    this.settings = config.settings || {};
    this.apiVersion = config.apiVersion || '2023-06-01';
  }

  getHeaders() {
    return {
      'Content-Type': 'application/json',
      'x-api-key': this.apiKey,
      'anthropic-version': this.apiVersion
    };
  }

  async generate(prompt, options = {}) {
    const modelType = options.modelType || 'default';
    const model = this.getModel(modelType);

    // Images: base64 image source blocks, placed before the text.
    const messages = this.withImages(options.messages || [
      { role: 'user', content: prompt }
    ], options.images, (m, images) => ({
      ...m,
      content: [
        ...images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.base64 } })),
        ...(typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content),
      ],
    }));

    const body = {
      model,
      messages,
      max_tokens: options.max_tokens ?? this.settings.max_tokens ?? 4096,
      ...(options.systemPrompt && { system: options.systemPrompt }),
      ...(this.settings.temperature && { temperature: this.settings.temperature })
    };

    const startTime = Date.now();

    const result = await this.http.post(`${this.endpoint}/messages`, {
      headers: this.getHeaders(),
      body,
      timeout: this.timeout
    });

    const duration = Date.now() - startTime;

    if (!result.ok) return this.httpFailure(result, duration);

    const content = result.data?.content?.[0]?.text;

    if (!content) {
      return {
        success: false,
        error: 'No content in response',
        duration,
        stopReason: result.data?.stop_reason
      };
    }

    return {
      success: true,
      content,
      model,
      duration,
      usage: result.data?.usage,
      stopReason: result.data?.stop_reason
    };
  }

  async testConnection() {
    // Anthropic doesn't have a models endpoint, so we test with a simple message
    const result = await this.generate('Say "connected" in exactly that word.', {
      modelType: 'quick',
      max_tokens: 20
    });

    if (result.success) {
      return {
        success: true,
        message: `Connected to Anthropic API (${result.duration}ms response time)`
      };
    }

    return {
      success: false,
      error: result.error || 'Connection test failed'
    };
  }

  async getModels() {
    // No model listing is used here; offer the catalog's current ids (backends.js is the single source).
    const catalogModels = backendById('anthropic-api')?.models || {};
    return {
      success: true,
      models: [...new Set(Object.values(catalogModels))].map((id) => ({ id, name: id })),
      configured: Object.entries(this.config.models || {}).map(([type, model]) => ({
        type,
        model,
        description: this.getModelDescription(type)
      }))
    };
  }

  validateConfig() {
    const base = super.validateConfig();
    const errors = base.errors || [];

    if (!this.apiKey) {
      errors.push('Anthropic API key is required');
    }

    return {
      valid: errors.length === 0,
      errors: errors.length > 0 ? errors : undefined
    };
  }
}

module.exports = AnthropicProvider;
