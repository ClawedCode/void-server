/**
 * Post-processing cleanup passes
 * - Prune excessive dead ends
 * - Assign area types
 * - Reconnect orphaned areas
 * - Create secret passages
 */

const { randomChoice, weightedChoice, createSeededRNG } = require('../core/rng');
const { AREA_TYPE_WEIGHTS } = require('../core/types');
const { buildCorridors } = require('../routing/corridor-router');
const {
  findConnectedComponents,
  findMainComponent,
  bfsTraversal,
  findDeadEnds
} = require('../core/graph-utils');
const {
  findStartArea,
  getAreaCenter,
  findClosestAreaPair,
  findFarthestArea,
  findFarthestAreaByGraph
} = require('../core/area-utils');

/**
 * Prune dead-end areas to target count
 * @param {Object} level - Level data
 * @param {number} maxDeadEnds - Maximum allowed dead ends
 * @param {function} rng - RNG function
 * @returns {Object} Updated level
 */
function pruneDeadEnds(level, maxDeadEnds, rng) {
  const initialAreaCount = Object.keys(level.areas).length;
  const areaIds = Object.keys(level.areas);

  // Identify start area early to protect it from pruning
  const startAreaId = findStartArea(level.areas);

  let deadEnds = findDeadEnds(areaIds, level.graph.edges);
  const initialDeadEnds = deadEnds.length;

  // Don't prune start/boss/treasure/secret/exit areas or the identified start area
  const protectedTypes = new Set(['start', 'boss', 'treasure', 'secret', 'exit']);
  deadEnds = deadEnds.filter(id => {
    const area = level.areas[id];
    return !protectedTypes.has(area.type) && id !== startAreaId;
  });

  const prunableDeadEnds = deadEnds.length;
  console.log(`✂️  Dead ends: ${initialDeadEnds} total, ${prunableDeadEnds} prunable (max: ${maxDeadEnds})`);

  // Don't prune if it would leave too few areas (minimum 60% of original)
  const minAreas = Math.ceil(initialAreaCount * 0.6);
  let prunedCount = 0;

  // Remove excess dead ends
  while (deadEnds.length > maxDeadEnds) {
    const currentAreaCount = Object.keys(level.areas).length;

    // Stop if we'd go below minimum area count
    if (currentAreaCount <= minAreas) {
      console.log(`⚠️  Stopped pruning at ${currentAreaCount} areas (min: ${minAreas})`);
      break;
    }

    const toRemove = randomChoice(rng, deadEnds);

    // Remove area
    delete level.areas[toRemove];

    // Remove edges connected to this area
    level.graph.edges = level.graph.edges.filter(
      e => e.from !== toRemove && e.to !== toRemove
    );

    // Remove corridors connected to this area
    for (const [id, corridor] of Object.entries(level.corridors)) {
      if (corridor.fromArea === toRemove || corridor.toArea === toRemove) {
        delete level.corridors[id];
      }
    }

    // Remove node (if nodes exist)
    if (level.graph.nodes) {
      level.graph.nodes = level.graph.nodes.filter(n => n.id !== toRemove);
    }
    prunedCount++;

    // Update dead ends list
    const updatedAreaIds = Object.keys(level.areas);
    deadEnds = findDeadEnds(updatedAreaIds, level.graph.edges);
    deadEnds = deadEnds.filter(id => {
      const area = level.areas[id];
      return area && !protectedTypes.has(area.type) && id !== startAreaId;
    });
  }

  if (prunedCount > 0) {
    console.log(`✂️  Pruned ${prunedCount} dead-end areas (${initialAreaCount} → ${Object.keys(level.areas).length})`);
  }

  return level;
}

/**
 * Apply area types based on template anchor roles
 * @param {Object} level - Level data
 * @returns {Object} Updated level
 */
function applyTemplateAreaTypes(level) {
  const roleToTypeMap = {
    'start': 'start',
    'boss': 'boss',
    'treasure': 'treasure',
    'exit': 'exit',
    'progression': 'normal',
    'optional': 'normal',
    'center': 'normal',
    'endpoint': 'normal',
    'wing': 'normal',
    'cluster': 'normal',
    'branch': 'normal',
    'secret': 'secret',
    'waypoint': 'normal'
  };

  let appliedCount = 0;

  for (const area of Object.values(level.areas)) {
    if (area.anchorRole && roleToTypeMap[area.anchorRole]) {
      area.type = roleToTypeMap[area.anchorRole];
      appliedCount++;

      // Special logging for key area types
      if (['start', 'boss', 'treasure', 'exit'].includes(area.type)) {
        console.log(`🎯 Template: ${area.id} (${area.anchorId}) → ${area.type} (role: ${area.anchorRole})`);
      }
    }
  }

  if (appliedCount > 0) {
    console.log(`✅ Applied ${appliedCount} area types from template anchors`);
  }

  return level;
}

