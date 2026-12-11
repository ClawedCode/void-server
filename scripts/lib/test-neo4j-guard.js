// Test code (seeding scripts, E2E helpers) may only connect to the throwaway Neo4j test instance: the
// neo4j-test service of docker-compose.test.yml publishes bolt on host port 4432. Anything else, and the
// developer's real graph on 7687 in particular, is refused before a driver is created. VOID_TEST_NEO4J_URI
// allows one other URI exactly (say, the compose service name from inside the test network).
const TEST_BOLT_PORT = '4432'
const TEST_NEO4J_URI = `bolt://localhost:${TEST_BOLT_PORT}`
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * @param {string} uri the Neo4j URI test code is about to connect to
 * @param {object} [env] environment map (VOID_TEST_NEO4J_URI)
 * @returns {string} the URI, when it is the test instance
 */
const assertTestNeo4jUri = (uri, env = process.env) => {
  if (env.VOID_TEST_NEO4J_URI && uri === env.VOID_TEST_NEO4J_URI) return uri
  const url = typeof uri === 'string' && URL.canParse(uri) ? new URL(uri) : null
  if (url && LOOPBACK.has(url.hostname) && url.port === TEST_BOLT_PORT) return uri
  throw new Error(
    `Refusing to connect test code to Neo4j at ${uri || '(none)'}: tests may only use the test instance ` +
    `(${TEST_NEO4J_URI}, docker-compose.test.yml). Set VOID_TEST_NEO4J_URI to the exact URI to allow another test database.`
  )
}

module.exports = { assertTestNeo4jUri, TEST_NEO4J_URI }
