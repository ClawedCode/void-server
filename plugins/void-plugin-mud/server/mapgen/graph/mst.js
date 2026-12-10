/**
 * Minimum Spanning Tree using Prim's algorithm
 * Ensures all rooms are connected with minimum total corridor length
 */

/**
 * Prim's algorithm for MST
 * @param {Object[]} edges - Array of {from, to, weight}
 * @param {number} nodeCount - Total number of nodes
 * @returns {Object[]} MST edges
 */
function primMST(edges, nodeCount) {
  if (nodeCount === 0) return [];
  if (nodeCount === 1) return [];

  // Build adjacency list
  const adj = new Map();
  for (let i = 0; i < nodeCount; i++) {
    adj.set(i, []);
  }

  for (const edge of edges) {
    adj.get(edge.from).push(edge);
    adj.get(edge.to).push({ ...edge, from: edge.to, to: edge.from });
  }

  const mstEdges = [];
  const visited = new Set();
  const pq = []; // Priority queue (min-heap simulation)

  // Start from node 0
  visited.add(0);
  for (const edge of adj.get(0)) {
    pq.push(edge);
  }

  while (pq.length > 0 && visited.size < nodeCount) {
    // Sort to get minimum weight (simple approach, not optimal but works)
    pq.sort((a, b) => a.weight - b.weight);
    const edge = pq.shift();

    if (visited.has(edge.to)) continue;

    // Add edge to MST (normalize direction)
    const normalizedEdge = edge.from < edge.to
      ? { from: edge.from, to: edge.to, weight: edge.weight }
      : { from: edge.to, to: edge.from, weight: edge.weight };

    mstEdges.push(normalizedEdge);
    visited.add(edge.to);

    // Add new edges from this node
    for (const nextEdge of adj.get(edge.to)) {
      if (!visited.has(nextEdge.to)) {
        pq.push(nextEdge);
      }
    }
  }

  return mstEdges;
}

/**
 * Calculate total weight of edge set
 * @param {Object[]} edges
 * @returns {number}
 */
function totalWeight(edges) {
  return edges.reduce((sum, e) => sum + e.weight, 0);
}

/**
 * Check if graph is connected
 * @param {Object[]} edges
 * @param {number} nodeCount
 * @returns {boolean}
 */
function isConnected(edges, nodeCount) {
  if (nodeCount === 0) return true;
  if (nodeCount === 1) return true;

  const adj = new Map();
  for (let i = 0; i < nodeCount; i++) {
    adj.set(i, []);
  }

  for (const edge of edges) {
    adj.get(edge.from).push(edge.to);
    adj.get(edge.to).push(edge.from);
  }

  const visited = new Set();
  const queue = [0];
  visited.add(0);

  while (queue.length > 0) {
    const node = queue.shift();
    for (const neighbor of adj.get(node)) {
      if (!visited.has(neighbor)) {
        visited.add(neighbor);
        queue.push(neighbor);
      }
    }
  }

  return visited.size === nodeCount;
}

module.exports = {
  primMST,
  totalWeight,
  isConnected
};