/**
 * Assign area types based on graph structure
 * @param {Object} level - Level data
 * @param {function} rng - RNG function
 * @returns {Object} Updated level
 */
function assignAreaTypes(level, rng) {
  const areaIds = Object.keys(level.areas);
  if (areaIds.length === 0) return level;

  // Find start area (may already be set by template)
  const startAreaId = Object.keys(level.areas).find(id => level.areas[id].type === 'start');
  if (!startAreaId) {
    // Fallback to heuristic if no template start
    const foundStartId = findStartArea(level.areas);
    if (foundStartId) {
      level.areas[foundStartId].type = 'start';
    }
  }

  // Only apply heuristic boss placement if NOT already set by template
  const bossAreaId = Object.keys(level.areas).find(id => level.areas[id].type === 'boss');

  if (!bossAreaId) {
    // Find boss area (dead end farthest from start by graph distance)
    const deadEndIds = findDeadEnds(areaIds, level.graph.edges).filter(id => id !== startAreaId);
    let newBossAreaId = null;

    if (deadEndIds.length > 0 && startAreaId) {
      // Use graph distance to ensure boss is far through corridors, not just spatially
      const farthest = findFarthestAreaByGraph(startAreaId, deadEndIds, level.graph.edges);

      if (farthest && farthest.distance >= 3) {
        // Only place boss if at least 3 areas away (prevents boss adjacent to start)
        newBossAreaId = farthest.areaId;
        level.areas[newBossAreaId].type = 'boss';
        console.log(`👹 Boss placed in ${newBossAreaId} (${farthest.distance} areas from start)`);
      } else if (farthest) {
        console.log(`⚠️  Boss candidate ${farthest.areaId} too close (${farthest.distance} areas), leaving as normal`);
      }
    }
  }

  // Only apply heuristic treasure placement if NOT already set by template
  const hasTreasure = Object.values(level.areas).some(area => area.type === 'treasure');

  if (!hasTreasure && bossAreaId) {
    // Find all areas connected to boss area
    const bossConnections = level.graph.edges
      .filter(e => e.from === bossAreaId || e.to === bossAreaId)
      .map(e => e.from === bossAreaId ? e.to : e.from);

    if (bossConnections.length > 0) {
      // Find which connection is on the path TO boss (closest to start)
      const { getGraphDistance } = require('../core/graph-utils');
      let closestToStart = null;
      let minDistanceToStart = Infinity;

      for (const connId of bossConnections) {
        const distance = getGraphDistance(startAreaId, connId, level.graph.edges);
        if (distance < minDistanceToStart) {
          minDistanceToStart = distance;
          closestToStart = connId;
        }
      }

      // Exclude the path TO boss AND exit areas from treasure candidates
      const treasureCandidates = bossConnections.filter(id =>
        id !== closestToStart && level.areas[id].type !== 'exit'
      );

      // Prefer dead-ends for treasure placement
      const deadEnds = findDeadEnds(areaIds, level.graph.edges);
      const treasureDeadEnds = treasureCandidates.filter(id => deadEnds.includes(id));

      if (treasureDeadEnds.length > 0) {
        level.areas[treasureDeadEnds[0]].type = 'treasure';
        console.log(`💎 Treasure placed behind boss in ${treasureDeadEnds[0]} (dead-end)`);
      } else if (treasureCandidates.length > 0) {
        level.areas[treasureCandidates[0]].type = 'treasure';
        console.log(`💎 Treasure placed behind boss in ${treasureCandidates[0]}`);
      }
    }
  }

  // Only apply heuristic exit placement if NOT already set by template
  const hasExit = Object.values(level.areas).some(area => area.type === 'exit');

  if (!hasExit && bossAreaId) {
    const deadEnds = findDeadEnds(areaIds, level.graph.edges);
    // Exclude start, boss, and treasure areas from exit candidates
    const exitCandidates = deadEnds.filter(id =>
      id !== startAreaId &&
      id !== bossAreaId &&
      level.areas[id].type !== 'treasure'
    );

    // Prefer dead-ends farthest from start
    if (exitCandidates.length > 0 && startAreaId) {
      const farthest = findFarthestAreaByGraph(startAreaId, exitCandidates, level.graph.edges);
      if (farthest) {
        level.areas[farthest.areaId].type = 'exit';
        console.log(`🚪 Exit placed in ${farthest.areaId} (${farthest.distance} areas from start)`);
      }
    }
  }

  // Assign other area types using weights (excluding treasure and exit which are already placed)
  const typeItems = Object.entries(AREA_TYPE_WEIGHTS)
    .filter(([type]) => type !== 'treasure' && type !== 'exit') // Don't randomly assign treasure or exit
    .map(([type, weight]) => ({
      type,
      weight
    }));

  for (const id of areaIds) {
    const area = level.areas[id];
    if (area.type === 'normal') {
      const selected = weightedChoice(rng, typeItems, 'weight');
      area.type = selected.type;
    }
  }

  return level;
}

