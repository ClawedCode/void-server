/**
 * Neo4j Service
 *
 * Manages connections to Neo4j graph database and provides
 * query builders for memory and relationship management.
 */

const neo4j = require('neo4j-driver');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../utils/data-dir');
const { writeJsonAtomicSync } = require('../lib/atomic-json');
const { notWithdrawnImport } = require('./memory-record-state');

const CONFIG_DIR = DATA_DIR;
const TEMPLATE_DIR = path.resolve(__dirname, '../../data_template');
const NEO4J_CONFIG_PATH = path.join(CONFIG_DIR, 'neo4j.json');
const TEMPLATE_NEO4J_CONFIG_PATH = path.join(TEMPLATE_DIR, 'neo4j.json');
// neo4j.json holds the database password: owner-only
const SECRET = { mode: 0o600 };

// Run on every (re)connect of a service, e.g. to create indexes. Hooks run async; a failure is logged.
const connectHooks = new Set();
const onNeo4jConnect = (hook) => {
  connectHooks.add(hook);
  return () => connectHooks.delete(hook);
};

const DEFAULT_CONFIG = {
  uri: 'bolt://localhost:7687',
  user: 'neo4j',
  password: 'voidserver',
  database: 'neo4j',  // Community Edition only supports default database
  memoryEnabled: true // Global toggle for memory system
};

/**
 * Load Neo4j configuration from file
 */
function loadConfig() {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
  }

  if (!fs.existsSync(NEO4J_CONFIG_PATH)) {
    // Copy from data_template if available, otherwise use defaults
    if (fs.existsSync(TEMPLATE_NEO4J_CONFIG_PATH)) {
      fs.copyFileSync(TEMPLATE_NEO4J_CONFIG_PATH, NEO4J_CONFIG_PATH);
      fs.chmodSync(NEO4J_CONFIG_PATH, SECRET.mode);
      console.log('🔧 Initialized neo4j.json from data_template');
    } else {
      writeJsonAtomicSync(NEO4J_CONFIG_PATH, DEFAULT_CONFIG, SECRET);
    }
  }

  const saved = JSON.parse(fs.readFileSync(NEO4J_CONFIG_PATH, 'utf8'));
  return { ...DEFAULT_CONFIG, ...saved };
}

/**
 * Save Neo4j configuration to file
 */
function saveConfig(config) {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
  }
  writeJsonAtomicSync(NEO4J_CONFIG_PATH, config, SECRET);
}

// The properties every Memory write sets on node m
const MEMORY_SET = `
  SET m.content = $content,
      m.category = $category,
      m.stage = $stage,
      m.importance = $importance,
      m.timestamp = datetime($timestamp),
      m.tags = $tags,
      m.type = $type,
      m.context = $context,
      m.impact = $impact,
      m.significance = $significance,
      m.embedding = $embedding,
      m.embeddingModel = $embeddingModel,
      m.relevance = $relevance,
      m.interactions = $interactions,
      m.views = $views,
      m.lastAccessed = datetime($lastAccessed),
      m.source = $source,
      m.scope = coalesce($scope, m.scope, 'shared'),
      m.relatedUsers = $relatedUsers
`;

const memoryParams = (memory) => ({
  id: memory.id,
  content: memory.content?.text || memory.content || '',
  category: memory.category || 'emergence',
  stage: memory.stage || 1,
  importance: memory.importance || 0.5,
  timestamp: memory.timestamp || new Date().toISOString(),
  tags: memory.tags || [],
  type: memory.type || 'observation',
  context: memory.content?.context || '',
  impact: memory.content?.impact || '',
  significance: memory.content?.significance || 'normal',
  embedding: memory.embedding || null,
  // The model that made the embedding (embedding-service modelKey); none without an embedding
  embeddingModel: memory.embedding ? memory.embeddingModel || null : null,
  relevance: memory.metrics?.relevance || 0.5,
  interactions: memory.metrics?.interactions || 0,
  views: memory.metrics?.views || 0,
  lastAccessed: memory.metrics?.lastAccessed || new Date().toISOString(),
  source: memory.source || null,
  // Missing keeps the node's scope (shared for a new node): a partial write never widens a scoped memory
  scope: memory.scope ?? null,
  relatedUsers: memory.relatedUsers || []
});

