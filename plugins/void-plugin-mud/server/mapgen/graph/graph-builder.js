/**
 * Graph connectivity builder
 * Combines Delaunay triangulation, MST, and loop injection
 */

const { delaunayTriangulation, triangulationToEdges } = require('./delaunay');
const { primMST, isConnected } = require('./mst');
const { rectCenter } = require('../core/geometry');
const { randomChoice } = require('../core/rng');

/**
 * Prim's MST with pre-existing forced edges
 * @param {Object[]} edges - All Delaunay edges
 * @param {number} nodeCount - Total nodes
 * @param {Object[]} forcedEdges - Pre-existing forced edges
 * @returns {Object[]} MST edges (excluding forced edges)
 */
function primMSTWithForcedEdges(edges, nodeCount, forcedEdges) {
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
  const pq = [];

  // Start by marking all nodes connected by forced edges as visited
  // and build connected components from forced edges
  const components = new Map();
  let componentId = 0;

  // Initialize: each node in its own component
  for (let i = 0; i < nodeCount; i++) {
    components.set(i, i);
  }

  // Merge components connected by forced edges
  for (const fe of forcedEdges) {
    const comp1 = components.get(fe.from);
    const comp2 = components.get(fe.to);
    if (comp1 !== comp2) {
      // Merge comp2 into comp1
      for (const [node, comp] of components) {
        if (comp === comp2) {
          components.set(node, comp1);
        }
      }
    }
  }

  // Find all unique components
  const uniqueComponents = new Set(components.values());

  // If all nodes are in one component due to forced edges, MST is done
  if (uniqueComponents.size === 1) {
    return [];
  }

  // Run Prim's from node 0, restart from unvisited nodes if disconnected
  let startNode = 0;

  while (visited.size < nodeCount) {
    // Find next unvisited node to start from
    while (startNode < nodeCount && visited.has(startNode)) {
      startNode++;
    }

    if (startNode >= nodeCount) break;

    // Start Prim's from this node
    visited.add(startNode);
    for (const edge of adj.get(startNode)) {
      pq.push(edge);
    }

    while (pq.length > 0) {
      pq.sort((a, b) => a.weight - b.weight);
      const edge = pq.shift();

      if (visited.has(edge.to)) continue;

      // Check if this edge crosses between different forced-edge components
      const compFrom = components.get(edge.from);
      const compTo = components.get(edge.to);

      // Add edge to MST (normalize direction)
      const normalizedEdge = edge.from < edge.to
        ? { from: edge.from, to: edge.to, weight: edge.weight }
        : { from: edge.to, to: edge.from, weight: edge.weight };

      mstEdges.push(normalizedEdge);
      visited.add(edge.to);

      // Merge components
      if (compFrom !== compTo) {
        for (const [node, comp] of components) {
          if (comp === compTo) {
            components.set(node, compFrom);
          }
        }
      }

      // Add new edges from this node
      for (const nextEdge of adj.get(edge.to)) {
        if (!visited.has(nextEdge.to)) {
          pq.push(nextEdge);
        }
      }
    }

    startNode++;
  }

  return mstEdges;
}

/**
 * Process forced connections from template
 * @param {Object[]} areas - All areas
 * @param {Object[]} nodes - All nodes
 * @param {Object[]} connections - Connection rules from template
 * @returns {Object[]} Forced edge objects
 */
function processForcedConnections(areas, nodes, connections) {
  const forcedEdges = [];

  for (const conn of connections) {
    if (conn.type !== 'forced') continue;

    // Find areas matching 'from' pattern
    const fromAreas = areas.filter(a => {
      if (!a.anchorId) return false;
      return matchesAnchorPattern(a.anchorId, conn.from);
    });

    // Find areas matching 'to' pattern
    const toAreas = areas.filter(a => {
      if (!a.anchorId) return false;
      return matchesAnchorPattern(a.anchorId, conn.to);
    });

    // Create edges between all matching pairs
    for (const fromArea of fromAreas) {
      for (const toArea of toAreas) {
        if (fromArea.id === toArea.id) continue;

        const fromNode = nodes.find(n => n.id === fromArea.id);
        const toNode = nodes.find(n => n.id === toArea.id);

        if (fromNode && toNode) {
          const dx = toNode.pos.x - fromNode.pos.x;
          const dy = toNode.pos.y - fromNode.pos.y;
          const weight = Math.sqrt(dx * dx + dy * dy);

          forcedEdges.push({
            from: fromArea.id,
            to: toArea.id,
            weight,
            type: 'forced'
          });
        }
      }
    }
  }

  return forcedEdges;
}