/**
 * Identify orphaned areas to become secret areas
 * @param {Object} level - Level data
 * @param {function} rng - RNG function
 * @returns {string[]} Area IDs designated as secret
 */
function identifySecretAreaCandidates(level, rng) {
  const areaIds = Object.keys(level.areas);
  const components = findConnectedComponents(areaIds, level.graph.edges);

  if (components.length === 1) {
    console.log('🔒 No orphaned areas available for secret passages');
    return [];
  }

  // Sort components by size (largest first)
  components.sort((a, b) => b.length - a.length);

  // Select 1-2 small orphaned components as secret areas
  const orphanedComponents = components.slice(1); // Skip main component
  const secretCandidates = [];

  // Protected area types that should never be marked as secret
  const protectedTypes = new Set(['start', 'boss', 'treasure']);

  // Helper to check if component contains protected areas
  const hasProtectedArea = (component) => {
    return component.some(id => protectedTypes.has(level.areas[id].type));
  };

  // Prefer single-area orphans or small components (excluding protected areas)
  const singleAreaOrphans = orphanedComponents.filter(c =>
    c.length === 1 && !hasProtectedArea(c)
  );
  const smallOrphans = orphanedComponents.filter(c =>
    c.length > 1 && c.length <= 3 && !hasProtectedArea(c)
  );

  // Take 1-2 candidates
  const maxSecrets = rng() < 0.5 ? 1 : 2;
  let count = 0;

  // Prioritize single areas
  for (const component of singleAreaOrphans) {
    if (count >= maxSecrets) break;
    secretCandidates.push(...component);
    count++;
  }

  // If we need more and have small components, take them
  if (count < maxSecrets && smallOrphans.length > 0) {
    for (const component of smallOrphans) {
      if (count >= maxSecrets) break;
      // Only take the first area from small components
      secretCandidates.push(component[0]);
      count++;
    }
  }

  if (secretCandidates.length > 0) {
    // 30% chance to make first secret area a treasure area
    if (rng() < 0.3 && secretCandidates.length >= 1) {
      level.areas[secretCandidates[0]].type = 'treasure';
      console.log(`🔒💎 Secret treasure area in ${secretCandidates[0]}`);

      // Mark remaining as secret
      for (let i = 1; i < secretCandidates.length; i++) {
        level.areas[secretCandidates[i]].type = 'secret';
      }
      if (secretCandidates.length > 1) {
        console.log(`🔒 Identified ${secretCandidates.length - 1} additional secret area(s): [${secretCandidates.slice(1).join(', ')}]`);
      }
    } else {
      // Mark all secret areas with 'secret' type
      for (const id of secretCandidates) {
        level.areas[id].type = 'secret';
      }
      console.log(`🔒 Identified ${secretCandidates.length} secret area(s): [${secretCandidates.join(', ')}]`);
    }
  }

  return secretCandidates;
}

/**
 * Reconnect orphaned areas to the main graph
 * @param {Object} level - Level data
 * @param {Map} areaMap - Map of area ID -> area object
 * @param {string[]} secretAreaIds - Area IDs designated as secret (should remain isolated)
 * @returns {Object} Updated level
 */