// How much of a memory's text the graph view gets
const GRAPH_PREVIEW_LENGTH = 200;

const DRIVER_CONFIG = { maxConnectionPoolSize: 50, connectionAcquisitionTimeout: 5000 };

// While Neo4j is down, isAvailable()/connect() reuse the last failure for this long instead of probing again
const RETRY_INTERVAL_MS = 5000;

// Errors that mean the server is unreachable, as opposed to a bad query
const CONNECTION_ERROR_CODES = new Set([neo4j.error.SERVICE_UNAVAILABLE, neo4j.error.SESSION_EXPIRED]);
const isConnectionError = (err) => CONNECTION_ERROR_CODES.has(err?.code);

class Neo4jService {
  constructor(options = {}) {
    // Load config from file first
    const fileConfig = loadConfig();

    // Priority: options > env vars > file config > defaults
    this.uri = options.uri || process.env.NEO4J_URI || fileConfig.uri;
    this.user = options.user || process.env.NEO4J_USER || fileConfig.user;
    this.password = options.password || process.env.NEO4J_PASSWORD || fileConfig.password;
    this.database = options.database || process.env.NEO4J_DATABASE || fileConfig.database;

    // The neo4j-driver module (tests pass a fake) and how long a failed attempt is reused
    this.driverModule = options.driverModule || neo4j;
    this.retryIntervalMs = options.retryIntervalMs ?? RETRY_INTERVAL_MS;

    // At most one driver at a time; `connecting` is the attempt in flight, shared by concurrent callers
    this.driver = null;
    this.connected = false;
    this.connecting = null;
    this.failedAt = 0;
    this.lastFailure = null;
    this.connectionError = null;
    this.lastErrorCode = null;

    // Log if using environment variable overrides
    if (process.env.NEO4J_URI) {
      console.log(`🔧 Neo4j URI from environment: ${this.uri}`);
    }
  }

  /**
   * Get current configuration (without password)
   */
  getConfig() {
    const fileConfig = loadConfig();
    return {
      uri: this.uri,
      user: this.user,
      database: this.database,
      hasPassword: !!this.password,
      memoryEnabled: fileConfig.memoryEnabled !== false
    };
  }

  /**
   * Check if memory system is globally enabled
   */
  isMemoryEnabled() {
    const fileConfig = loadConfig();
    return fileConfig.memoryEnabled !== false;
  }

  /**
   * Set memory system enabled/disabled
   */
  setMemoryEnabled(enabled) {
    const fileConfig = loadConfig();
    fileConfig.memoryEnabled = enabled;
    saveConfig(fileConfig);
    console.log(`🧠 Memory system ${enabled ? 'enabled' : 'disabled'}`);
    return enabled;
  }

  /**
   * Update configuration and reconnect
   */
  async updateConfig(newConfig) {
    // Update instance properties
    if (newConfig.uri) this.uri = newConfig.uri;
    if (newConfig.user) this.user = newConfig.user;
    if (newConfig.password && newConfig.password !== '••••••••') {
      this.password = newConfig.password;
    }
    if (newConfig.database) this.database = newConfig.database;

    // Save to file (don't save env var overrides)
    if (!process.env.NEO4J_URI) {
      const configToSave = {
        uri: this.uri,
        user: this.user,
        password: this.password,
        database: this.database
      };
      saveConfig(configToSave);
    }

    // Disconnect existing connection
    await this.disconnect();

    // Try to reconnect with new settings
    return await this.tryConnect();
  }

