/**
 * Area utility functions
 * Centralized area calculations and queries
 */

const { euclideanDistance, manhattanDistance } = require('./geometry');

/**
 * Calculate area center point
 * @param {Object} area - Area object with rect {x, y, w, h}
 * @returns {Object} {x, y} center point
 */
function getAreaCenter(area) {
  return {
    x: area.rect.x + Math.floor(area.rect.w / 2),
    y: area.rect.y + Math.floor(area.rect.h / 2)
  };
}

/**
 * Get area interior bounds (excluding outer walls)
 * @param {Object} rect - Rectangle {x, y, w, h}
 * @returns {Object} {left, right, top, bottom}
 */
function getAreaInterior(rect) {
  return {
    left: rect.x + 1,
    right: rect.x + rect.w - 1,
    top: rect.y + 1,
    bottom: rect.y + rect.h - 1
  };
}

/**
 * Find start area (closest to top-left corner)
 * @param {Object} areas - Map or object of area ID -> area
 * @returns {string|null} Start area ID
 */
function findStartArea(areas) {
  const areaEntries = Object.entries(areas);
  if (areaEntries.length === 0) return null;

  let startAreaId = null;
  let minDist = Infinity;

  for (const [id, area] of areaEntries) {
    const dist = area.rect.x + area.rect.y;
    if (dist < minDist) {
      minDist = dist;
      startAreaId = id;
    }
  }

  return startAreaId;
}

/**
 * Calculate distance between two areas
 * @param {Object} areaA - First area
 * @param {Object} areaB - Second area
 * @param {string} [metric='euclidean'] - Distance metric: 'euclidean' or 'manhattan'
 * @returns {number} Distance
 */
function getAreaDistance(areaA, areaB, metric = 'euclidean') {
  const centerA = getAreaCenter(areaA);
  const centerB = getAreaCenter(areaB);

  if (metric === 'manhattan') {
    return manhattanDistance(centerA, centerB);
  }

  return euclideanDistance(centerA, centerB);
}

/**
 * Find closest area from candidateAreas to a target area
 * @param {Object} targetArea - Target area
 * @param {Object[]} candidateAreas - Array of candidate areas
 * @param {string} [metric='euclidean'] - Distance metric
 * @returns {Object|null} {area, distance} or null if no candidates
 */
function findClosestArea(targetArea, candidateAreas, metric = 'euclidean') {
  if (candidateAreas.length === 0) return null;

  let closestArea = null;
  let minDistance = Infinity;

  for (const candidate of candidateAreas) {
    const distance = getAreaDistance(targetArea, candidate, metric);
    if (distance < minDistance) {
      minDistance = distance;
      closestArea = candidate;
    }
  }

  return { area: closestArea, distance: minDistance };
}

/**
 * Find closest area pair between two sets of areas
 * @param {Object[]} areasA - First set of areas
 * @param {Object[]} areasB - Second set of areas
 * @param {string} [metric='euclidean'] - Distance metric
 * @returns {Object|null} {areaA, areaB, distance} or null if either set empty
 */
function findClosestAreaPair(areasA, areasB, metric = 'euclidean') {
  if (areasA.length === 0 || areasB.length === 0) return null;

  let bestPair = null;
  let minDistance = Infinity;

  for (const areaA of areasA) {
    for (const areaB of areasB) {
      const distance = getAreaDistance(areaA, areaB, metric);
      if (distance < minDistance) {
        minDistance = distance;
        bestPair = { areaA, areaB, distance };
      }
    }
  }

  return bestPair;
}

/**
 * Find farthest area from target within candidates
 * @param {Object} targetArea - Target area
 * @param {Object[]} candidateAreas - Array of candidate areas
 * @param {string} [metric='euclidean'] - Distance metric
 * @returns {Object|null} {area, distance} or null if no candidates
 */
function findFarthestArea(targetArea, candidateAreas, metric = 'euclidean') {
  if (candidateAreas.length === 0) return null;

  let farthestArea = null;
  let maxDistance = 0;

  for (const candidate of candidateAreas) {
    const distance = getAreaDistance(targetArea, candidate, metric);
    if (distance > maxDistance) {
      maxDistance = distance;
      farthestArea = candidate;
    }
  }

  return { area: farthestArea, distance: maxDistance };
}

/**
 * Find farthest area by graph distance (path length through corridors)
 * @param {string} startAreaId - Starting area ID
 * @param {string[]} candidateAreaIds - Candidate area IDs to check
 * @param {Object[]} edges - Graph edges
 * @returns {Object} {areaId, distance} or null if no candidates
 */
function findFarthestAreaByGraph(startAreaId, candidateAreaIds, edges) {
  if (candidateAreaIds.length === 0) return null;

  const { getGraphDistance } = require('./graph-utils');

  let farthestAreaId = null;
  let maxDistance = 0;

  for (const candidateId of candidateAreaIds) {
    const distance = getGraphDistance(startAreaId, candidateId, edges);
    if (distance !== Infinity && distance > maxDistance) {
      maxDistance = distance;
      farthestAreaId = candidateId;
    }
  }

  return farthestAreaId ? { areaId: farthestAreaId, distance: maxDistance } : null;
}

module.exports = {
  getAreaCenter,
  getAreaInterior,
  findStartArea,
  getAreaDistance,
  findClosestArea,
  findClosestAreaPair,
  findFarthestArea,
  findFarthestAreaByGraph
};