function reconnectOrphanedAreas(level, areaMap, secretAreaIds = []) {
  const secretSet = new Set(secretAreaIds);
  const areaIds = Object.keys(level.areas);

  // Find all connected components
  const components = findConnectedComponents(areaIds, level.graph.edges);

  if (components.length === 1) {
    console.log('✅ All areas connected');
    return level;
  }

  console.log(`⚠️  Found ${components.length} disconnected components, reconnecting...`);

  // Sort components by size (largest first)
  components.sort((a, b) => b.length - a.length);
  const mainComponent = components[0];

  // Reconnect each orphaned component to the main graph (except secret areas)
  for (let i = 1; i < components.length; i++) {
    const orphanedComponent = components[i];

    // Skip components that only contain secret areas
    const isSecretComponent = orphanedComponent.every(id => secretSet.has(id));
    if (isSecretComponent) {
      console.log(`🔒 Skipping secret component: [${orphanedComponent.join(', ')}]`);
      continue;
    }

    // Find closest area pair between orphan and main components
    // Exclude exit areas from being connection points (they should be terminal destinations)
    const orphanAreas = orphanedComponent.map(id => level.areas[id]);
    const mainAreas = mainComponent
      .filter(id => level.areas[id].type !== 'exit' && level.areas[id].anchorRole !== 'exit')
      .map(id => level.areas[id]);

    // If no eligible main areas (all are exits), fall back to allowing exit connections
    if (mainAreas.length === 0) {
      console.log(`⚠️  No non-exit areas available, allowing exit connection for orphan component`);
      mainAreas.push(...mainComponent.map(id => level.areas[id]));
    }

    const closestPair = findClosestAreaPair(orphanAreas, mainAreas);

    if (closestPair) {
      console.log(`🔗 Connecting orphaned component: ${closestPair.areaA.id} -> ${closestPair.areaB.id} (${Math.round(closestPair.distance)} units)`);

      // Add edge to graph
      level.graph.edges.push({
        from: closestPair.areaA.id,
        to: closestPair.areaB.id,
        weight: closestPair.distance,
        type: 'reconnect'
      });

      // Add areas from this component to main component for next iteration
      mainComponent.push(...orphanedComponent);
    }
  }

  // Rebuild corridors for the new reconnection edges
  const reconnectEdges = level.graph.edges.filter(e => e.type === 'reconnect');
  if (reconnectEdges.length > 0) {
    const rng = createSeededRNG(level.seed + 1000); // Use offset seed for determinism
    const newCorridors = buildCorridors(reconnectEdges, areaMap, 0, rng);

    // Add new corridors to level
    const corridorIdOffset = Object.keys(level.corridors).length;
    newCorridors.forEach((corridor, i) => {
      level.corridors[`C${corridorIdOffset + i + 1}`] = corridor;
    });

    console.log(`🛤️  Added ${newCorridors.length} reconnection corridors`);
  }

  return level;
}

/**
 * Create secret passages to isolated secret areas
 * @param {Object} level - Level data
 * @param {string[]} secretAreaIds - IDs of areas designated as secret
 * @param {Map} areaMap - Map of area ID -> area object
 * @param {function} rng - RNG function
 * @returns {Object} Updated level
 */
function createSecretPassages(level, secretAreaIds, areaMap, rng) {
  if (secretAreaIds.length === 0) {
    console.log('🔒 No secret areas to connect');
    return level;
  }

  const areaIds = Object.keys(level.areas);

  // Find main component (all connected areas excluding secret areas)
  const mainComponent = findMainComponent(
    areaIds,
    level.graph.edges,
    id => !secretAreaIds.includes(id)
  );

  if (mainComponent.length === 0) {
    console.log('⚠️  No non-secret areas found');
    return level;
  }

  console.log(`🔒 Creating ${secretAreaIds.length} secret passages`);

  // Connect each secret area to the closest main area (excluding exit areas)
  for (const secretId of secretAreaIds) {
    const secretArea = level.areas[secretId];
    const mainAreas = mainComponent
      .filter(id => level.areas[id].type !== 'exit')
      .map(id => level.areas[id]);

    const closest = findClosestAreaPair([secretArea], mainAreas);

    if (closest) {
      console.log(`🔒 Secret passage: ${closest.areaB.id} -> ${secretId} (${Math.round(closest.distance)} units)`);

      // Add edge to graph
      level.graph.edges.push({
        from: closest.areaB.id,
        to: secretId,
        weight: closest.distance,
        type: 'secret'
      });

      // Build corridor for secret passage
      const secretEdge = [{ from: closest.areaB.id, to: secretId, weight: closest.distance, type: 'secret' }];
      const secretRng = createSeededRNG(level.seed + 2000);
      const newCorridors = buildCorridors(secretEdge, areaMap, 0, secretRng);

      // Add corridor
      if (newCorridors.length > 0) {
        const corridorIdOffset = Object.keys(level.corridors).length;
        newCorridors.forEach((corridor, i) => {
          corridor.type = 'secret'; // Mark as secret
          level.corridors[`C${corridorIdOffset + i + 1}`] = corridor;
        });
      }
    }
  }

  return level;
}