  /**
   * Parse Neo4j error into user-friendly message
   */
  parseConnectionError(error) {
    const code = error.code || '';
    const message = error.message || '';

    // Connection refused - Neo4j not running
    if (code === 'ServiceUnavailable' || message.includes('Failed to connect')) {
      return {
        code: 'NOT_RUNNING',
        message: 'Neo4j is not running',
        details: 'Please start Neo4j to enable the memory system.',
        help: [
          'Click "Start Neo4j" to start it automatically (Docker or Homebrew)',
          'If using Neo4j Desktop: Open the app and start your database',
          'If using Docker manually: Run "docker compose up -d neo4j"',
          'See docs/CHAT.md for setup instructions'
        ]
      };
    }

    // Authentication failed
    if (code === 'Neo.ClientError.Security.Unauthorized' || message.includes('authentication')) {
      return {
        code: 'AUTH_FAILED',
        message: 'Neo4j authentication failed',
        details: 'Check your Neo4j username and password.',
        help: [
          'Default credentials: neo4j / voidserver',
          'Set NEO4J_USER and NEO4J_PASSWORD in .env file',
          'Or update password in Neo4j Browser at http://localhost:7474'
        ]
      };
    }

    // Database not found
    if (message.includes('database') && message.includes('not found')) {
      return {
        code: 'DB_NOT_FOUND',
        message: 'Neo4j database not found',
        details: `Database "${this.database}" does not exist.`,
        help: [
          'Create the database in Neo4j Browser',
          'Or set NEO4J_DATABASE=neo4j in .env file'
        ]
      };
    }

    // Generic error
    return {
      code: 'CONNECTION_ERROR',
      message: 'Cannot connect to Neo4j',
      details: message,
      help: [
        'Ensure Neo4j is installed and running',
        'Check the connection URI: ' + this.uri,
        'See docs/CHAT.md for setup instructions'
      ]
    };
  }

  /**
   * Record a successful connection and run the connect hooks (without waiting for them)
   */
  markConnected() {
    this.connected = true;
    this.failedAt = 0;
    this.lastFailure = null;
    this.connectionError = null;
    this.lastErrorCode = null;
    for (const hook of connectHooks) {
      Promise.resolve()
        .then(() => hook(this))
        .catch(err => console.log(`⚠️ Neo4j connect hook failed: ${err.message}`));
    }
  }

  /**
   * Record a failed attempt or a lost connection: the service reports unavailable until a later
   * attempt succeeds. Logs only when the error changes, so a Neo4j that stays down is not spammed.
   */
  markDisconnected(err) {
    const parsed = this.parseConnectionError(err);
    if (this.connected || parsed.code !== this.lastErrorCode) {
      console.log(`⚠️ Neo4j: ${parsed.message} - ${parsed.details}`);
    }
    this.connected = false;
    this.failedAt = Date.now();
    this.lastFailure = err;
    this.connectionError = parsed;
    this.lastErrorCode = parsed.code;
  }

