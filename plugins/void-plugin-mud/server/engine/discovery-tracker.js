/**
 * MUD Discovery Tracker
 * Tracks progressive map discoveries without storing full map snapshots
 */

/**
 * Extract discovery state from current map
 * Returns only the changes/discoveries, not the entire map
 */
function extractDiscoveryState(map) {
  const discoveries = {
    encounters: {}, // areaId -> [{ id, defeated, currentHP }]
    items: {},      // areaId -> [{ id, taken }]
    visited: []     // [areaId] - areas the player has been to
  };

  if (!map?.level?.areas) return discoveries;

  Object.entries(map.level.areas).forEach(([areaId, area]) => {
    // Track encounter states
    if (area.metadata?.encounters && area.metadata.encounters.length > 0) {
      discoveries.encounters[areaId] = area.metadata.encounters.map(e => ({
        id: e.id,
        defeated: e.defeated || false,
        currentHP: e.currentHP !== undefined ? e.currentHP : null,
        looted: e.looted || false
      }));
    }

    // Track item states
    if (area.metadata?.items && area.metadata.items.length > 0) {
      discoveries.items[areaId] = area.metadata.items.map(i => ({
        id: i.id,
        taken: i.taken || false
      }));
    }
  });

  return discoveries;
}

/**
 * Apply discovery state to a base map
 * Mutates the map object in-place
 */
function applyDiscoveryState(baseMap, discoveryState) {
  if (!baseMap?.level?.areas || !discoveryState) return;

  // Apply encounter states
  if (discoveryState.encounters) {
    Object.entries(discoveryState.encounters).forEach(([areaId, encounters]) => {
      const area = baseMap.level.areas[areaId];
      if (!area?.metadata?.encounters) return;

      encounters.forEach(discoveryEnc => {
        const encounter = area.metadata.encounters.find(e => e.id === discoveryEnc.id);
        if (encounter) {
          encounter.defeated = discoveryEnc.defeated;
          encounter.looted = discoveryEnc.looted || false;
          if (discoveryEnc.currentHP !== null) {
            encounter.currentHP = discoveryEnc.currentHP;
          }
        }
      });
    });
  }

  // Apply item states
  if (discoveryState.items) {
    Object.entries(discoveryState.items).forEach(([areaId, items]) => {
      const area = baseMap.level.areas[areaId];
      if (!area?.metadata?.items) return;

      items.forEach(discoveryItem => {
        const item = area.metadata.items.find(i => i.id === discoveryItem.id);
        if (item) {
          item.taken = discoveryItem.taken;
        }
      });
    });
  }

  // Visited areas are tracked separately in turns (via areaId field)
  // No need to store them in discovery state
}

/**
 * Compute cumulative discovery state from turn history
 * Replays all turns to build up the current state
 */
function computeCumulativeDiscovery(turns) {
  const cumulative = {
    encounters: {},
    items: {},
    visited: new Set()
  };

  if (!turns || turns.length === 0) return cumulative;

  turns.forEach(turn => {
    // Track visited area
    if (turn.areaId) {
      cumulative.visited.add(turn.areaId);
    }

    // Apply discovery state from this turn if it has one
    if (turn.discoveryState) {
      // Merge encounter states
      if (turn.discoveryState.encounters) {
        Object.entries(turn.discoveryState.encounters).forEach(([areaId, encounters]) => {
          if (!cumulative.encounters[areaId]) {
            cumulative.encounters[areaId] = [];
          }
          encounters.forEach(enc => {
            const existing = cumulative.encounters[areaId].find(e => e.id === enc.id);
            if (existing) {
              // Update with latest state
              existing.defeated = enc.defeated;
              // Only update looted to true (encounters can't be "unlooted")
              if (enc.looted && !existing.looted) {
                existing.looted = true;
              }
              if (enc.currentHP !== null) {
                existing.currentHP = enc.currentHP;
              }
            } else {
              cumulative.encounters[areaId].push({ ...enc });
            }
          });
        });
      }

      // Merge item states
      if (turn.discoveryState.items) {
        Object.entries(turn.discoveryState.items).forEach(([areaId, items]) => {
          if (!cumulative.items[areaId]) {
            cumulative.items[areaId] = [];
          }
          items.forEach(item => {
            const existing = cumulative.items[areaId].find(i => i.id === item.id);
            if (existing) {
              // Only update taken to true (items can't be "untaken")
              // This prevents later turns with stale data from resetting taken items
              if (item.taken && !existing.taken) {
                existing.taken = true;
              }
            } else {
              cumulative.items[areaId].push({ ...item });
            }
          });
        });
      }
    }
  });

  // Convert visited Set to array for JSON serialization
  cumulative.visited = Array.from(cumulative.visited);

  return cumulative;
}

/**
 * Reconstruct map state for a specific turn
 * Loads base map and applies all discoveries up to (and including) that turn
 * IMPORTANT: Recalculates encounter HP from cumulative damage instead of trusting stored currentHP
 */
function reconstructMapAtTurn(baseMap, turns, turnNumber, encounterAssets = null) {
  // Deep copy base map to avoid mutations
  const map = JSON.parse(JSON.stringify(baseMap));

  // Get all turns up to and including the target turn
  const relevantTurns = turns.filter(t => t.turn <= turnNumber);

  // Compute cumulative discoveries
  const cumulative = computeCumulativeDiscovery(relevantTurns);

  // Apply to map
  applyDiscoveryState(map, cumulative);

  // Recalculate encounter HP from cumulative encounterDamage and encounterHealed
  // This fixes cases where stored currentHP is incorrect
  if (encounterAssets && map.level?.areas) {
    Object.entries(map.level.areas).forEach(([areaId, area]) => {
      if (!area.metadata?.encounters) return;

      area.metadata.encounters.forEach(encounterMeta => {
        // Calculate cumulative damage and healing for this encounter
        let totalDamage = 0;
        let totalHealing = 0;
        relevantTurns.forEach(turn => {
          if (turn.areaId === areaId) {
            if (turn.stateChanges?.encounterDamage) {
              totalDamage += turn.stateChanges.encounterDamage;
            }
            if (turn.stateChanges?.encounterHealed) {
              totalHealing += turn.stateChanges.encounterHealed;
            }
          }
        });

        // Get base HP from assets
        const encounterData = encounterAssets[encounterMeta.id];
        if (encounterData) {
          const recalculatedHP = Math.max(0, Math.min(encounterData.hp, encounterData.hp - totalDamage + totalHealing));
          encounterMeta.currentHP = recalculatedHP;
          encounterMeta.defeated = recalculatedHP <= 0;
          console.log(`   🔧 Recalculated ${encounterMeta.id} HP: ${encounterData.hp} - ${totalDamage} + ${totalHealing} = ${recalculatedHP} (defeated: ${encounterMeta.defeated})`);
        }
      });
    });
  }

  return map;
}

module.exports = {
  extractDiscoveryState,
  applyDiscoveryState,
  computeCumulativeDiscovery,
  reconstructMapAtTurn
};
