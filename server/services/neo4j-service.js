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

const CONFIG_DIR = DATA_DIR;
const TEMPLATE_DIR = path.resolve(__dirname, '../../data_template');
const NEO4J_CONFIG_PATH = path.join(CONFIG_DIR, 'neo4j.json');
const TEMPLATE_NEO4J_CONFIG_PATH = path.join(TEMPLATE_DIR, 'neo4j.json');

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
      console.log('🔧 Initialized neo4j.json from data_template');
    } else {
      writeJsonAtomicSync(NEO4J_CONFIG_PATH, DEFAULT_CONFIG);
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
  writeJsonAtomicSync(NEO4J_CONFIG_PATH, config);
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
  relevance: memory.metrics?.relevance || 0.5,
  interactions: memory.metrics?.interactions || 0,
  views: memory.metrics?.views || 0,
  lastAccessed: memory.metrics?.lastAccessed || new Date().toISOString(),
  source: memory.source || null,
  // Missing keeps the node's scope (shared for a new node): a partial write never widens a scoped memory
  scope: memory.scope ?? null,
  relatedUsers: memory.relatedUsers || []
});

class Neo4jService {
  constructor(options = {}) {
    // Load config from file first
    const fileConfig = loadConfig();

    // Priority: options > env vars > file config > defaults
    this.uri = options.uri || process.env.NEO4J_URI || fileConfig.uri;
    this.user = options.user || process.env.NEO4J_USER || fileConfig.user;
    this.password = options.password || process.env.NEO4J_PASSWORD || fileConfig.password;
    this.database = options.database || process.env.NEO4J_DATABASE || fileConfig.database;

    this.driver = null;
    this.connected = false;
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
    this.connectionError = null;
    this.lastErrorCode = null;
    for (const hook of connectHooks) {
      Promise.resolve()
        .then(() => hook(this))
        .catch(err => console.log(`⚠️ Neo4j connect hook failed: ${err.message}`));
    }
  }

  /**
   * Initialize connection to Neo4j
   */
  async connect() {
    if (this.connected) return true;

    this.driver = neo4j.driver(
      this.uri,
      neo4j.auth.basic(this.user, this.password),
      {
        maxConnectionPoolSize: 50,
        connectionAcquisitionTimeout: 30000
      }
    );

    // Verify connectivity
    await this.driver.verifyConnectivity();
    this.markConnected();
    console.log(`🧠 Connected to Neo4j at ${this.uri}`);
    return true;
  }

  /**
   * Check if Neo4j is available (non-throwing)
   */
  async isAvailable() {
    if (this.connected) return true;

    this.driver = neo4j.driver(
      this.uri,
      neo4j.auth.basic(this.user, this.password),
      {
        maxConnectionPoolSize: 50,
        connectionAcquisitionTimeout: 5000
      }
    );

    return this.driver.verifyConnectivity().then(() => {
      this.markConnected();
      return true;
    }).catch(() => false);
  }

  /**
   * Try to connect, capturing errors for status reporting
   */
  async tryConnect() {
    if (this.connected) return { connected: true };

    this.driver = neo4j.driver(
      this.uri,
      neo4j.auth.basic(this.user, this.password),
      {
        maxConnectionPoolSize: 50,
        connectionAcquisitionTimeout: 5000
      }
    );

    const result = await this.driver.verifyConnectivity().then(() => {
      this.markConnected();
      console.log('🧠 Connected to Neo4j');
      return { connected: true };
    }).catch(err => {
      const parsed = this.parseConnectionError(err);
      this.connectionError = parsed;
      this.lastErrorCode = parsed.code;
      this.connected = false;
      console.log(`⚠️ Neo4j: ${parsed.message} - ${parsed.details}`);
      return { connected: false, error: parsed.message };
    });

    return result;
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
    if (this.connected && this.driver) {
      await this.driver.verifyConnectivity().catch(async err => {
        const parsed = this.parseConnectionError(err);
        console.log(`⚠️ Neo4j connection lost: ${parsed.message}`);
        await this.driver.close().catch(() => {});
        this.driver = null;
        this.connected = false;
      });
    }

    // Try to connect if not connected
    if (!this.connected) {
      await this.tryConnect().catch(err => {
        const parsed = this.parseConnectionError(err);
        this.connectionError = parsed;
        this.lastErrorCode = parsed.code;
        console.log(`⚠️ Neo4j: ${parsed.message} - ${parsed.details}`);
      });
    }

    return {
      connected: this.connected,
      uri: this.uri,
      database: this.database,
      error: this.connectionError,
      errorCode: this.lastErrorCode
    };
  }