  /**
   * Resolve once connected, verifying the current driver or opening one. Concurrent callers share
   * one attempt; a failed attempt closes its driver and, unless `force`, is reused (rejecting with
   * the same error) for retryIntervalMs so a down Neo4j is not probed on every call.
   */
  ensureDriver({ force = false } = {}) {
    if (this.connected) return Promise.resolve();
    if (this.connecting) return this.connecting;
    if (!force && this.lastFailure && Date.now() - this.failedAt < this.retryIntervalMs) {
      return Promise.reject(this.lastFailure);
    }

    const { driverModule: mod } = this;
    const driver = this.driver || (this.driver = mod.driver(this.uri, mod.auth.basic(this.user, this.password), DRIVER_CONFIG));
    this.connecting = driver.verifyConnectivity().then(() => {
      this.markConnected();
      console.log(`🧠 Connected to Neo4j at ${this.uri}`);
    }, async err => {
      this.markDisconnected(err);
      if (this.driver === driver) this.driver = null;
      await driver.close().catch(() => {});
      throw err;
    }).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  /**
   * Initialize connection to Neo4j (throws when it cannot connect)
   */
  async connect() {
    await this.ensureDriver();
    return true;
  }

  /**
   * Check if Neo4j is available (non-throwing)
   */
  async isAvailable() {
    return this.ensureDriver().then(() => true, () => false);
  }

  /**
   * Try to connect now (ignoring the retry interval), capturing errors for status reporting
   */
  async tryConnect() {
    return this.ensureDriver({ force: true }).then(
      () => ({ connected: true }),
      () => ({ connected: false, error: this.connectionError?.message })
    );
  }

  /**
   * A query failed: if Neo4j is unreachable, stop reporting it as available
   */
  noteQueryError(err) {
    if (this.connected && isConnectionError(err)) this.markDisconnected(err);
  }

  /**
   * Get connection status with detailed error info
   */
  getStatus() {
    return {
      connected: this.connected,
      uri: this.uri,
      database: this.database,
      error: this.connectionError,
      errorCode: this.lastErrorCode
    };
  }

  /**
   * Get full status including connection attempt
   */
  async getFullStatus() {
    // Re-verify a cached connection so a Neo4j that died after connecting shows as down
    if (this.connected) {
      await this.driver.verifyConnectivity().catch(err => this.markDisconnected(err));
    }

    // Try to connect if not connected
    if (!this.connected) await this.tryConnect();

    return this.getStatus();
  }

  /**
   * Close connection to Neo4j (after any attempt in flight settles)
   */
  async close() {
    await this.connecting?.catch(() => {});
    const driver = this.driver;
    this.driver = null;
    this.connected = false;
    if (driver) {
      await driver.close();
      console.log('🧠 Disconnected from Neo4j');
    }
  }

  /**
   * Disconnect and reset for reconnection with new settings
   */
  async disconnect() {
    await this.close();
    this.failedAt = 0;
    this.lastFailure = null;
    this.connectionError = null;
    this.lastErrorCode = null;
  }

  /**
   * Run one auto-commit query and resolve to plain record objects
   */
  async runQuery(kind, cypher, params) {
    await this.connect();

    const session = this.driver.session({ database: this.database });

    return session.run(cypher, params).then(result => {
      session.close();
      return result.records.map(record => record.toObject());
    }).catch(err => {
      session.close();
      console.log(`❌ Neo4j ${kind} error: ${err.message}`);
      this.noteQueryError(err);
      throw err;
    });
  }

  /**
   * Execute a read query
   */
  async read(cypher, params = {}) {
    return this.runQuery('read', cypher, params);
  }

  /**
   * Execute a write query
   */
  async write(cypher, params = {}) {
    return this.runQuery('write', cypher, params);
  }

  /**
   * Run `work` in one managed write transaction: it commits when work resolves and rolls back when
   * it throws. work receives { run(cypher, params) } that resolves to plain record objects.
   */
  async executeWrite(work) {
    await this.connect();

    const session = this.driver.session({ database: this.database });
    const toObjects = result => result.records.map(record => record.toObject());

    return session
      .executeWrite(tx => work({ run: (cypher, params = {}) => tx.run(cypher, params).then(toObjects) }))
      .catch(err => {
        this.noteQueryError(err);
        throw err;
      })
      .finally(() => session.close());
  }

  /**
   * Create or update a Memory node
   */
  async upsertMemory(memory) {
    const result = await this.write(`MERGE (m:Memory {id: $id}) ${MEMORY_SET} RETURN m`, memoryParams(memory));
    return result[0]?.m;
  }

  /**
   * Create a Memory node. Resolves null, writing nothing, when a node with that id already exists:
   * creating never overwrites another memory.
   */
  async createMemory(memory) {
    const cypher = `
      OPTIONAL MATCH (existing:Memory {id: $id})
      WITH existing WHERE existing IS NULL
      CREATE (m:Memory {id: $id})
      ${MEMORY_SET}
      // When this server wrote it: for a memory from someone else, its timestamp is the sender's claim (ADR 0021)
      SET m.receivedAt = datetime()
      RETURN m
    `;
    const result = await this.write(cypher, memoryParams(memory));
    return result[0]?.m ?? null;
  }

  /**
   * Delete a Memory node
   */
  async deleteMemory(memoryId) {
    const cypher = `
      MATCH (m:Memory {id: $memoryId})
      DETACH DELETE m
      RETURN count(m) as deleted
    `;

    const result = await this.write(cypher, { memoryId });
    return result[0]?.deleted > 0;
  }

  /**
   * Get memory by ID
   */
  async getMemory(memoryId) {
    const cypher = `
      MATCH (m:Memory {id: $memoryId})
      RETURN m
    `;

    const result = await this.read(cypher, { memoryId });
    return result[0]?.m || null;
  }

  /**
   * Get related memories using graph traversal (a RELATES_TO link the owner revoked is not followed). `withdrawn: false` leaves out imported memories whose record was
   * withdrawn (memory-record-state.isWithdrawnImport) before the LIMIT.
   */
  async getRelatedMemories(memoryId, limit = 5, { withdrawn = true } = {}) {
    const cypher = `
      MATCH (m:Memory {id: $memoryId})
      MATCH p = (m)-[:RELATES_TO*1..2]-(related:Memory)
      WHERE related.id <> $memoryId AND all(r IN relationships(p) WHERE r.revokedAt IS NULL)
        AND ($withdrawn OR ${notWithdrawnImport('related')})
      RETURN DISTINCT related
      ORDER BY related.importance DESC
      LIMIT $limit
    `;

    return await this.read(cypher, { memoryId, limit: neo4j.int(limit), withdrawn: withdrawn !== false });
  }

  /**
   * Record an interaction with a memory (increases relevance)
   */
  async recordMemoryAccess(memoryId) {
    const cypher = `
      MATCH (m:Memory {id: $memoryId})
      SET m.views = coalesce(m.views, 0) + 1,
          m.lastAccessed = datetime(),
          m.relevance = CASE
            WHEN m.relevance < 1.0 THEN m.relevance + 0.01
            ELSE 1.0
          END
      RETURN m
    `;

    return await this.write(cypher, { memoryId });
  }

  /**
   * Graph data for visualization: the newest `limit` memories, each with only the fields the graph shows
   * (never the embedding or the full text), and their outgoing RELATES_TO, MENTIONS, SUPERSEDES and CONTRADICTS
   * relationships
   */
  // The newest `limit` memories, of those matching `filter` ({ where, params } on m, from memory-graph-scope). Every
  // outgoing link comes with whether the owner revoked it (the view hides those by default); an entity target comes
  // with its name and kind (ADR 0021)
  async getGraphData(limit, filter = { where: '', params: {} }) {
    const cypher = `
      MATCH (m:Memory)
      ${filter.where}
      WITH m ORDER BY m.timestamp DESC LIMIT $limit
      OPTIONAL MATCH (m)-[r:RELATES_TO|MENTIONS|SUPERSEDES|CONTRADICTS]->(target)
      WITH m, collect(CASE WHEN target:Memory OR target:User OR target:Entity THEN {
               type: toLower(type(r)),
               target: CASE WHEN target:Memory OR target:Entity THEN target.id ELSE target.handle END,
               user: target:User,
               entity: CASE WHEN target:Entity THEN { name: target.name, kind: target.kind } END,
               kind: r.kind,
               revoked: r.revokedAt IS NOT NULL
             } END) AS relationships
      RETURN m.id AS id, m.category AS category, m.stage AS stage, m.timestamp AS timestamp, m.tags AS tags,
             m.importance AS importance, m.source AS source, m.recordRoot IS NOT NULL AS recorded,
             m.recordWithdrawnAt IS NOT NULL AS withdrawn, size(coalesce(m.mergedFrom, [])) AS merged,
             EXISTS {
               MATCH (n:Memory)-[s:SUPERSEDES]->(m) WHERE s.revokedAt IS NULL AND ${notWithdrawnImport('n')}
             } AS superseded,
             left(coalesce(m.content, ''), $previewLength) AS contentPreview, relationships
      ORDER BY timestamp DESC
    `;

    return await this.read(cypher, { ...filter.params, limit: neo4j.int(limit), previewLength: neo4j.int(GRAPH_PREVIEW_LENGTH) });
  }
}

// Singleton instance
let instance = null;

function getNeo4jService() {
  if (!instance) {
    instance = new Neo4jService();
  }
  return instance;
}

// Shutdown hook: closes the shared driver if one was ever created.
const closeNeo4j = () => (instance ? instance.close() : Promise.resolve());

module.exports = { Neo4jService, getNeo4jService, closeNeo4j, onNeo4jConnect };
