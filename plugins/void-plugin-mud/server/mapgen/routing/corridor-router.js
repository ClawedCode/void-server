/**
 * Corridor routing using 2-bend Manhattan paths with area collision avoidance
 * Orthogonal (cardinal directions only) with optional meander
 */

const { randomInt, randomChoice } = require('../core/rng');
const { clamp } = require('../core/geometry');

/**
 * Check if a line segment intersects or passes through an area
 * @param {Object} p1 - Start point {x, y}
 * @param {Object} p2 - End point {x, y}
 * @param {Object} rect - Area rect {x, y, w, h}
 * @param {Object} allowedDoor - Optional door position {x, y} to allow near this point
 * @returns {boolean} True if line passes through area interior
 */
function lineIntersectsArea(p1, p2, rect, allowedDoor = null) {
  // Get area interior bounds (exclude the outer walls)
  const areaInteriorLeft = rect.x + 1;
  const areaInteriorRight = rect.x + rect.w - 1;
  const areaInteriorTop = rect.y + 1;
  const areaInteriorBottom = rect.y + rect.h - 1;

  // If we have an allowed door, we allow segments near that door (for connections)
  // Otherwise, corridors can run along the outer walls but not through the interior

  // Horizontal line segment
  if (p1.y === p2.y) {
    const y = p1.y;
    const minX = Math.min(p1.x, p2.x);
    const maxX = Math.max(p1.x, p2.x);

    // Check if line passes through area interior (including the inner wall layer)
    if (y >= areaInteriorTop && y <= areaInteriorBottom) {
      // Line is at or inside area interior vertically
      if (maxX >= areaInteriorLeft && minX <= areaInteriorRight) {
        // If there's an allowed door on this segment, check if door is ON this segment
        if (allowedDoor && allowedDoor.y === y) {
          // Check if door x-coordinate is between segment endpoints (within 2 cells for connection zone)
          if (allowedDoor.x >= minX - 2 && allowedDoor.x <= maxX + 2) {
            return false; // This segment connects to the door, allow it
          }
        }
        return true; // Line passes through area interior
      }
    }
  }

  // Vertical line segment
  if (p1.x === p2.x) {
    const x = p1.x;
    const minY = Math.min(p1.y, p2.y);
    const maxY = Math.max(p1.y, p2.y);

    // Check if line passes through area interior (including the inner wall layer)
    if (x >= areaInteriorLeft && x <= areaInteriorRight) {
      // Line is at or inside area interior horizontally
      if (maxY >= areaInteriorTop && minY <= areaInteriorBottom) {
        // If there's an allowed door on this segment, check if door is ON this segment
        if (allowedDoor && allowedDoor.x === x) {
          // Check if door y-coordinate is between segment endpoints (within 2 cells for connection zone)
          if (allowedDoor.y >= minY - 2 && allowedDoor.y <= maxY + 2) {
            return false; // This segment connects to the door, allow it
          }
        }
        return true; // Line passes through area interior
      }
    }
  }

  return false;
}

/**
 * Check if a path intersects any areas
 * @param {Object[]} path - Array of {x, y} points
 * @param {string} fromAreaId - Source area ID
 * @param {string} toAreaId - Destination area ID
 * @param {Map} areaMap - Map of area ID -> area object
 * @returns {boolean} True if path is clear
 */