  /**
   * Close connection to Neo4j
   */
  async close() {
    if (this.driver) {
      await this.driver.close();
      this.driver = null;
      this.connected = false;
      console.log('🧠 Disconnected from Neo4j');
    }
  }

  /**
   * Disconnect and reset for reconnection with new settings
   */
  async disconnect() {
    await this.close();
    this.connectionError = null;
    this.lastErrorCode = null;
  }

  /**
   * Execute a read query
   */
  async read(cypher, params = {}) {
    await this.connect();

    const session = this.driver.session({ database: this.database });

    return session.run(cypher, params).then(result => {
      session.close();
      return result.records.map(record => record.toObject());
    }).catch(err => {
      session.close();
      console.log(`❌ Neo4j read error: ${err.message}`);
      throw err;
    });
  }

  /**
   * Execute a write query
   */
  async write(cypher, params = {}) {
    await this.connect();

    const session = this.driver.session({ database: this.database });

    return session.run(cypher, params).then(result => {
      session.close();
      return result.records.map(record => record.toObject());
    }).catch(err => {
      session.close();
      console.log(`❌ Neo4j write error: ${err.message}`);
      throw err;
    });
  }

  /**
   * Execute multiple queries in a transaction
   */
  async transaction(queries) {
    await this.connect();

    const session = this.driver.session({ database: this.database });
    const tx = session.beginTransaction();

    const results = [];
    for (const { cypher, params } of queries) {
      const result = await tx.run(cypher, params);
      results.push(result.records.map(record => record.toObject()));
    }

    await tx.commit();
    await session.close();

    return results;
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
   * Create or update a User node
   */
  async upsertUser(user) {
    const cypher = `
      MERGE (u:User {handle: $handle})
      SET u.id = $id,
          u.status = $status,
          u.joined = datetime($joined),
          u.lastSeen = datetime($lastSeen),
          u.totalInteractions = $totalInteractions
      RETURN u
    `;

    const params = {
      handle: user.handle,
      id: user.id || user.handle,
      status: user.status || 'active',
      joined: user.joined || new Date().toISOString(),
      lastSeen: user.lastSeen || new Date().toISOString(),
      totalInteractions: user.totalInteractions || 0
    };

    const result = await this.write(cypher, params);
    return result[0]?.u;
  }

  /**
   * Create relationship between memory and user (MENTIONS)
   */
  async linkMemoryToUser(memoryId, userHandle) {
    const cypher = `
      MATCH (m:Memory {id: $memoryId})
      MERGE (u:User {handle: $userHandle})
      MERGE (m)-[r:MENTIONS]->(u)
      SET r.timestamp = datetime()
      RETURN m, u
    `;

    return await this.write(cypher, { memoryId, userHandle });
  }

  /**
   * Create relationship between memories (RELATES_TO)
   */
  async linkMemories(fromMemoryId, toMemoryId, relationshipType = 'RELATES_TO') {
    const cypher = `
      MATCH (m1:Memory {id: $fromId})
      MATCH (m2:Memory {id: $toId})
      MERGE (m1)-[r:${relationshipType}]->(m2)
      SET r.timestamp = datetime()
      RETURN m1, m2
    `;

    return await this.write(cypher, { fromId: fromMemoryId, toId: toMemoryId });
  }

  /**
   * Get all memories with sorting
   * @param {number} limit - Max memories to return
   * @param {string} sort - Sort field: timestamp, importance, relevance, interactions
   * @param {string} order - Sort order: DESC or ASC
   */
  async getAllMemories(limit = 100, sort = 'timestamp', order = 'DESC') {
    // Validate sort field to prevent injection
    const validSorts = ['timestamp', 'importance', 'relevance', 'interactions', 'category'];
    const sortField = validSorts.includes(sort) ? sort : 'timestamp';
    const sortOrder = order.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    // Use toString() for timestamp to normalize mixed datetime/string types
    const sortExpr = sortField === 'timestamp' ? 'toString(m.timestamp)' : `m.${sortField}`;

    const cypher = `
      MATCH (m:Memory)
      RETURN m
      ORDER BY ${sortExpr} ${sortOrder}
      LIMIT $limit
    `;

    return await this.read(cypher, { limit: neo4j.int(limit) });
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
   * Get related memories using graph traversal
   */
  async getRelatedMemories(memoryId, limit = 5) {
    const cypher = `
      MATCH (m:Memory {id: $memoryId})
      MATCH (m)-[:RELATES_TO*1..2]-(related:Memory)
      WHERE related.id <> $memoryId
      RETURN DISTINCT related
      ORDER BY related.importance DESC
      LIMIT $limit
    `;

    return await this.read(cypher, { memoryId, limit: neo4j.int(limit) });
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
   * Get memories by category
   */
  async getMemoriesByCategory(category, limit = 10) {
    const cypher = `
      MATCH (m:Memory {category: $category})
      RETURN m
      ORDER BY m.importance DESC, m.timestamp DESC
      LIMIT $limit
    `;

    return await this.read(cypher, { category, limit: neo4j.int(limit) });
  }

  /**
   * Get memories by keywords (content or tags)
   */
  async getMemoriesByKeywords(keywords, limit = 5) {
    if (!keywords || keywords.length === 0) return [];

    const cypher = `
      MATCH (m:Memory)
      WHERE any(keyword IN $keywords WHERE
        toLower(m.content) CONTAINS toLower(keyword)
        OR any(tag IN m.tags WHERE toLower(tag) CONTAINS toLower(keyword))
      )
      RETURN m
      ORDER BY m.importance DESC, m.timestamp DESC
      LIMIT $limit
    `;

    return await this.read(cypher, { keywords, limit: neo4j.int(limit) });
  }

  /**
   * Get recent high-importance memories
   */
  async getRecentMemories(limit = 5, minImportance = 0.7) {
    const cypher = `
      MATCH (m:Memory)
      WHERE m.importance >= $minImportance
      RETURN m
      ORDER BY m.timestamp DESC
      LIMIT $limit
    `;

    return await this.read(cypher, { limit: neo4j.int(limit), minImportance });
  }

  /**
   * Get statistics
   */
  async getStatistics() {
    const cypher = `
      MATCH (m:Memory)
      WITH m.category as category, count(m) as count
      RETURN collect({category: category, count: count}) as byCategory
    `;

    const result = await this.read(cypher);
    return result[0]?.byCategory || [];
  }

  /**
   * Get graph data for visualization
   */
  async getGraphData() {
    const cypher = `
      MATCH (m:Memory)
      OPTIONAL MATCH (m)-[r:RELATES_TO|MENTIONS]->(target)
      RETURN m,
             collect({
               type: type(r),
               target: CASE WHEN target:Memory THEN target.id WHEN target:User THEN target.handle ELSE null END,
               label: CASE WHEN target:User THEN 'User' ELSE null END
             }) as relationships
      ORDER BY m.timestamp DESC
    `;

    return await this.read(cypher);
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
