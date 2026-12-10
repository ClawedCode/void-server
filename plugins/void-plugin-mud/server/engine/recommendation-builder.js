/**
 * MUD Recommendation Builder
 *
 * Builds context-aware action recommendations for player prompts
 */

const { getExits } = require('./map-helpers');

/**
 * Build recommended actions based on current game state
 * @param {Object} params - Parameters for building recommendations
 * @param {Object} params.currentAreaId - Current area ID
 * @param {Object} params.level - Map level data
 * @param {string} params.lastDirection - Direction player came from (to avoid suggesting backtrack)
 * @param {Array} params.visitedAreaIds - Array of visited area IDs
 * @param {Object} params.activeEncounter - Active encounter data (if any)
 * @param {Object} params.hero - Hero state
 * @param {Array} params.clues - Clues available in current area
 * @param {Object} params.previousTurn - Previous turn data (to detect recent victories)
 * @param {Array} params.exploredAreas - Array of area IDs that have been searched/explored
 * @returns {string} Formatted recommendation text
 */
function buildRecommendedActions({
  currentAreaId,
  level,
  lastDirection = null,
  visitedAreaIds = [],
  activeEncounter = null,
  hero = null,
  clues = [],
  previousTurn = null,
  exploredAreas = []
}) {
  const recommendations = [];

  // ENCOUNTER MODE - Only combat and flee options
  if (activeEncounter) {
    const hpPercent = hero ? (hero.hp.current / hero.hp.max) * 100 : 100;

    recommendations.push(`⚔️  attack ${activeEncounter.name} - engage in combat`);

    if (hpPercent < 50) {
      recommendations.push(`💊 use [item] - heal before fighting`);
    }

    if (hpPercent < 25) {
      recommendations.push(`🏃 flee - retreat to safety (HP is low!)`);
    } else {
      recommendations.push(`🏃 flee - retreat back if needed`);
    }

    return `RECOMMENDED ACTIONS (IN COMBAT):\n${recommendations.join('\n')}`;
  }

  // EXPLORATION MODE - Contextual recommendations

  // Check if previous turn defeated an encounter (post-combat state)
  const justDefeatedEncounter = previousTurn?.stateChanges?.encounterDefeated;
  const hpPercent = hero ? (hero.hp.current / hero.hp.max) * 100 : 100;

  // 1. POST-COMBAT PRIORITIES - Loot first (if not already explored), then rest, then continue
  const areaExplored = exploredAreas.includes(currentAreaId);
  if (justDefeatedEncounter && !areaExplored) {
    if (hpPercent < 50) {
      recommendations.push(`🔍 look - FIRST search for supplies/items, you're injured (${hero.hp.current}/${hero.hp.max} HP) and need to rest`);
      recommendations.push(`💊 rest - THEN recover HP by resting (free action, restores ${Math.floor(hero.hp.max * 0.5)} HP)`);
    } else {
      recommendations.push(`🔍 look - search the room for loot and supplies`);
    }
  }

  // 2. Clue recommendations (high priority if clues exist)
  if (clues && clues.length > 0 && !justDefeatedEncounter) {
    const firstClue = clues[0];
    const triggerPhrase = firstClue.triggerPhrases?.[0] || 'look';
    recommendations.push(`🔍 ${triggerPhrase} - inspect ${firstClue.name}`);
  }

  // 3. Movement recommendations (prioritize unexplored directions)
  const exits = getExits(currentAreaId, level);
  const reverseDirection = getReverseDirection(lastDirection);

  // Filter out the direction we came from
  const forwardExits = exits.filter(dir => dir !== reverseDirection);

  // Separate new vs visited exits
  const newExits = [];
  const visitedExits = [];

  forwardExits.forEach(dir => {
    const destAreaId = level.navigation?.[currentAreaId]?.[dir];
    if (destAreaId && visitedAreaIds.includes(destAreaId)) {
      visitedExits.push(dir);
    } else {
      newExits.push(dir);
    }
  });

  // Prioritize new unexplored exits
  if (newExits.length > 0) {
    const primaryExit = newExits[0].toUpperCase();
    recommendations.push(`🚪 move ${primaryExit} - explore new area`);

    // Show other new exits if available
    if (newExits.length > 1) {
      const otherExits = newExits.slice(1).map(d => d.toUpperCase()).join(', ');
      recommendations.push(`   also available: ${otherExits}`);
    }
  } else if (visitedExits.length > 0) {
    // All forward exits are visited - suggest the first one
    const primaryExit = visitedExits[0].toUpperCase();
    recommendations.push(`🔄 move ${primaryExit} - revisit known area`);
  }

  // 4. Generic look command (only if area not yet explored)
  if ((!clues || clues.length === 0) && !justDefeatedEncounter && !areaExplored) {
    recommendations.push(`👁️  look - search the room for items and details`);
  }

  // 5. Item usage (if hero has usable items)
  if (hero && hero.inventory && hero.inventory.length > 0) {
    const usableItems = hero.inventory.filter(i =>
      i.effect === 'heal' || i.effect === 'light' || i.type === 'consumable'
    );
    if (usableItems.length > 0) {
      const itemNames = usableItems.map(i => i.name).join(', ');
      recommendations.push(`💊 use [item] - you have: ${itemNames}`);
    }
  }

  return `RECOMMENDED ACTIONS:\n${recommendations.join('\n')}`;
}

/**
 * Get reverse direction
 * @param {string} direction - Direction (north, south, east, west)
 * @returns {string|null} Reverse direction or null
 */
function getReverseDirection(direction) {
  if (!direction) return null;

  const reverseMap = {
    north: 'south',
    south: 'north',
    east: 'west',
    west: 'east'
  };

  return reverseMap[direction.toLowerCase()] || null;
}

module.exports = {
  buildRecommendedActions,
  getReverseDirection
};