function isPathClear(path, fromAreaId, toAreaId, areaMap) {
  const fromArea = areaMap.get(fromAreaId);
  const toArea = areaMap.get(toAreaId);

  if (!fromArea || !toArea || path.length < 2) return true;

  // First and last points are the doors
  const fromDoor = path[0];
  const toDoor = path[path.length - 1];

  // Check each segment of the path
  for (let i = 0; i < path.length - 1; i++) {
    const p1 = path[i];
    const p2 = path[i + 1];

    // Check against ALL areas
    for (const [areaId, area] of areaMap) {
      // For source and destination areas, allow only the immediate door connection
      // For all other areas, no intersection allowed
      const allowedDoor = areaId === fromAreaId ? fromDoor
                       : areaId === toAreaId ? toDoor
                       : null;

      if (lineIntersectsArea(p1, p2, area.rect, allowedDoor)) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Find door position on area perimeter, preferring available walls
 * @param {Object} area - {rect: {x, y, w, h}, doors: []}
 * @param {Object} target - {x, y}
 * @param {Set} blockedDirections - Directions already used by this area
 * @returns {Object} {x, y, side: 'N'|'S'|'E'|'W'} or null if no wall available
 */
function findDoorPosition(area, target, blockedDirections = new Set()) {
  const { x, y, w, h } = area.rect;
  const cx = x + Math.floor(w / 2);
  const cy = y + Math.floor(h / 2);

  const dx = target.x - cx;
  const dy = target.y - cy;

  // Determine preferred sides based on direction to target
  // IMPORTANT: Always prioritize walls that point TOWARD the target
  const sides = [];

  // Classify target into 8 directions (or 4 cardinal + 4 diagonal quadrants)
  if (dx > 0 && dy < 0) {
    // Northeast: prefer E and N (both point toward target)
    if (Math.abs(dx) > Math.abs(dy)) {
      sides.push('E', 'N', 'S', 'W'); // More east than north
    } else {
      sides.push('N', 'E', 'W', 'S'); // More north than east
    }
  } else if (dx > 0 && dy > 0) {
    // Southeast: prefer E and S
    if (Math.abs(dx) > Math.abs(dy)) {
      sides.push('E', 'S', 'N', 'W'); // More east than south
    } else {
      sides.push('S', 'E', 'W', 'N'); // More south than east
    }
  } else if (dx < 0 && dy > 0) {
    // Southwest: prefer W and S
    if (Math.abs(dx) > Math.abs(dy)) {
      sides.push('W', 'S', 'N', 'E'); // More west than south
    } else {
      sides.push('S', 'W', 'E', 'N'); // More south than west
    }
  } else if (dx < 0 && dy < 0) {
    // Northwest: prefer W and N
    if (Math.abs(dx) > Math.abs(dy)) {
      sides.push('W', 'N', 'S', 'E'); // More west than north
    } else {
      sides.push('N', 'W', 'E', 'S'); // More north than west
    }
  } else if (dx > 0) {
    // Due east
    sides.push('E', 'N', 'S', 'W');
  } else if (dx < 0) {
    // Due west
    sides.push('W', 'N', 'S', 'E');
  } else if (dy > 0) {
    // Due south
    sides.push('S', 'E', 'W', 'N');
  } else {
    // Due north (or same position)
    sides.push('N', 'E', 'W', 'S');
  }

  // Pick first available wall (not blocked by NESW constraint)
  for (const side of sides) {
    if (!blockedDirections.has(side)) {
      return createDoorOnSide(area.rect, side, target);
    }
  }

  // All walls blocked - return null to signal skip
  return null;
}

/**
 * Create door on specific side of area with optional offset from center
 * @param {Object} rect - {x, y, w, h}
 * @param {string} side - 'N'|'S'|'E'|'W'
 * @param {Object} target - {x, y} for positioning along the wall (unused - doors are centered)
 * @param {number} offset - Offset from center (positive or negative, in grid cells)
 * @returns {Object} {x, y, side}
 */
function createDoorOnSide(rect, side, target, offset = 0) {
  const { x, y, w, h } = rect;
  const cx = x + Math.floor(w / 2);
  const cy = y + Math.floor(h / 2);

  // Apply offset from center, clamped to room bounds (with 1-cell margin from corners)
  // NOTE: Doors are placed on the wall boundary (not inside the room)
  // For a room at (x,y) with size (w,h):
  // - North wall is at y (top edge)
  // - South wall is at y+h (bottom edge)
  // - East wall is at x+w (right edge)
  // - West wall is at x (left edge)
  switch (side) {
    case 'N':
    case 'S': {
      const doorY = side === 'N' ? y : y + h;
      const offsetX = Math.max(x + 1, Math.min(x + w - 1, cx + offset));
      return { x: offsetX, y: doorY, side };
    }
    case 'E':
    case 'W': {
      const doorX = side === 'E' ? x + w : x;
      const offsetY = Math.max(y + 1, Math.min(y + h - 1, cy + offset));
      return { x: doorX, y: offsetY, side };
    }
    default:
      return { x: cx, y, side: 'N' };
  }
}

/**
 * Classify corridor path type based on door orientations and positions
 * @param {Object} fromDoor - {x, y, side}
 * @param {Object} toDoor - {x, y, side}
 * @returns {string} 'straight', 'L', or 'Z'
 */
function classifyPathType(fromDoor, toDoor) {
  const dx = toDoor.x - fromDoor.x;
  const dy = toDoor.y - fromDoor.y;

  // STRAIGHT: Doors aligned on same axis (0 bends)
  if (fromDoor.x === toDoor.x || fromDoor.y === toDoor.y) {
    return 'straight';
  }

  // Check if doors are perpendicular (one horizontal, one vertical)
  const fromIsHorizontal = (fromDoor.side === 'E' || fromDoor.side === 'W');
  const toIsHorizontal = (toDoor.side === 'E' || toDoor.side === 'W');
  const isPerpendicular = (fromIsHorizontal !== toIsHorizontal);

  // L-PATH: Perpendicular doors where fromDoor faces toward target (1 bend)
  if (isPerpendicular) {
    // Check if fromDoor points toward target direction
    if (fromDoor.side === 'E' && dx > 0) return 'L'; // East door, target is east
    if (fromDoor.side === 'W' && dx < 0) return 'L'; // West door, target is west
    if (fromDoor.side === 'N' && dy < 0) return 'L'; // North door, target is north
    if (fromDoor.side === 'S' && dy > 0) return 'L'; // South door, target is south
  }

  // Z-PATH: Everything else (2 bends)
  // - Parallel doors (E→E, W→W, N→N, S→S)
  // - Opposite non-aligned doors (E→W with offset)
  // - Perpendicular doors where fromDoor faces away from target
  return 'Z';
}

/**
 * Build corridor path based on classified type
 * @param {Object} fromDoor - {x, y, side}
 * @param {Object} toDoor - {x, y, side}
 * @param {string} pathType - 'straight', 'L', or 'Z'
 * @returns {Object[]} Path as array of {x, y} points
 */
function buildPath(fromDoor, toDoor, pathType) {
  if (pathType === 'straight') {
    // 0 bends: direct line
    return [
      { x: fromDoor.x, y: fromDoor.y },
      { x: toDoor.x, y: toDoor.y }
    ];
  }

  if (pathType === 'L') {
    // 1 bend: exit from door, turn once, enter target
    const isHorizontal = (fromDoor.side === 'E' || fromDoor.side === 'W');

    if (isHorizontal) {
      // Exit horizontally, turn vertically
      return [
        { x: fromDoor.x, y: fromDoor.y },
        { x: toDoor.x, y: fromDoor.y },
        { x: toDoor.x, y: toDoor.y }
      ];
    } else {
      // Exit vertically, turn horizontally
      return [
        { x: fromDoor.x, y: fromDoor.y },
        { x: fromDoor.x, y: toDoor.y },
        { x: toDoor.x, y: toDoor.y }
      ];
    }
  }

  if (pathType === 'Z') {
    // 2 bends: step out, navigate to target level, step in
    const dx = toDoor.x - fromDoor.x;
    const dy = toDoor.y - fromDoor.y;

    if (fromDoor.side === 'E' || fromDoor.side === 'W') {
      // Exit horizontally: step out in door direction, turn, navigate, enter
      const stepDist = Math.abs(dx) / 3;
      const stepX = fromDoor.side === 'E'
        ? fromDoor.x + stepDist
        : fromDoor.x - stepDist;

      return [
        { x: fromDoor.x, y: fromDoor.y },
        { x: stepX, y: fromDoor.y },
        { x: stepX, y: toDoor.y },
        { x: toDoor.x, y: toDoor.y }
      ];
    } else {
      // Exit vertically: step out in door direction, turn, navigate, enter
      const stepDist = Math.abs(dy) / 3;
      const stepY = fromDoor.side === 'S'
        ? fromDoor.y + stepDist
        : fromDoor.y - stepDist;

      return [
        { x: fromDoor.x, y: fromDoor.y },
        { x: fromDoor.x, y: stepY },
        { x: toDoor.x, y: stepY },
        { x: toDoor.x, y: toDoor.y }
      ];
    }
  }

  // Fallback (should never reach here)
  return [
    { x: fromDoor.x, y: fromDoor.y },
    { x: toDoor.x, y: toDoor.y }
  ];
}

/**
 * A* pathfinding with area avoidance
 * @param {Object} start - {x, y}
 * @param {Object} goal - {x, y}
 * @param {string} fromAreaId - Source area ID
 * @param {string} toAreaId - Destination area ID
 * @param {Map} areaMap - Map of area ID -> area object
 * @param {Object[]} existingPaths - Existing corridor paths to avoid
 * @returns {Object[]} Path as array of {x, y} points
 */
function findPathAStar(start, goal, fromAreaId, toAreaId, areaMap, existingPaths = []) {
  const openSet = [start];
  const cameFrom = new Map();
  const gScore = new Map();
  const fScore = new Map();

  const key = (p) => `${p.x},${p.y}`;
  gScore.set(key(start), 0);
  fScore.set(key(start), Math.abs(goal.x - start.x) + Math.abs(goal.y - start.y));

  // Build set of cells occupied by existing corridors using utility
  const { buildCorridorCellSet } = require('./path-utils');
  const { getAreaInterior } = require('../core/area-utils');

  const corridorCells = buildCorridorCellSet(existingPaths);

  // Determine map bounds from areas (max extents + padding)
  let maxX = 0;
  let maxY = 0;
  for (const [_, area] of areaMap) {
    maxX = Math.max(maxX, area.rect.x + area.rect.w);
    maxY = Math.max(maxY, area.rect.y + area.rect.h);
  }
  const mapBounds = { maxX: maxX + 10, maxY: maxY + 10 }; // Add padding

  // Check if start or goal positions are blocked by existing corridors (e.g., stair doors)
  // If so, this corridor cannot be routed
  if (corridorCells.has(key(start)) || corridorCells.has(key(goal))) {
    console.log(`⚠️  Door position blocked by existing corridor (likely stairwell)`);
    return null; // Cannot route - door position is blocked
  }

  // Check if a point is inside any room or on an existing corridor
  const isBlocked = (p) => {
    // Allow start and goal positions (the doors)
    if ((p.x === start.x && p.y === start.y) || (p.x === goal.x && p.y === goal.y)) {
      return false;
    }

    // Check bounds
    if (p.x < 0 || p.y < 0 || p.x > mapBounds.maxX || p.y > mapBounds.maxY) {
      return true;
    }

    // Check if point is on an existing corridor
    if (corridorCells.has(key(p))) {
      return true;
    }

    // Check if point is in any area's interior
    for (const [areaId, area] of areaMap) {
      const interior = getAreaInterior(area.rect);

      // Block all area interiors (except at door positions which are handled above)
      if (p.x >= interior.left && p.x <= interior.right &&
          p.y >= interior.top && p.y <= interior.bottom) {
        return true;
      }
    }
    return false;
  };

  while (openSet.length > 0) {
    // Find node with lowest fScore
    let current = openSet[0];
    let currentIdx = 0;
    for (let i = 1; i < openSet.length; i++) {
      if (fScore.get(key(openSet[i])) < fScore.get(key(current))) {
        current = openSet[i];
        currentIdx = i;
      }
    }

    // Reached goal
    if (current.x === goal.x && current.y === goal.y) {
      const path = [current];
      let curr = current;
      while (cameFrom.has(key(curr))) {
        curr = cameFrom.get(key(curr));
        path.unshift(curr);
      }

      // Check path length - if it's too long (more than 3x Manhattan distance), reject it
      const manhattanDist = Math.abs(goal.x - start.x) + Math.abs(goal.y - start.y);
      const pathLength = gScore.get(key(current));
      if (pathLength > manhattanDist * 3) {
        console.log(`⚠️  Path too long: ${pathLength} cells (${Math.round(pathLength / manhattanDist)}x Manhattan), rejecting`);
        return [start, goal]; // Return direct path to signal failure
      }

      return path;
    }

    openSet.splice(currentIdx, 1);

    // Check 4 neighbors (orthogonal only)
    const neighbors = [
      { x: current.x + 1, y: current.y },
      { x: current.x - 1, y: current.y },
      { x: current.x, y: current.y + 1 },
      { x: current.x, y: current.y - 1 }
    ];

    for (const neighbor of neighbors) {
      // Skip if blocked by area
      if (isBlocked(neighbor)) continue;

      const tentativeG = gScore.get(key(current)) + 1;
      const neighborKey = key(neighbor);

      if (!gScore.has(neighborKey) || tentativeG < gScore.get(neighborKey)) {
        cameFrom.set(neighborKey, current);
        gScore.set(neighborKey, tentativeG);
        const h = Math.abs(goal.x - neighbor.x) + Math.abs(goal.y - neighbor.y);
        fScore.set(neighborKey, tentativeG + h);

        if (!openSet.some(p => p.x === neighbor.x && p.y === neighbor.y)) {
          openSet.push(neighbor);
        }
      }
    }
  }

  // No path found - return direct path as fallback
  return [start, goal];
}

/**
 * Route corridor between two doors using simplified path classification
 * @param {Object} fromDoor - {x, y, side}
 * @param {Object} toDoor - {x, y, side}
 * @param {number} meanderChance - Probability of adding meander (unused in simplified routing)
 * @param {function} rng - RNG function (unused in simplified routing)
 * @param {string} fromAreaId - Source area ID
 * @param {string} toAreaId - Destination area ID
 * @param {Map} areaMap - Map of area ID -> area object
 * @param {Object[]} existingPaths - Existing corridor paths to avoid
 * @returns {Object[]} Path as array of {x, y} points
 */
function routeCorridor(fromDoor, toDoor, meanderChance, rng, fromAreaId, toAreaId, areaMap, existingPaths = []) {
  // Try simple geometric path first
  const pathType = classifyPathType(fromDoor, toDoor);
  const simplePath = buildPath(fromDoor, toDoor, pathType);

  // Check if simple path is clear
  if (isPathClear(simplePath, fromAreaId, toAreaId, areaMap)) {
    return simplePath;
  }

  // Path blocked - use A* pathfinding to route around areas
  console.log(`🔀 Routing around obstacles: ${fromAreaId} -> ${toAreaId}`);
  return findPathAStar(fromDoor, toDoor, fromAreaId, toAreaId, areaMap, existingPaths);
}

/**
 * Check if two corridor paths overlap
 * @param {Object[]} path1 - First path
 * @param {Object[]} path2 - Second path
 * @returns {boolean} True if paths overlap
 */
function pathsOverlap(path1, path2) {
  const { pathsOverlap: pathsOverlapUtil } = require('./path-utils');
  return pathsOverlapUtil(path1, path2);
}

/**
 * Build corridors from graph edges
 * @param {Object[]} edges - Graph edges {from, to, type}
 * @param {Map} areaMap - Map of area ID -> area object
 * @param {number} meanderChance - Meander probability
 * @param {function} rng - RNG function
 * @returns {Object[]} Corridors {id, path, fromArea, toArea, type}
 */
function buildCorridors(edges, areaMap, meanderChance, rng) {
  const corridors = [];
  const existingPaths = []; // Track all corridor paths to avoid overlaps

  // Track which directions each area has used for connections
  const areaConnections = new Map();

  // Track existing door positions on each wall for offset calculation
  // Map<areaId, Map<side, Array<{x, y}>>>
  const areaDoorPositions = new Map();

  for (const [areaId, area] of areaMap) {
    areaConnections.set(areaId, new Set());
    areaDoorPositions.set(areaId, new Map([
      ['N', []],
      ['S', []],
      ['E', []],
      ['W', []]
    ]));
  }

  // Separate horizontal and vertical edges
  // Process horizontal connections first (they get centered doors)
  // Then process vertical connections (they can share walls but use offset positions)
  const horizontalEdges = [];
  const verticalEdges = [];

  for (const edge of edges) {
    const fromArea = areaMap.get(edge.from);
    const toArea = areaMap.get(edge.to);
    if (!fromArea || !toArea) continue;

    const fromFloor = fromArea.floor || 0;
    const toFloor = toArea.floor || 0;
    const isVertical = fromFloor !== toFloor;

    if (isVertical) {
      verticalEdges.push(edge);
    } else {
      horizontalEdges.push(edge);
    }
  }

  // Sort horizontal edges by distance (shorter connections get priority)
  horizontalEdges.sort((a, b) => {
    const areaA1 = areaMap.get(a.from);
    const areaA2 = areaMap.get(a.to);
    const areaB1 = areaMap.get(b.from);
    const areaB2 = areaMap.get(b.to);

    if (!areaA1 || !areaA2 || !areaB1 || !areaB2) return 0;

    const centerA1 = {
      x: areaA1.rect.x + Math.floor(areaA1.rect.w / 2),
      y: areaA1.rect.y + Math.floor(areaA1.rect.h / 2)
    };
    const centerA2 = {
      x: areaA2.rect.x + Math.floor(areaA2.rect.w / 2),
      y: areaA2.rect.y + Math.floor(areaA2.rect.h / 2)
    };
    const centerB1 = {
      x: areaB1.rect.x + Math.floor(areaB1.rect.w / 2),
      y: areaB1.rect.y + Math.floor(areaB1.rect.h / 2)
    };
    const centerB2 = {
      x: areaB2.rect.x + Math.floor(areaB2.rect.w / 2),
      y: areaB2.rect.y + Math.floor(areaB2.rect.h / 2)
    };

    const distA = Math.sqrt(
      Math.pow(centerA2.x - centerA1.x, 2) +
      Math.pow(centerA2.y - centerA1.y, 2)
    );
    const distB = Math.sqrt(
      Math.pow(centerB2.x - centerB1.x, 2) +
      Math.pow(centerB2.y - centerB1.y, 2)
    );

    return distA - distB;
  });

  // Combine: horizontal first (get centered doors), then vertical (offset if needed)
  const sortedEdges = [...horizontalEdges, ...verticalEdges];

  for (let i = 0; i < sortedEdges.length; i++) {
    const edge = sortedEdges[i];
    const fromArea = areaMap.get(edge.from);
    const toArea = areaMap.get(edge.to);

    if (!fromArea || !toArea) continue;

    // Check if this is a vertical connection
    const fromFloor = fromArea.floor || 0;
    const toFloor = toArea.floor || 0;
    const isVertical = fromFloor !== toFloor;

    // Find door positions
    // For vertical connections: ignore blocked directions (stairs can share walls)
    // For horizontal connections: respect NESW constraint (one corridor per wall)
    const fromCenter = {
      x: fromArea.rect.x + Math.floor(fromArea.rect.w / 2),
      y: fromArea.rect.y + Math.floor(fromArea.rect.h / 2)
    };
    const toCenter = {
      x: toArea.rect.x + Math.floor(toArea.rect.w / 2),
      y: toArea.rect.y + Math.floor(toArea.rect.h / 2)
    };

    const fromBlockedDirs = isVertical ? new Set() : areaConnections.get(edge.from);
    const toBlockedDirs = isVertical ? new Set() : areaConnections.get(edge.to);

    let fromDoor = findDoorPosition(fromArea, toCenter, fromBlockedDirs);
    let toDoor = findDoorPosition(toArea, fromCenter, toBlockedDirs);

    // Skip if either area has no available walls
    if (!fromDoor || !toDoor) {
      console.log(`⚠️  Skipping corridor ${edge.from}->${edge.to}: no available walls`);
      continue;
    }

    // Offset doors if the wall already has a door
    // This handles cases where vertical and horizontal connections share a wall
    const fromExisting = areaDoorPositions.get(edge.from).get(fromDoor.side);
    const toExisting = areaDoorPositions.get(edge.to).get(toDoor.side);

    if (fromExisting.length > 0) {
      const offset = 2;
      fromDoor = createDoorOnSide(fromArea.rect, fromDoor.side, toCenter, offset);
    }
    if (toExisting.length > 0) {
      const offset = 2;
      toDoor = createDoorOnSide(toArea.rect, toDoor.side, fromCenter, offset);
    }

    // For vertical connections, create minimal path (just the door positions)
    // For horizontal connections, route normal corridor with area avoidance
    let path = isVertical
      ? [{ x: fromDoor.x, y: fromDoor.y }, { x: toDoor.x, y: toDoor.y }]
      : routeCorridor(fromDoor, toDoor, meanderChance, rng, edge.from, edge.to, areaMap, existingPaths);

    // Skip if routing failed (e.g., door blocked by stairwell)
    if (!path || path.length === 0) {
      console.log(`⚠️  Skipping corridor ${edge.from}->${edge.to}: routing failed (door may be blocked by stairwell)`);
      continue;
    }

    // Check if path overlaps with existing corridors (should be avoided by A* but double-check)
    let overlapsExisting = false;
    for (const existingPath of existingPaths) {
      if (pathsOverlap(path, existingPath)) {
        overlapsExisting = true;
        break;
      }
    }

    // Check if path goes through any areas (final validation)
    if (!overlapsExisting && !isPathClear(path, edge.from, edge.to, areaMap)) {
      console.log(`⚠️  Skipping corridor ${edge.from}->${edge.to} (${edge.type}): path goes through area`);
      continue;
    }

    // If path still overlaps after routing, skip this corridor
    if (overlapsExisting) {
      console.log(`⚠️  Skipping corridor ${edge.from}->${edge.to} (${edge.type}): unavoidable corridor overlap`);
      continue;
    }

    // Mark directions as used (NESW constraint: max 1 horizontal connection per cardinal direction)
    // Vertical connections don't block walls
    if (!isVertical) {
      areaConnections.get(edge.from).add(fromDoor.side);
      areaConnections.get(edge.to).add(toDoor.side);
    }

    // Add path to existing paths list
    existingPaths.push(path);

    // Add doors to area objects
    fromArea.doors.push({ x: fromDoor.x, y: fromDoor.y });
    toArea.doors.push({ x: toDoor.x, y: toDoor.y });

    // Track door positions for offset calculation
    areaDoorPositions.get(edge.from).get(fromDoor.side).push({ x: fromDoor.x, y: fromDoor.y });
    areaDoorPositions.get(edge.to).get(toDoor.side).push({ x: toDoor.x, y: toDoor.y });

    // Determine connection type for vertical connections
    let connectionType = 'horizontal';
    let isSecret = edge.type === 'secret';

    if (isVertical) {
      connectionType = toFloor > fromFloor ? 'stairs-up' : 'stairs-down';

      // Mark as secret if either area is a secret (for vertical connections)
      isSecret = isSecret || fromArea.type === 'secret' || toArea.type === 'secret';
    }

    corridors.push({
      id: `C${i + 1}`,
      path,
      fromArea: edge.from,
      toArea: edge.to,
      type: edge.type === 'loop' ? 'loop' : edge.type === 'vertical' ? 'vertical' : edge.type === 'secret' ? 'secret' : 'main',
      connectionType,
      fromFloor: isVertical ? fromFloor : undefined,
      toFloor: isVertical ? toFloor : undefined,
      isSecret
    });
  }

  return corridors;
}

/**
 * Simplify corridor path (remove redundant points)
 * @param {Object[]} path - Array of {x, y}
 * @returns {Object[]} Simplified path
 */
function simplifyPath(path) {
  // Handle diagonal paths by adding Manhattan bends
  if (path.length === 2) {
    const start = path[0];
    const end = path[1];

    if (start.x !== end.x && start.y !== end.y) {
      // Diagonal - add L-bend to make it Manhattan
      // Choose bend based on which direction is longer
      const dx = Math.abs(end.x - start.x);
      const dy = Math.abs(end.y - start.y);

      if (dx > dy) {
        // Go horizontal first, then vertical
        return [start, { x: end.x, y: start.y }, end];
      } else {
        // Go vertical first, then horizontal
        return [start, { x: start.x, y: end.y }, end];
      }
    }
  }

  // Use path-utils for standard simplification
  const { simplifyPath: simplifyPathUtil } = require('./path-utils');
  return simplifyPathUtil(path);
}

module.exports = {
  findDoorPosition,
  createDoorOnSide,
  routeCorridor,
  buildCorridors,
  simplifyPath
};