/**
 * Renumber areas by BFS traversal order from start area
 * @param {Object} level - Level data
 * @returns {Object} Level with renumbered areas
 */
function renumberAreasByTraversal(level) {
  // Find start area
  const startAreaId = Object.keys(level.areas).find(id => level.areas[id].type === 'start');
  if (!startAreaId) {
    console.log('⚠️  No start area found, skipping renumbering');
    return level;
  }

  // BFS traversal from start area
  const traversalOrder = bfsTraversal(startAreaId, level.graph.edges);

  // Create mapping from old IDs to new IDs
  const idMap = {};
  traversalOrder.forEach((oldId, index) => {
    idMap[oldId] = `R${index + 1}`;
  });

  // Renumber areas
  const newAreas = {};
  for (const [oldId, area] of Object.entries(level.areas)) {
    const newId = idMap[oldId];
    if (newId) {
      newAreas[newId] = { ...area, id: newId };
    }
  }

  // Update graph nodes (if they exist)
  if (level.graph.nodes) {
    level.graph.nodes = level.graph.nodes.map(node => ({
      ...node,
      id: idMap[node.id] || node.id
    }));
  }

  // Update graph edges
  level.graph.edges = level.graph.edges.map(edge => ({
    ...edge,
    from: idMap[edge.from] || edge.from,
    to: idMap[edge.to] || edge.to
  }));

  // Update corridors
  const newCorridors = {};
  let skippedCorridors = 0;
  for (const [oldId, corridor] of Object.entries(level.corridors)) {
    const newFromId = idMap[corridor.fromArea];
    const newToId = idMap[corridor.toArea];
    if (newFromId && newToId) {
      newCorridors[oldId] = {
        ...corridor,
        fromArea: newFromId,
        toArea: newToId
      };
    } else {
      // Corridor references an area that no longer exists
      skippedCorridors++;
    }
  }

  level.areas = newAreas;
  level.corridors = newCorridors;

  if (skippedCorridors > 0) {
    console.log(`🧹 Removed ${skippedCorridors} corridor(s) referencing deleted areas`);
  }
  console.log(`🔢 Renumbered areas in BFS order (start: ${startAreaId} → R1)`);

  return level;
}

/**
 * Calculate map metrics
 * @param {Object} level - Level data
 * @returns {Object} Metrics
 */
function calculateMetrics(level) {
  const areaCount = Object.keys(level.areas).length;
  const corridorCount = Object.keys(level.corridors).length;
  const areaIds = Object.keys(level.areas);
  const deadEnds = findDeadEnds(areaIds, level.graph.edges).length;

  // Count secret corridors
  const secrets = Object.values(level.corridors).filter(c => c.type === 'secret').length;

  // A fully connected graph needs (n-1) edges minimum.
  // Loops are any additional edges beyond that.
  // Count edges marked as 'reconnect' (extra connections) or 'secret' (secrets create loops too)
  const minEdges = areaCount - 1;
  const loops = Math.max(0, level.graph.edges.length - minEdges);

  return {
    areaCount,
    corridorCount,
    secrets,
    loops,
    deadEnds
  };
}

/**
 * Remove isolated areas that couldn't be connected to the main component
 * @param {Object} level - Level data
 * @returns {Object} Updated level
 */
function removeIsolatedAreas(level) {
  const areaIds = Object.keys(level.areas);

  // Find all connected components based on actual corridors (not graph edges)
  const corridorEdges = Object.values(level.corridors).map(c => ({
    from: c.fromArea,
    to: c.toArea
  }));

  const components = findConnectedComponents(areaIds, corridorEdges);

  if (components.length === 1) {
    console.log('✅ All areas connected via corridors');
    return level;
  }

  console.log(`⚠️  Found ${components.length} disconnected components via corridors`);

  // Find component containing start area
  const startAreaId = Object.keys(level.areas).find(id => level.areas[id].type === 'start');
  const mainComponent = components.find(comp => comp.includes(startAreaId)) || components[0];

  console.log(`🔗 Main component has ${mainComponent.length} areas: [${mainComponent.slice(0, 5).join(', ')}${mainComponent.length > 5 ? '...' : ''}]`);

  // Remove all areas not in main component
  const isolatedAreas = areaIds.filter(id => !mainComponent.includes(id));

  if (isolatedAreas.length > 0) {
    console.log(`⚠️  Removing ${isolatedAreas.length} isolated area(s): [${isolatedAreas.join(', ')}]`);

    // Remove isolated areas
    for (const id of isolatedAreas) {
      delete level.areas[id];
    }

    // Remove edges connected to isolated areas
    level.graph.edges = level.graph.edges.filter(
      e => !isolatedAreas.includes(e.from) && !isolatedAreas.includes(e.to)
    );

    // Remove nodes for isolated areas (if nodes exist)
    if (level.graph.nodes) {
      level.graph.nodes = level.graph.nodes.filter(n => !isolatedAreas.includes(n.id));
    }

    // Remove corridors connected to isolated areas
    for (const [id, corridor] of Object.entries(level.corridors)) {
      if (isolatedAreas.includes(corridor.fromArea) || isolatedAreas.includes(corridor.toArea)) {
        delete level.corridors[id];
      }
    }
  }

  return level;
}

