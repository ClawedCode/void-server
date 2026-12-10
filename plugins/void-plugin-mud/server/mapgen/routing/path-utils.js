/**
 * Path and corridor grid utilities
 * Centralized path operations for corridor routing
 */

/**
 * Convert a path (array of points) to set of grid cells
 * @param {Object[]} path - Array of {x, y} points
 * @returns {Set<string>} Set of "x,y" cell keys
 */
function pathToGridCells(path) {
  const cells = new Set();

  for (let i = 0; i < path.length - 1; i++) {
    const p1 = path[i];
    const p2 = path[i + 1];

    // Horizontal segment
    if (p1.y === p2.y) {
      const y = p1.y;
      const minX = Math.min(p1.x, p2.x);
      const maxX = Math.max(p1.x, p2.x);
      for (let x = minX; x <= maxX; x++) {
        cells.add(`${x},${y}`);
      }
    }
    // Vertical segment
    else if (p1.x === p2.x) {
      const x = p1.x;
      const minY = Math.min(p1.y, p2.y);
      const maxY = Math.max(p1.y, p2.y);
      for (let y = minY; y <= maxY; y++) {
        cells.add(`${x},${y}`);
      }
    }
    // Diagonal/non-adjacent segments: add both endpoints as blocked cells
    // This handles vertical connections (stairs) between floors
    else {
      cells.add(`${p1.x},${p1.y}`);
      cells.add(`${p2.x},${p2.y}`);
    }
  }

  return cells;
}

/**
 * Check if two paths overlap (share any grid cells)
 * @param {Object[]} path1 - First path
 * @param {Object[]} path2 - Second path
 * @returns {boolean} True if paths overlap
 */
function pathsOverlap(path1, path2) {
  const cells1 = pathToGridCells(path1);
  const cells2 = pathToGridCells(path2);

  // Check if any cell from path2 exists in path1
  for (const cell of cells2) {
    if (cells1.has(cell)) {
      return true;
    }
  }

  return false;
}

/**
 * Build grid cell set from multiple paths
 * @param {Object[][]} paths - Array of paths
 * @returns {Set<string>} Combined set of all grid cells
 */
function buildCorridorCellSet(paths) {
  const allCells = new Set();

  for (const path of paths) {
    const pathCells = pathToGridCells(path);
    for (const cell of pathCells) {
      allCells.add(cell);
    }
  }

  return allCells;
}

/**
 * Check if a point is on a grid cell path
 * @param {Object} point - {x, y}
 * @param {Set<string>} cellSet - Set of "x,y" cell keys
 * @returns {boolean}
 */
function isPointOnPath(point, cellSet) {
  return cellSet.has(`${point.x},${point.y}`);
}

/**
 * Simplify path by removing redundant collinear points
 * @param {Object[]} path - Array of {x, y} points
 * @returns {Object[]} Simplified path
 */
function simplifyPath(path) {
  if (path.length <= 2) return path;

  const simplified = [path[0]];

  for (let i = 1; i < path.length - 1; i++) {
    const prev = path[i - 1];
    const curr = path[i];
    const next = path[i + 1];

    // Keep point if it changes direction
    const dirToHere = { x: curr.x - prev.x, y: curr.y - prev.y };
    const dirFromHere = { x: next.x - curr.x, y: next.y - curr.y };

    const changesDirection = dirToHere.x !== dirFromHere.x || dirToHere.y !== dirFromHere.y;

    if (changesDirection) {
      simplified.push(curr);
    }
  }

  simplified.push(path[path.length - 1]);

  return simplified;
}

/**
 * Calculate path length in grid cells
 * @param {Object[]} path - Array of {x, y} points
 * @returns {number} Total path length
 */
function calculatePathLength(path) {
  let length = 0;

  for (let i = 0; i < path.length - 1; i++) {
    const p1 = path[i];
    const p2 = path[i + 1];
    length += Math.abs(p2.x - p1.x) + Math.abs(p2.y - p1.y);
  }

  return length;
}

module.exports = {
  pathToGridCells,
  pathsOverlap,
  buildCorridorCellSet,
  isPointOnPath,
  simplifyPath,
  calculatePathLength
};
