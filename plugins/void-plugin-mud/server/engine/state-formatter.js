/**
 * MUD State Formatter
 *
 * Centralized module for formatting game state for prompts.
 * Provides DRY formatting for hero status with different levels of detail.
 */

/**
 * Format hero state for player prompts (basic view)
 * Returns individual fields for use in templates like {{heroHP}}, {{heroLevel}}, etc.
 *
 * @param {Object} gameState - Full game state
 * @param {Object} gameAssets - Game assets (items, encounters, etc.)
 * @param {Function} hasActiveLight - Function to check if hero has active light
 * @returns {Object} Individual hero state fields
 */
function formatHeroStateBasic(gameState, gameAssets, hasActiveLight) {
  const hero = gameState.hero;

  // Format active buffs
  const activeBuffs = (hero.activeBuffs || []).map(buff => {
    return `${buff.name} (${buff.turnsRemaining} turns)`;
  }).join(', ') || 'none';

  // Format permanent abilities
  const abilities = (hero.abilities || []).map(ability => {
    return ability.name;
  }).join(', ') || 'none';

  return {
    heroHP: hero.hp.current,
    heroMaxHP: hero.hp.max,
    heroLevel: hero.level,
    heroXP: hero.xp,
    inventory: hero.inventory.map(item => {
      // Handle both object format {id, name, type} and string ID format
      if (typeof item === 'object' && item.name) {
        return item.name;
      } else if (typeof item === 'string' && gameAssets.items[item]) {
        return gameAssets.items[item].name;
      }
      return item.toString();
    }).join(', ') || 'empty',
    hasLight: hasActiveLight(gameState) ? 'yes' : 'no',
    lightDuration: hero.lightDuration || 0,
    activeBuffs: activeBuffs,
    abilities: abilities,
    voidRealmUnlocked: gameState.map?.voidRealmUnlocked || false
  };
}

/**
 * Format full game state for GM prompts (enriched view)
 * Returns structured JSON for use in templates like {{gameStateJson}}
 *
 * @param {Object} gameState - Full game state
 * @param {Object} location - Current location object
 * @param {Object} options - Formatting options
 * @param {boolean} options.includeTurn - Include turn number
 * @param {boolean} options.includeEncounters - Include active encounters
 * @param {boolean} options.includeMap - Include map state
 * @returns {string} JSON-formatted game state
 */
function formatGameStateEnriched(gameState, location, options = {}) {
  const {
    includeTurn = true,
    includeEncounters = true,
    includeMap = false
  } = options;

  const state = {
    ...(includeTurn && { turn: gameState.history.length + 1 }),
    location: location.locationName || location.name,
    hero: gameState.hero
  };

  if (includeEncounters) {
    state.encounters = gameState.encounters.filter(
      e => e.locationId === gameState.map.currentLocation && e.status === 'active'
    );
  }

  if (includeMap) {
    state.map = gameState.map;
  }

  return JSON.stringify(state, null, 2);
}

/**
 * Format hero state as human-readable text
 * Useful for status commands or logging
 *
 * @param {Object} gameState - Full game state
 * @param {string} locationName - Current location name
 * @returns {string} Human-readable hero status
 */
function formatHeroStatusText(gameState, location) {
  const hero = gameState.hero;
  const locationName = location?.locationName || location?.name || 'Unknown';

  let status = `${hero.name} | Lvl ${hero.level} | HP: ${hero.hp.current}/${hero.hp.max} | XP: ${hero.xp} | Location: ${locationName}`;

  // Add active buffs
  if (hero.activeBuffs && hero.activeBuffs.length > 0) {
    const buffText = hero.activeBuffs.map(b => `${b.name}(${b.turnsRemaining})`).join(', ');
    status += ` | Buffs: ${buffText}`;
  }

  // Add permanent abilities
  if (hero.abilities && hero.abilities.length > 0) {
    const abilityText = hero.abilities.map(a => a.name).join(', ');
    status += ` | Abilities: ${abilityText}`;
  }

  // Add light status
  if (hero.activeLight) {
    status += ` | Light: ${hero.lightDuration} turns`;
  }

  return status;
}

/**
 * All-in-one formatter that returns both basic and enriched formats
 * Use this when you need multiple views of the same state
 *
 * @param {Object} gameState - Full game state
 * @param {Object} location - Current location object
 * @param {Object} gameAssets - Game assets (items, encounters, etc.)
 * @param {Function} hasActiveLight - Function to check if hero has active light
 * @param {Object} options - Options for enriched format
 * @returns {Object} Both basic and enriched state views
 */
function formatAllStates(gameState, location, gameAssets, hasActiveLight, options = {}) {
  return {
    basic: formatHeroStateBasic(gameState, gameAssets, hasActiveLight),
    enriched: formatGameStateEnriched(gameState, location, options),
    statusText: formatHeroStatusText(gameState, location)
  };
}

module.exports = {
  formatHeroStateBasic,
  formatGameStateEnriched,
  formatHeroStatusText,
  formatAllStates
};