/**
 * Clean up orphan doors (doors without matching corridors)
 * @param {Object} level - Level data
 * @returns {Object} Updated level
 */
function cleanupOrphanDoors(level) {
  // Build set of all door positions that have corridors (with tolerance for approximate matching)
  const doorWithCorridors = new Set();
  const TOLERANCE = 0.5; // Match doors within 0.5 cells of corridor endpoints

  for (const corridor of Object.values(level.corridors)) {
    const path = corridor.path;
    if (path && path.length >= 2) {
      // Add both exact positions and approximate matches
      const startDoor = path[0];
      const endDoor = path[path.length - 1];

      // For each corridor endpoint, check all doors in the connected area for approximate matches
      const fromArea = level.areas[corridor.fromArea];
      const toArea = level.areas[corridor.toArea];

      if (fromArea && fromArea.doors) {
        for (const door of fromArea.doors) {
          const dx = Math.abs(door.x - startDoor.x);
          const dy = Math.abs(door.y - startDoor.y);
          if (dx <= TOLERANCE && dy <= TOLERANCE) {
            doorWithCorridors.add(`${corridor.fromArea}:${door.x},${door.y}`);
          }
        }
      }

      if (toArea && toArea.doors) {
        for (const door of toArea.doors) {
          const dx = Math.abs(door.x - endDoor.x);
          const dy = Math.abs(door.y - endDoor.y);
          if (dx <= TOLERANCE && dy <= TOLERANCE) {
            doorWithCorridors.add(`${corridor.toArea}:${door.x},${door.y}`);
          }
        }
      }
    }
  }

  // Remove doors that don't have corridors
  for (const [areaId, area] of Object.entries(level.areas)) {
    if (!area.doors || area.doors.length === 0) continue;

    const validDoors = area.doors.filter(door => {
      const key = `${areaId}:${door.x},${door.y}`;
      return doorWithCorridors.has(key);
    });

    if (validDoors.length < area.doors.length) {
      console.log(`🧹 Removed ${area.doors.length - validDoors.length} orphan door(s) from ${areaId}`);
      area.doors = validDoors;
    }
  }

  return level;
}

/**
 * Run all cleanup passes
 * @param {Object} level - Level data
 * @param {Object} config - Configuration
 * @param {function} rng - RNG function
 * @returns {Object} Cleaned level
 */
function runCleanup(level, config, rng) {
  const maxDeadEnds = Math.ceil(Object.keys(level.areas).length * 0.3);

  // Create area map for reconnection
  const areaMap = new Map(Object.entries(level.areas));

  level = pruneDeadEnds(level, maxDeadEnds, rng);
  level = applyTemplateAreaTypes(level);
  level = assignAreaTypes(level, rng);

  // Identify secret area candidates (1-2 orphaned areas)
  const secretAreaIds = identifySecretAreaCandidates(level, rng);

  level = reconnectOrphanedAreas(level, areaMap, secretAreaIds);
  level = createSecretPassages(level, secretAreaIds, areaMap, rng);

  // Final check: remove any areas that still have no corridors
  level = removeIsolatedAreas(level);

  // Clean up orphan doors AFTER all corridors have been created
  level = cleanupOrphanDoors(level);

  level = renumberAreasByTraversal(level);
  level.metrics = calculateMetrics(level);

  return level;
}

module.exports = {
  pruneDeadEnds,
  applyTemplateAreaTypes,
  createSecretPassages,
  assignAreaTypes,
  removeIsolatedAreas,
  renumberAreasByTraversal,
  calculateMetrics,
  runCleanup
};
