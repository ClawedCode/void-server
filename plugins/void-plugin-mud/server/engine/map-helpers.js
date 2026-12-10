/**
 * MUD Map Helper Functions
 * Functional helpers for navigating level-based map data
 */

/**
 * Get area by areaId
 * @param {string} areaId - Area ID (e.g., "R1", "R2" - R prefix kept for backward compatibility)
 * @param {object} level - Level object
 * @returns {object|null} - Area object or null
 */
function getArea(areaId, level) {
  if (!level || !level.areas) return null;
  return level.areas[areaId] || null;
}

/**
 * Get area by coordinate position
 * @param {array} coords - [x, y] coordinates
 * @param {object} level - Level object
 * @returns {object|null} - Area object and areaId or null
 */
function getAreaByCoords(coords, level) {
  if (!level || !level.areas || !coords || coords.length !== 2) return null;

  const [x, y] = coords;

  for (const [areaId, area] of Object.entries(level.areas)) {
    const rect = area.rect;
    if (x >= rect.x && x < rect.x + rect.w &&
        y >= rect.y && y < rect.y + rect.h) {
      return { areaId, area };
    }
  }

  return null;
}

/**
 * Get available exits from an area
 * @param {string} areaId - Area ID
 * @param {object} level - Level object
 * @returns {array} - Array of direction strings (e.g., ["north", "east"])
 */
function getExits(areaId, level) {
  if (!level || !level.navigation || !level.navigation[areaId]) {
    return [];
  }

  const nav = level.navigation[areaId];
  const exits = [];

  for (const [direction, targetAreaId] of Object.entries(nav)) {
    if (targetAreaId) {
      exits.push(direction);
    }
  }

  return exits;
}

/**
 * Exit directions offered to players and narrators: every navigation key except 'secret'
 * @param {string} areaId - Area ID
 * @param {object} level - Level object
 * @returns {array} - Direction strings in navigation order
 */
function getExitDirections(areaId, level) {
  const nav = level?.navigation;
  if (!nav || !Object.hasOwn(nav, areaId)) return [];
  return Object.keys(nav[areaId]).filter(dir => dir !== 'secret');
}

/**
 * Get destination area ID for a direction
 * @param {string} areaId - Current area ID
 * @param {string} direction - Direction (north, south, east, west, up, down)
 * @param {object} level - Level object
 * @returns {string|null} - Destination area ID or null
 */
function getDestination(areaId, direction, level) {
  if (!level || !level.navigation || !level.navigation[areaId]) {
    return null;
  }

  return level.navigation[areaId][direction] || null;
}

/**
 * Check if a direction is valid from current area
 * @param {string} areaId - Current area ID
 * @param {string} direction - Direction to check
 * @param {object} level - Level object
 * @returns {boolean} - True if direction is valid
 */
function isValidDirection(areaId, direction, level) {
  return getDestination(areaId, direction, level) !== null;
}

/**
 * Get area at center coordinates (for backward compat with old coordinate-based system)
 * @param {array} coords - [x, y] coordinates
 * @param {object} level - Level object
 * @returns {string|null} - Area ID or null
 */
function getAreaIdByCenter(coords, level) {
  if (!level || !level.areas || !coords || coords.length !== 2) return null;

  const [x, y] = coords;

  for (const [areaId, area] of Object.entries(level.areas)) {
    if (area.center && area.center[0] === x && area.center[1] === y) {
      return areaId;
    }
  }

  return null;
}

/**
 * Check if an area has an active (undefeated) encounter
 * @param {object} area - Area object
 * @returns {boolean} - True if area has undefeated encounters
 */
function hasActiveEncounter(area) {
  return area?.metadata?.encounters?.some(e => !e.defeated) ?? false;
}

/**
 * Get available (not taken) items from an area
 * @param {object} area - Area object
 * @returns {array} - Array of available item metadata objects
 */
function getAvailableItems(area) {
  return (area?.metadata?.items || []).filter(i => !i.taken);
}

/**
 * Check if an area has any items defined
 * @param {object} area - Area object
 * @returns {boolean} - True if area has items (taken or not)
 */
function hasItems(area) {
  return (area?.metadata?.items?.length || 0) > 0;
}

/**
 * Get the first active encounter in an area
 * @param {object} area - Area object
 * @returns {object|null} - First undefeated encounter metadata or null
 */
function getActiveEncounter(area) {
  return area?.metadata?.encounters?.find(e => !e.defeated) ?? null;
}

module.exports = {
  getArea,
  getAreaByCoords,
  getExits,
  getExitDirections,
  getDestination,
  isValidDirection,
  getAreaIdByCenter,
  hasActiveEncounter,
  getAvailableItems,
  hasItems,
  getActiveEncounter
};
