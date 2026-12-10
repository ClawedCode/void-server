/**
 * Graph traversal and analysis utilities
 * Centralized BFS, connected components, and graph operations
 */

/**
 * Build adjacency list from edges for efficient graph traversal
 * @param {Object[]} edges - Array of {from, to, ...} edges
 * @returns {Map<string, string[]>} Map of nodeId -> [connected nodeIds]
 */
function buildAdjacencyList(edges) {
  const adjacency = new Map();

  for (const edge of edges) {
    if (!adjacency.has(edge.from)) {
      adjacency.set(edge.from, []);
    }
    if (!adjacency.has(edge.to)) {
      adjacency.set(edge.to, []);
    }

    adjacency.get(edge.from).push(edge.to);
    adjacency.get(edge.to).push(edge.from);
  }

  return adjacency;
}

/**
 * Perform BFS traversal from a starting node
 * @param {string} startNode - Starting node ID
 * @param {Object[]} edges - Array of graph edges
 * @param {Function} [shouldVisit] - Optional filter (nodeId) => boolean
 * @returns {string[]} Array of visited node IDs in traversal order
 */
function bfsTraversal(startNode, edges, shouldVisit = () => true) {
  const adjacency = buildAdjacencyList(edges);
  const visited = new Set();
  const queue = [startNode];
  const traversalOrder = [];

  while (queue.length > 0) {
    const current = queue.shift();
    if (visited.has(current)) continue;

    visited.add(current);
    traversalOrder.push(current);

    const neighbors = adjacency.get(current) || [];
    for (const neighbor of neighbors) {
      if (!visited.has(neighbor) && shouldVisit(neighbor)) {
        queue.push(neighbor);
      }
    }
  }

  return traversalOrder;
}

/**
 * Find all connected components in a graph
 * @param {string[]} nodeIds - All node IDs to consider
 * @param {Object[]} edges - Array of graph edges
 * @param {Function} [shouldVisit] - Optional filter (nodeId) => boolean
 * @returns {string[][]} Array of components, each component is array of node IDs
 */
function findConnectedComponents(nodeIds, edges, shouldVisit = () => true) {
  const adjacency = buildAdjacencyList(edges);
  const visited = new Set();
  const components = [];

  for (const nodeId of nodeIds) {
    if (visited.has(nodeId) || !shouldVisit(nodeId)) continue;

    const component = [];
    const queue = [nodeId];

    while (queue.length > 0) {
      const current = queue.shift();
      if (visited.has(current)) continue;

      visited.add(current);
      component.push(current);

      const neighbors = adjacency.get(current) || [];
      for (const neighbor of neighbors) {
        if (!visited.has(neighbor) && shouldVisit(neighbor)) {
          queue.push(neighbor);
        }
      }
    }

    components.push(component);
  }

  return components;
}

/**
 * Find the main (largest) connected component
 * @param {string[]} nodeIds - All node IDs
 * @param {Object[]} edges - Array of graph edges
 * @param {Function} [shouldVisit] - Optional filter
 * @returns {string[]} Main component node IDs
 */
function findMainComponent(nodeIds, edges, shouldVisit = () => true) {
  const components = findConnectedComponents(nodeIds, edges, shouldVisit);
  if (components.length === 0) return [];

  // Sort by size and return largest
  components.sort((a, b) => b.length - a.length);
  return components[0];
}

/**
 * Check if all nodes are connected (single component)
 * @param {string[]} nodeIds - All node IDs
 * @param {Object[]} edges - Array of graph edges
 * @returns {boolean}
 */
function isFullyConnected(nodeIds, edges) {
  if (nodeIds.length === 0) return true;
  if (nodeIds.length === 1) return true;

  const components = findConnectedComponents(nodeIds, edges);
  return components.length === 1;
}

/**
 * Find dead-end nodes (nodes with only 1 connection)
 * @param {string[]} nodeIds - All node IDs
 * @param {Object[]} edges - Array of graph edges
 * @returns {string[]} Dead-end node IDs
 */
function findDeadEnds(nodeIds, edges) {
  const connectivity = new Map();

  // Initialize all nodes with 0 connections
  for (const nodeId of nodeIds) {
    connectivity.set(nodeId, 0);
  }

  // Count connections
  for (const edge of edges) {
    if (connectivity.has(edge.from)) {
      connectivity.set(edge.from, connectivity.get(edge.from) + 1);
    }
    if (connectivity.has(edge.to)) {
      connectivity.set(edge.to, connectivity.get(edge.to) + 1);
    }
  }

  // Return nodes with exactly 1 connection
  return Array.from(connectivity.entries())
    .filter(([_, count]) => count === 1)
    .map(([id, _]) => id);
}

/**
 * Get connectivity count for a node
 * @param {string} nodeId - Node ID
 * @param {Object[]} edges - Array of graph edges
 * @returns {number} Number of connections
 */
function getNodeConnectivity(nodeId, edges) {
  return edges.filter(e => e.from === nodeId || e.to === nodeId).length;
}

/**
 * Calculate graph distance (shortest path length) between two nodes
 * @param {string} fromNodeId - Starting node ID
 * @param {string} toNodeId - Target node ID
 * @param {Object[]} edges - Array of graph edges
 * @returns {number} Number of edges in shortest path (Infinity if no path exists)
 */
function getGraphDistance(fromNodeId, toNodeId, edges) {
  if (fromNodeId === toNodeId) return 0;

  const adjacency = buildAdjacencyList(edges);
  const visited = new Set();
  const queue = [{ nodeId: fromNodeId, distance: 0 }];

  while (queue.length > 0) {
    const { nodeId, distance } = queue.shift();

    if (nodeId === toNodeId) {
      return distance;
    }

    if (visited.has(nodeId)) continue;
    visited.add(nodeId);

    const neighbors = adjacency.get(nodeId) || [];
    for (const neighbor of neighbors) {
      if (!visited.has(neighbor)) {
        queue.push({ nodeId: neighbor, distance: distance + 1 });
      }
    }
  }

  return Infinity; // No path exists
}

module.exports = {
  buildAdjacencyList,
  bfsTraversal,
  findConnectedComponents,
  findMainComponent,
  isFullyConnected,
  findDeadEnds,
  getNodeConnectivity,
  getGraphDistance
};