/**
 * Check if anchor ID matches pattern
 * @param {string} anchorId - Anchor ID (e.g., "spoke1", "spoke2")
 * @param {string} pattern - Pattern (e.g., "spoke*", "hub")
 * @returns {boolean}
 */
function matchesAnchorPattern(anchorId, pattern) {
  if (pattern === anchorId) return true;
  if (pattern.endsWith('*')) {
    const prefix = pattern.slice(0, -1);
    return anchorId.startsWith(prefix);
  }
  return false;
}

/**
 * Build connectivity graph from areas
 * @param {Object[]} areas - Array of {id, rect, floor, anchorId, ...}
 * @param {number} loopCount - Number of extra edges to add
 * @param {function} rng - RNG function
 * @param {Object} [floorConfig] - Multi-floor configuration
 * @param {Object} [templateMetadata] - Template metadata with forced connections
 * @returns {Object} {nodes, edges}
 */
function buildGraph(areas, loopCount, rng, floorConfig = null, templateMetadata = null) {
  if (areas.length === 0) {
    return { nodes: [], edges: [] };
  }

  if (areas.length === 1) {
    return {
      nodes: [{ id: areas[0].id, pos: rectCenter(areas[0].rect) }],
      edges: []
    };
  }

  // Step 1: Group areas by floor
  const areasByFloor = new Map();
  for (const area of areas) {
    const floor = area.floor || 0;
    if (!areasByFloor.has(floor)) {
      areasByFloor.set(floor, []);
    }
    areasByFloor.get(floor).push(area);
  }

  // Step 2: Create nodes from area centers
  const nodes = areas.map(area => ({
    id: area.id,
    pos: rectCenter(area.rect),
    floor: area.floor || 0
  }));

  let finalEdges = [];
  const edgeSet = new Set(); // Track unique edges to prevent duplicates

  // Helper to add edge without duplicates
  const addEdge = (edge) => {
    // Normalize edge direction (smaller ID first) for consistent keys
    const [id1, id2] = edge.from <= edge.to ? [edge.from, edge.to] : [edge.to, edge.from];
    const key = `${id1}-${id2}`;
    if (!edgeSet.has(key)) {
      edgeSet.add(key);
      finalEdges.push(edge);
      return true;
    }
    return false;
  };

  // Step 3: Process forced connections from template (if any)
  let forcedEdges = [];
  if (templateMetadata && templateMetadata.connections) {
    forcedEdges = processForcedConnections(areas, nodes, templateMetadata.connections);
    console.log(`🔗 Template forced connections: ${forcedEdges.length} edges`);
    forcedEdges.forEach((e, i) => console.log(`   [${i}] ${e.from} -> ${e.to}`));

    for (const edge of forcedEdges) {
      const added = addEdge(edge);
      if (!added) {
        console.log(`⚠️  Skipped duplicate forced edge: ${edge.from} -> ${edge.to}`);
      }
    }
  }

  // Step 4: Build connectivity per floor
  for (const [floor, floorAreas] of areasByFloor) {
    if (floorAreas.length === 1) continue;

    const floorNodes = nodes.filter(n => n.floor === floor);
    const points = floorNodes.map(n => n.pos);

    // Delaunay triangulation for natural connectivity
    const triangles = delaunayTriangulation(points);
    const allEdges = triangulationToEdges(triangles, points);

    // Convert forced edges to indices for this floor and add to edge list
    const forcedEdgesForFloor = [];
    for (const fe of forcedEdges) {
      const fromIdx = floorNodes.findIndex(n => n.id === fe.from);
      const toIdx = floorNodes.findIndex(n => n.id === fe.to);
      if (fromIdx !== -1 && toIdx !== -1) {
        forcedEdgesForFloor.push({
          from: fromIdx,
          to: toIdx,
          weight: fe.weight
        });
      }
    }

    // MST for minimal spanning tree (uses forced edges as pre-existing connections)
    const mstEdges = primMSTWithForcedEdges(allEdges, floorNodes.length, forcedEdgesForFloor);

    // Check for disconnected areas and add fallback connections
    const connectedNodes = new Set();
    const allFloorEdges = [...mstEdges];

    for (const e of allFloorEdges) {
      connectedNodes.add(e.from);
      connectedNodes.add(e.to);
    }

    // Connect any disconnected areas to their nearest neighbor
    const disconnectedNodes = [];
    for (let i = 0; i < floorNodes.length; i++) {
      if (!connectedNodes.has(i)) {
        disconnectedNodes.push(i);
      }
    }

    if (disconnectedNodes.length > 0) {
      console.log(`⚠️  Floor ${floor}: ${disconnectedNodes.length} disconnected areas, adding fallback connections`);

      for (const nodeIdx of disconnectedNodes) {
        // Find nearest connected node
        let nearestIdx = -1;
        let nearestDist = Infinity;

        for (let i = 0; i < floorNodes.length; i++) {
          if (i === nodeIdx) continue;
          const dx = floorNodes[i].pos.x - floorNodes[nodeIdx].pos.x;
          const dy = floorNodes[i].pos.y - floorNodes[nodeIdx].pos.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < nearestDist) {
            nearestDist = dist;
            nearestIdx = i;
          }
        }

        if (nearestIdx !== -1) {
          const fallbackEdge = {
            from: Math.min(nodeIdx, nearestIdx),
            to: Math.max(nodeIdx, nearestIdx),
            weight: nearestDist
          };
          allFloorEdges.push(fallbackEdge);
          connectedNodes.add(nodeIdx);
          connectedNodes.add(nearestIdx);
          console.log(`   Connecting ${floorNodes[nodeIdx].id} -> ${floorNodes[nearestIdx].id} (fallback)`);
        }
      }
    }

    // Add loop edges for exploration variety
    const loopEdges = injectLoops(allEdges, allFloorEdges, loopCount, rng);

    // Convert to area IDs and add to final edges (using addEdge to prevent duplicates)
    for (const e of allFloorEdges) {
      addEdge({
        from: floorNodes[e.from].id,
        to: floorNodes[e.to].id,
        weight: e.weight,
        type: e.type || 'mst'
      });
    }

    for (const e of loopEdges) {
      addEdge({
        from: floorNodes[e.from].id,
        to: floorNodes[e.to].id,
        weight: e.weight,
        type: 'loop'
      });
    }
  }

  // Step 4: Add vertical connections between floors
  if (floorConfig && floorConfig.floors > 1) {
    const verticalEdges = createVerticalConnections(
      areas,
      areasByFloor,
      floorConfig.verticalConnectionChance || 0.15,
      rng
    );
    for (const edge of verticalEdges) {
      addEdge(edge);
    }
  }

  console.log(`🔗 Final graph: ${finalEdges.length} total edges`);
  return { nodes, edges: finalEdges };
}

