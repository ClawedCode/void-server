/**
 * Embedding Service
 *
 * Generates semantic embeddings through Ollama (OpenAI-compatible /v1 API).
 *
 * Resolution order:
 * 1. The `embeddings` assignment in ai-providers.json (preset endpoint + model)
 * 2. OLLAMA_URL (default http://localhost:11434/v1) and
 *    OLLAMA_EMBEDDING_MODEL (default nomic-embed-text)
 *
 * EMBEDDING_PROVIDER is not read: Ollama is the only embeddings backend.
 *
 * The model's vector can be shortened to a smaller size the model was trained for (embeddingModels in
 * ai-providers.json, see embedding-models.js). Every memory records the model that embedded it
 * (modelKey); a change of endpoint, model or size is announced to onChange listeners, which re-check
 * which memories need re-embedding.
 */

const aiConfigStore = require('./ai/config-store');
const { materialize } = require('./ai/materialize');
const { ollamaEndpoint } = require('./ai/runtimes/ollama');
const {
  KNOWN_EMBEDDING_MODELS,
  normalizeModelName,
  looksLikeEmbeddingModel,
  allowedDimensions,
  truncateVector
} = require('./embedding-models');

const DEFAULT_URL = 'http://localhost:11434/v1';
const DEFAULT_MODEL = 'nomic-embed-text';

const isEmbeddingModel = (m) => looksLikeEmbeddingModel(m?.id);

// The configured size of a model, honoured only when the model can be shortened to it
const configuredDimensions = (cfg, model) => {
  const value = cfg?.embeddingModels?.[normalizeModelName(model)]?.dimensions;
  return allowedDimensions(model).includes(value) ? value : null;
};

class EmbeddingService {
  /**
   * @param {object} [deps] injectable for tests
   * @param {object} [deps.env] environment map
   * @param {Function} [deps.getConfig] returns { presets, assignments, runtimes }
   * @param {Function} [deps.fetchImpl] fetch implementation
   */
  constructor({ env = process.env, getConfig = () => aiConfigStore.getConfig(), fetchImpl = (...args) => fetch(...args) } = {}) {
    this.env = env;
    this.readConfig = getConfig;
    this.fetch = fetchImpl;
    this.providerConfig = 'ollama';
    this.dimensions = null; // learned from the model (getDimension), never assumed
    this.dimensionProbe = null;
    this.available = null;
    this.activeProvider = null;
    this.apiUrl = null;
    this.model = null;
    this.ollamaUrl = DEFAULT_URL;
    this.ollamaModel = DEFAULT_MODEL;
    this.targetDimensions = null; // the configured shorter size, or null for the model's native size
    this.listeners = new Set();
    this.signature = null;
    this.setProvider('ollama');
  }

  /** The model name recorded on every memory this service embeds (no `:latest` tag), or null. */
  modelKey() {
    return normalizeModelName(this.model);
  }

  /**
   * Run `listener({ model, dimensions, apiUrl })` whenever the endpoint, model or configured size changes.
   * Returns an unsubscribe function.
   */
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  announceIfChanged() {
    const signature = `${this.apiUrl}|${this.modelKey()}|${this.targetDimensions}`;
    const previous = this.signature;
    this.signature = signature;
    if (previous === null || previous === signature) return;
    console.log(`📊 Embedding model is now ${this.modelKey()}${this.targetDimensions ? ` at ${this.targetDimensions} dimensions` : ''}`);
    const change = { model: this.modelKey(), dimensions: this.targetDimensions, apiUrl: this.apiUrl };
    for (const listener of this.listeners) {
      Promise.resolve()
        .then(() => listener(change))
        .catch(err => console.log(`⚠️ Embedding model change listener failed: ${err.message}`));
    }
  }

  // The vector as memories store it: shortened to the configured size when one is set
  fit(vector) {
    return this.targetDimensions ? truncateVector(vector, this.targetDimensions) : vector;
  }

  readConfigOrNull() {
    // Narrow guard: only the typed CONFIG_CORRUPT error is absorbed; anything else still throws.
    try {
      return this.readConfig() || {};
    } catch (err) {
      if (err?.code !== 'CONFIG_CORRUPT') throw err;
      return null;
    }
  }

  /**
   * Resolve endpoint + model from the embeddings assignment, else env defaults
   */
  resolveTarget() {
    const cfg = this.readConfigOrNull();
    // A corrupt ai-providers.json leaves embeddings unconfigured (unavailable) until the user repairs it.
    if (!cfg) return { url: null, model: null, dimensions: null };
    const assignment = cfg.assignments?.embeddings;
    const preset = assignment && cfg.presets?.[assignment.preset];
    if (preset) {
      const m = materialize(preset, { runtimes: cfg.runtimes, env: this.env });
      if (m.ok && m.resolved.endpoint) {
        const model = assignment.model || this.env.OLLAMA_EMBEDDING_MODEL || DEFAULT_MODEL;
        return { url: m.resolved.endpoint, model, dimensions: configuredDimensions(cfg, model) };
      }
    }
    const model = this.env.OLLAMA_EMBEDDING_MODEL || DEFAULT_MODEL;
    return {
      url: `${ollamaEndpoint(this.env, cfg.runtimes?.ollama)}/v1`,
      model,
      dimensions: configuredDimensions(cfg, model)
    };
  }

