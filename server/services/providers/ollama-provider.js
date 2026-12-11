/**
 * Ollama Provider
 * Generates through Ollama's native /api/chat with thinking turned off (think: false), so reasoning
 * models answer directly instead of spending the token budget on a hidden monologue. Model listing and
 * the connection test stay on the OpenAI-compatible /v1 API (inherited). Embeddings live elsewhere
 * (embedding-service.js) and are not affected.
 */

const OpenAIProvider = require('./openai-provider');

class OllamaProvider extends OpenAIProvider {
  constructor(config) {
    super(config);
    // The preset resolves to the OpenAI-compatible base (".../v1"); the native API sits at the root.
    this.nativeEndpoint = String(this.endpoint).replace(/\/+$/, '').replace(/\/v1$/, '');
  }

  async generate(prompt, options = {}) {
    const model = this.getModel(options.modelType || 'default');
    // Images: the native API takes bare base64 strings in the message's `images` field.
    const messages = [
      ...(options.systemPrompt ? [{ role: 'system', content: options.systemPrompt }] : []),
      ...this.withImages(options.messages || [{ role: 'user', content: prompt }], options.images,
        (m, images) => ({ ...m, images: images.map((img) => img.base64) })),
    ];
    const temperature = options.temperature ?? this.settings.temperature;
    const numPredict = options.max_tokens ?? this.settings.max_tokens;
    const body = {
      model,
      messages,
      stream: false,
      think: false,
      options: {
        ...(temperature !== undefined && { temperature }),
        ...(numPredict !== undefined && { num_predict: numPredict }),
      },
    };

    const startTime = Date.now();
    const result = await this.http.post(`${this.nativeEndpoint}/api/chat`, {
      headers: this.getHeaders(),
      body,
      timeout: this.timeout,
    });
    const duration = Date.now() - startTime;

    if (!result.ok) return this.httpFailure(result, duration);

    const data = result.data || {};
    const content = data.message?.content;
    if (!content) {
      return { success: false, error: 'No content in response', duration, stopReason: data.done_reason };
    }
    return {
      success: true,
      content,
      model: data.model || model,
      duration,
      usage: { prompt_eval_count: data.prompt_eval_count, eval_count: data.eval_count },
      stopReason: data.done_reason,
    };
  }
}

module.exports = OllamaProvider;