/**
 * Create vertical connections between adjacent floors
 * @param {Object[]} areas - All areas
 * @param {Map} areasByFloor - Areas grouped by floor
 * @param {number} chance - Probability of vertical connection
 * @param {function} rng - RNG function
 * @returns {Object[]} Vertical edge objects
 */
function createVerticalConnections(areas, areasByFloor, chance, rng) {
  const verticalEdges = [];
  const floors = Array.from(areasByFloor.keys()).sort((a, b) => a - b);

  // Connect adjacent floors
  for (let i = 0; i < floors.length - 1; i++) {
    const lowerFloor = floors[i];
    const upperFloor = floors[i + 1];
    const lowerAreas = areasByFloor.get(lowerFloor);
    const upperAreas = areasByFloor.get(upperFloor);

    // Ensure at least 1 connection between floors
    let connectionsMade = 0;
    const maxConnections = Math.ceil(Math.min(lowerAreas.length, upperAreas.length) * chance);

    // Find spatially close area pairs for vertical connections
    const candidates = [];
    for (const lowerArea of lowerAreas) {
      const lowerCenter = rectCenter(lowerArea.rect);
      for (const upperArea of upperAreas) {
        const upperCenter = rectCenter(upperArea.rect);
        const dx = upperCenter.x - lowerCenter.x;
        const dy = upperCenter.y - lowerCenter.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        candidates.push({ lowerArea, upperArea, distance });
      }
    }

    // Sort by distance (prefer vertically aligned areas)
    candidates.sort((a, b) => a.distance - b.distance);

    // Add vertical connections
    const usedLower = new Set();
    const usedUpper = new Set();

    for (const { lowerArea, upperArea, distance } of candidates) {
      if (connectionsMade >= maxConnections) break;
      if (usedLower.has(lowerArea.id) || usedUpper.has(upperArea.id)) continue;

      // Random chance, but always make at least 1 connection
      if (connectionsMade === 0 || rng() < chance) {
        verticalEdges.push({
          from: lowerArea.id,
          to: upperArea.id,
          weight: distance,
          type: 'vertical',
          fromFloor: lowerFloor,
          toFloor: upperFloor
        });
        usedLower.add(lowerArea.id);
        usedUpper.add(upperArea.id);
        connectionsMade++;
      }
    }
  }

  return verticalEdges;
}