  /**
   * Initialize embedding service (Ollama is the only provider)
   */
  async initialize() {
    this.setProvider('ollama');
    const reachable = await this.checkProvider('ollama');
    console.log(`📊 Embedding service: Ollama ${reachable ? 'ready' : 'not reachable'} at ${this.apiUrl}`);
    return this.activeProvider;
  }

  /**
   * Set the active embedding provider (only 'ollama' exists)
   */
  setProvider(provider = 'ollama') {
    if (provider !== 'ollama') return;
    const { url, model, dimensions } = this.resolveTarget();
    this.activeProvider = 'ollama';
    this.ollamaUrl = url;
    this.ollamaModel = model;
    this.apiUrl = url;
    this.model = model;
    this.targetDimensions = dimensions;
    this.available = null; // Reset availability check
    this.announceIfChanged();
  }

  /**
   * Check if the provider is reachable
   */
  async checkProvider() {
    if (!this.ollamaUrl) return false;
    const response = await this.fetch(`${this.ollamaUrl}/models`, {
      signal: AbortSignal.timeout(3000)
    }).catch(() => null);
    return response?.ok || false;
  }

  /**
   * Check if embedding service is available (non-throwing)
   */
  async isAvailable() {
    if (!this.apiUrl) {
      await this.initialize();
    }

    if (!this.apiUrl) {
      this.available = false;
      return false;
    }

    const response = await this.fetch(`${this.apiUrl}/models`, {
      signal: AbortSignal.timeout(3000)
    }).catch(() => null);

    if (!response?.ok) {
      this.available = false;
      return false;
    }

    const data = await response.json();
    this.available = data.data?.some(isEmbeddingModel) || false;

    return this.available;
  }

  /**
   * Generate embedding for a single text
   */
  async generateEmbedding(text) {
    return (await this.embed(text))?.embedding || null;
  }

  /**
   * Embed one text and say which model did it: { embedding, model }, or null when the model is unavailable,
   * fails, or the model was switched while it answered (the vector would be recorded under the wrong model).
   */
  async embed(text) {
    if (!text || typeof text !== 'string') {
      return null;
    }
    const model = this.modelKey();
    const vector = await this.requestEmbedding(text);
    if (!vector) return null;
    if (this.modelKey() !== model) {
      console.log(`⚠️ Embedding model changed from ${model} to ${this.modelKey()} during a request: the vector is dropped`);
      return null;
    }
    return { embedding: vector, model };
  }

  async requestEmbedding(text) {

    // Check availability if unknown
    if (this.available === null) {
      await this.isAvailable();
    }

    if (!this.available) {
      return null;
    }

    const response = await this.fetch(`${this.apiUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer not-needed'
      },
      body: JSON.stringify({
        model: this.model,
        input: text
      })
    });

    if (!response.ok) {
      console.log(`⚠️ Embedding generation failed: ${response.status}`);
      return null;
    }

    const data = await response.json();
    return this.fit(data.data[0].embedding);
  }

  /**
   * The current model's embedding size, from one probe embedding cached per endpoint and model.
   * Null when the model is unreachable.
   */
  async getDimension() {
    const key = `${this.apiUrl}|${this.model}|${this.targetDimensions}`;
    if (this.dimensionProbe?.key === key) return this.dimensionProbe.dimension;

    if (!await this.isAvailable()) return null;
    const vector = await this.generateEmbedding('dimension probe');
    if (!Array.isArray(vector) || vector.length === 0) return null;

    this.dimensionProbe = { key, dimension: vector.length };
    this.dimensions = vector.length;
    return vector.length;
  }

  /**
   * Generate embeddings for multiple texts in batch. The result lines up with `texts`. When a batch
   * request fails, its texts are tried one by one, so one text the model refuses does not cost the others;
   * a text the model did not answer comes back as null. Empty when the model is unavailable.
   */
  async generateEmbeddingsBatch(texts, options = {}) {
    if (!Array.isArray(texts) || texts.length === 0) {
      return [];
    }

    // Check availability if unknown
    if (this.available === null) {
      await this.isAvailable();
    }

    if (!this.available) {
      return [];
    }

    const batchSize = options.batchSize || 100;
    const allEmbeddings = [];

    // Process in batches to avoid overwhelming the API
    for (let i = 0; i < texts.length; i += batchSize) {
      const batch = texts.slice(i, i + batchSize);

      console.log(`📊 Generating embeddings ${i + 1}-${Math.min(i + batchSize, texts.length)} of ${texts.length}...`);

      const vectors = await this.requestBatch(batch);
      if (vectors) {
        allEmbeddings.push(...vectors);
        continue;
      }
      if (batch.length === 1) {
        allEmbeddings.push(null);
        continue;
      }
      console.log(`⚠️ Batch embedding failed: embedding its ${batch.length} texts one by one`);
      for (const text of batch) {
        allEmbeddings.push((await this.requestBatch([text]))?.[0] ?? null);
      }
    }

    return allEmbeddings;
  }

  // One embeddings request for `batch`: the vectors in input order, or null when the request failed
  async requestBatch(batch) {
    const response = await this.fetch(`${this.apiUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer not-needed'
      },
      body: JSON.stringify({
        model: this.model,
        input: batch
      })
    }).catch(err => ({ ok: false, status: err.message }));

