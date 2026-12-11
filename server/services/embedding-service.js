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
 */

const aiConfigStore = require('./ai/config-store');
const { materialize } = require('./ai/materialize');
const { ollamaEndpoint } = require('./ai/runtimes/ollama');

const DEFAULT_URL = 'http://localhost:11434/v1';
const DEFAULT_MODEL = 'nomic-embed-text';

const isEmbeddingModel = (m) => m.id.includes('nomic-embed') || m.id.includes('embed');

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
    this.setProvider('ollama');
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
    if (!cfg) return { url: null, model: null };
    const assignment = cfg.assignments?.embeddings;
    const preset = assignment && cfg.presets?.[assignment.preset];
    if (preset) {
      const m = materialize(preset, { runtimes: cfg.runtimes, env: this.env });
      if (m.ok && m.resolved.endpoint) {
        return { url: m.resolved.endpoint, model: assignment.model || this.env.OLLAMA_EMBEDDING_MODEL || DEFAULT_MODEL };
      }
    }
    return {
      url: `${ollamaEndpoint(this.env, cfg.runtimes?.ollama)}/v1`,
      model: this.env.OLLAMA_EMBEDDING_MODEL || DEFAULT_MODEL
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
    const { url, model } = this.resolveTarget();
    this.activeProvider = 'ollama';
    this.ollamaUrl = url;
    this.ollamaModel = model;
    this.apiUrl = url;
    this.model = model;
    this.available = null; // Reset availability check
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
    if (!text || typeof text !== 'string') {
      return null;
    }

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
    return data.data[0].embedding;
  }

  /**
   * The current model's embedding size, from one probe embedding cached per endpoint and model.
   * Null when the model is unreachable.
   */
  async getDimension() {
    const key = `${this.apiUrl}|${this.model}`;
    if (this.dimensionProbe?.key === key) return this.dimensionProbe.dimension;

    if (!await this.isAvailable()) return null;
    const vector = await this.generateEmbedding('dimension probe');
    if (!Array.isArray(vector) || vector.length === 0) return null;

    this.dimensionProbe = { key, dimension: vector.length };
    this.dimensions = vector.length;
    return vector.length;
  }

  /**
   * Generate embeddings for multiple texts in batch. The result lines up with `texts`; a batch the
   * model did not answer (unreachable, error status) comes back as nulls. Empty when the model is
   * unavailable.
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
        // Return partial results with nulls for failed batch
        allEmbeddings.push(...batch.map(() => null));
        continue;
      }

      const data = await response.json();
      // OpenAI-style responses carry each input's index; order by it rather than trusting the array order
      const items = [...(data.data || [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      allEmbeddings.push(...batch.map((_, j) => items[j]?.embedding || null));
    }

    return allEmbeddings;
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
   * Find most similar embeddings to a query embedding
   */
  findMostSimilar(queryEmbedding, embeddings, limit = 5) {
    if (!queryEmbedding || !embeddings || embeddings.length === 0) {
      return [];
    }

    const similarities = embeddings
      .filter(e => e.vector)
      .map((embedding, index) => ({
        index,
        similarity: this.cosineSimilarity(queryEmbedding, embedding.vector),
        data: embedding.data
      }));

    return similarities
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
  }

  /**
   * Get service status
   */
  getStatus() {
    return {
      provider: this.activeProvider,
      apiUrl: this.apiUrl,
      model: this.model,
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
   * List embedding models reported by Ollama
   */
  async getAvailableModels() {
    const response = await this.fetch(`${this.apiUrl}/models`, {
      signal: AbortSignal.timeout(3000)
    }).catch(() => null);

    if (!response?.ok) {
      return { embedding: [], error: 'Ollama is not reachable' };
    }

    const data = await response.json();
    return {
      embedding: (data.data || []).filter(isEmbeddingModel).map(m => m.id)
    };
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
    this.available = null; // Reset availability check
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