/**
 * Inject loop edges (extra connections beyond MST)
 * @param {Object[]} allEdges - All Delaunay edges
 * @param {Object[]} mstEdges - MST edges
 * @param {number} count - Number of loops to add
 * @param {function} rng - RNG function
 * @returns {Object[]} Loop edges
 */
function injectLoops(allEdges, mstEdges, count, rng) {
  // Find edges not in MST
  const mstSet = new Set(
    mstEdges.map(e => `${Math.min(e.from, e.to)}-${Math.max(e.from, e.to)}`)
  );

  const candidates = allEdges.filter(e => {
    const key = `${Math.min(e.from, e.to)}-${Math.max(e.from, e.to)}`;
    return !mstSet.has(key);
  });

  if (candidates.length === 0) return [];

  // Sort by weight (prefer shorter edges for loops)
  candidates.sort((a, b) => a.weight - b.weight);

  // Take top candidates weighted toward shorter edges
  const loopEdges = [];
  const maxLoops = Math.min(count, candidates.length);

  for (let i = 0; i < maxLoops; i++) {
    // Weighted selection favoring shorter edges
    const weights = candidates.map((_, idx) => 1 / (idx + 1));
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    let random = rng() * totalWeight;

    let selectedIdx = 0;
    for (let j = 0; j < weights.length; j++) {
      random -= weights[j];
      if (random <= 0) {
        selectedIdx = j;
        break;
      }
    }

    loopEdges.push(candidates[selectedIdx]);
    candidates.splice(selectedIdx, 1);
  }

  return loopEdges;
}

/**
 * Get area connectivity count
 * @param {Object} graph - {nodes, edges}
 * @param {string} areaId
 * @returns {number}
 */
function getAreaConnectivity(graph, areaId) {
  return graph.edges.filter(e => e.from === areaId || e.to === areaId).length;
}

/**
 * Find dead-end areas (only 1 connection)
 * @param {Object} graph - {nodes, edges}
 * @returns {string[]} Array of area IDs
 */
function findDeadEnds(graph) {
  const { findDeadEnds: findDeadEndsUtil } = require('../core/graph-utils');
  const nodeIds = graph.nodes.map(n => n.id);
  return findDeadEndsUtil(nodeIds, graph.edges);
}

module.exports = {
  buildGraph,
  injectLoops,
  getAreaConnectivity,
  findDeadEnds
};