    if (!response.ok) {
      console.log(`⚠️ Batch embedding failed: ${response.status}`);
      return null;
    }

    const data = await response.json();
    // OpenAI-style responses carry each input's index; order by it rather than trusting the array order
    const items = [...(data.data || [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    return batch.map((_, j) => (items[j]?.embedding ? this.fit(items[j].embedding) : null));
  }

  /**
   * Calculate cosine similarity between two embedding vectors
   */
  cosineSimilarity(embedding1, embedding2) {
    if (!embedding1 || !embedding2) return 0;
    if (embedding1.length !== embedding2.length) return 0;

    let dotProduct = 0;
    let norm1 = 0;
    let norm2 = 0;

    for (let i = 0; i < embedding1.length; i++) {
      dotProduct += embedding1[i] * embedding2[i];
      norm1 += embedding1[i] * embedding1[i];
      norm2 += embedding2[i] * embedding2[i];
    }

    const denominator = Math.sqrt(norm1) * Math.sqrt(norm2);
    if (denominator === 0) return 0;

    return dotProduct / denominator;
  }

  /**
   * Get service status
   */
  getStatus() {
    return {
      provider: this.activeProvider,
      apiUrl: this.apiUrl,
      model: this.model,
      modelKey: this.modelKey(),
      targetDimensions: this.targetDimensions,
      dimensions: this.dimensions,
      available: this.available
    };
  }

  /**
   * Get comprehensive status including provider reachability
   */
  async getFullStatus() {
    const ollamaAvailable = await this.checkProvider('ollama');

    return {
      provider: this.activeProvider,
      providerConfig: this.providerConfig,
      apiUrl: this.apiUrl,
      model: this.model,
      modelKey: this.modelKey(),
      targetDimensions: this.targetDimensions,
      dimensions: this.dimensions,
      available: this.available,
      providers: {
        ollama: {
          available: ollamaAvailable,
          url: this.ollamaUrl,
          model: this.ollamaModel
        }
      }
    };
  }

  /**
   * Embedding models: those Ollama has (`embedding`, as Ollama names them), the known models with whether
   * each is installed and the sizes it can be shortened to (`catalog`), and the model in use (`current`).
   */
  async getAvailableModels() {
    // dimensions: the configured shorter size or null; measured: the size the last probe returned
    const current = { model: this.modelKey(), dimensions: this.targetDimensions, measured: this.dimensions };
    const catalogWith = (installed) => KNOWN_EMBEDDING_MODELS.map(m => ({ ...m, installed: installed.has(m.id) }));
    // { "<model>": { dimensions } } from ai-providers.json: the size chosen for each model
    const configured = this.readConfigOrNull()?.embeddingModels || {};
    const response = await this.fetch(`${this.apiUrl}/models`, {
      signal: AbortSignal.timeout(3000)
    }).catch(() => null);

    if (!response?.ok) {
      return { embedding: [], catalog: catalogWith(new Set()), current, configured, error: 'Ollama is not reachable' };
    }

    const data = await response.json();
    const embedding = (data.data || []).filter(isEmbeddingModel).map(m => m.id);
    return { embedding, catalog: catalogWith(new Set(embedding.map(normalizeModelName))), current, configured };
  }


  /**
   * Test connection to Ollama
   */
  async testConnection() {
    if (!this.apiUrl) {
      this.setProvider('ollama');
    }

    const response = await this.fetch(`${this.apiUrl}/models`).catch(() => null);

    if (!response?.ok) {
      return {
        connected: false,
        provider: this.activeProvider,
        error: 'Cannot connect to ollama. Make sure it is running.'
      };
    }

    const data = await response.json();
    const hasEmbeddingModel = data.data?.some(isEmbeddingModel) || false;

    this.available = hasEmbeddingModel;

    return {
      connected: true,
      provider: this.activeProvider,
      models: data.data?.map(m => m.id) || [],
      hasEmbeddingModel
    };
  }

  /**
   * Set the embedding model to use
   */
  setModel(modelName) {
    this.model = modelName;
    this.targetDimensions = configuredDimensions(this.readConfigOrNull(), modelName);
    this.available = null; // Reset availability check
    this.announceIfChanged();
  }
}

// Singleton instance
let instance = null;

function getEmbeddingService() {
  if (!instance) {
    instance = new EmbeddingService();
  }
  return instance;
}

module.exports = { EmbeddingService, getEmbeddingService };
