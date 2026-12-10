/**
 * Area Enricher
 * Populates areas with content based on area type, theme, and game context
 */

const { randomChoice } = require('../core/rng');

class AreaEnricher {
  constructor(theme, assets, rng) {
    this.theme = theme;
    this.assets = assets;
    this.rng = rng; // This is a function, not an object
    this.usedLocations = new Set(); // Track used locations to avoid duplicates
  }

  /**
   * Reset used locations tracker (call when starting a new map)
   */
  resetUsedLocations() {
    this.usedLocations.clear();
    this.resetProgressionTracker();
  }

  /**
   * Enrich an area with names, descriptions, encounters, items, and clues
   * @param {Object} area - Area object to enrich
   * @param {Object} context - Area context { roomType, isStart, isBoss, isTreasure, roomNumber, totalRooms, connectedRooms }
   * @returns {Object} - Enriched area
   */
  enrichArea(area, context) {
    // 1. Assign location FIRST (before other content)
    if (!area.location) {
      area.location = this.selectLocationByAffinity(area, context);
      // Set location name if we found one
      if (area.location) {
        const locationTemplate = this.assets.locations[area.location];
        if (locationTemplate && locationTemplate.name) {
          area.locationName = locationTemplate.name;
        }
      }
    }

    // 2. Set name to match locationName (for backward compatibility)
    // Prefer locationName from template, fall back to generated name only if needed
    if (!area.name || area.name.includes('Unknown')) {
      area.name = area.locationName || this.generateAreaName(area, context);
    }

    // 3. Generate description (can incorporate location info)
    if (!area.description || area.description === 'A standard sector of the system.') {
      area.description = this.generateAreaDescription(area, context);
    }

    // 4. Initialize metadata if not present
    if (!area.metadata) {
      area.metadata = {};
    }

    // 5. Add encounters (now using affinity to assigned location)
    area.metadata.encounters = this.selectEncountersByAffinity(area, context);

    // 6. Add items (now using affinity to location + encounter)
    area.metadata.items = this.selectItemsByAffinity(area, context);

    // 7. Add clues (now using affinity to location)
    area.metadata.clues = this.selectCluesByAffinity(area, context);

    // 8. Set features
    area.metadata.features = this.generateFeatures(area, context);

    return area;
  }

  /**
   * Generate area name from templates or procedurally
   */
  generateAreaName(area, context) {
    const themeId = this.theme.id || 'terminal';
    const roomType = area.type || 'normal';

    // Try to find matching location template
    const locationTemplates = this.getLocationTemplatesByTheme(themeId);
    const template = randomChoice(this.rng, locationTemplates);

    if (template && template.namePattern) {
      return this.fillNamePattern(template.namePattern, context);
    }

    // Fallback: use simple type-based names
    const typeNames = {
      start: {
        terminal: 'System Entry Point',
        void: 'Void Threshold',
        digital: 'Digital Gateway',
        backrooms: 'Yellow Entrance',
        glitch: 'Reality Anchor Point',
        lovecraftian: 'Eldritch Gateway'
      },
      boss: {
        terminal: 'Core Processing Unit',
        void: 'Void Singularity',
        digital: 'Central Mainframe',
        backrooms: 'The Deep Archives',
        glitch: 'Null Space Core',
        lovecraftian: 'Temple of the Old Ones'
      },
      treasure: {
        terminal: 'Data Vault',
        void: 'Void Cache',
        digital: 'Archive Chamber',
        backrooms: 'Supply Cache',
        glitch: 'Reality Fragment',
        lovecraftian: 'Ritual Chamber'
      },
      normal: {
        terminal: `Processing Node ${context.roomNumber}`,
        void: `Void Fragment ${context.roomNumber}`,
        digital: `Data Sector ${context.roomNumber}`,
        backrooms: `Yellow Office ${context.roomNumber}`,
        glitch: `Corrupted Node ${context.roomNumber}`,
        lovecraftian: `Temple Chamber ${context.roomNumber}`
      }
    };

    return typeNames[roomType]?.[themeId] || typeNames.normal[themeId] || `Room ${context.roomNumber}`;
  }

  /**
   * Generate area description from templates or procedurally
   */
  generateAreaDescription(area, context) {
    const themeId = this.theme.id || 'terminal';
    const roomType = area.type || 'normal';

    // Try to find matching location template
    const locationTemplates = this.getLocationTemplatesByTheme(themeId);
    const template = randomChoice(this.rng, locationTemplates);

    let baseDescription = '';

    if (template && template.descriptionPatterns && template.descriptionPatterns.length > 0) {
      baseDescription = randomChoice(this.rng, template.descriptionPatterns);
    } else {
      // Fallback: generic descriptions
      const typeDescriptions = {
        start: 'You have entered the dungeon. The way forward awaits.',
        boss: 'A powerful presence emanates from this chamber. The final challenge awaits.',
        treasure: 'Something valuable glints in the shadows. Fortune favors the bold.',
        normal: 'A standard chamber. Danger may lurk around every corner.'
      };
      baseDescription = typeDescriptions[roomType] || typeDescriptions.normal;
    }

    // Add adjacency context (30% chance)
    if (context.connectedRooms && context.connectedRooms.length > 0 && this.rng() < 0.3) {
      const adjacencyText = this.generateAdjacencyContext(context.connectedRooms);
      if (adjacencyText) {
        baseDescription += ' ' + adjacencyText;
      }
    }

    return baseDescription;
  }

  /**
   * Generate dynamic adjacency context based on connected rooms
   * @param {Array} connectedRooms - Array of {direction, room} objects
   * @returns {string} - Adjacency flavor text
   */
  generateAdjacencyContext(connectedRooms) {
    const hints = [];

    for (const { direction, room } of connectedRooms) {
      // Skip if no room location data
      if (!room.location) continue;

      // Find location template for connected room
      const locationTemplate = this.assets.locations[room.location];
      if (!locationTemplate) continue;

      // Check for adjacency hints
      const adjacencyHints = locationTemplate.adjacencyHints;
      if (!adjacencyHints) continue;

      // Randomly select hint type (visual, auditory, or olfactory)
      const hintTypes = ['visual', 'auditory', 'olfactory'].filter(
        type => adjacencyHints[type] && adjacencyHints[type].length > 0
      );

      if (hintTypes.length === 0) continue;

      const selectedType = randomChoice(this.rng, hintTypes);
      const hintOptions = adjacencyHints[selectedType];
      const hint = randomChoice(this.rng, hintOptions);

      // Format with direction
      const directionText = this.formatDirection(direction);
      hints.push(`To the ${directionText}, ${hint}.`);

      // Only add one hint to avoid overwhelming the description
      break;
    }

    return hints.join(' ');
  }

  /**
   * Format direction for readability
   */
  formatDirection(direction) {
    const directionMap = {
      north: 'NORTH',
      south: 'SOUTH',
      east: 'EAST',
      west: 'WEST',
      up: 'ABOVE',
      down: 'BELOW'
    };
    return directionMap[direction] || direction.toUpperCase();
  }

  /**
   * Select encounters for the area
   */
  selectEncounters(area, context) {
    const roomType = area.type || 'normal';
    const themeId = this.theme.id || 'terminal';

    // Boss rooms ALWAYS get boss encounter
    if (context.isBoss) {
      const bossEncounters = this.getEncountersByType('boss', themeId);
      if (bossEncounters.length > 0) {
        const boss = randomChoice(this.rng, bossEncounters);
        return [{ id: boss.id, defeated: false }];
      }
    }

    // Start, Exit, and Treasure rooms NEVER get encounters
    if (context.isStart || context.isExit || context.isTreasure || roomType === 'exit' || roomType === 'treasure') {
      return [];
    }

    // Calculate encounter chance based on room depth
    const depthRatio = context.roomNumber / context.totalRooms;
    let encounterChance = 0.3; // Base 30%

    // Reduce encounters near boss (85%+) to allow player to prepare
    if (depthRatio > 0.85) {
      encounterChance = 0.2; // Very late game (near boss): 20%
    } else if (depthRatio > 0.7) {
      encounterChance = 0.5; // Late game: 50% (reduced from 60%)
    } else if (depthRatio > 0.3) {
      encounterChance = 0.4; // Mid game: 40% (reduced from 45%)
    }

    // Roll for encounter
    if (this.rng() > encounterChance) {
      return [];
    }

    // Select encounter type based on depth
    let encounterType = 'monster';
    if (depthRatio > 0.7 && this.rng() < 0.3) {
      encounterType = 'elite'; // 30% chance for elite in late game
    }

    const encounters = this.getEncountersByType(encounterType, themeId);
    if (encounters.length > 0) {
      const encounter = randomChoice(this.rng, encounters);
      return [{ id: encounter.id, defeated: false }];
    }

    return [];
  }

  /**
   * Select items for the area
   */
  selectItems(area, context) {
    const roomType = area.type || 'normal';
    const themeId = this.theme.id || 'terminal';

    // Start, Exit, and Boss rooms NEVER get items
    // Start/Exit: only location descriptions
    // Boss: focus on the boss encounter only
    if (context.isStart || context.isExit || context.isBoss ||
        roomType === 'start' || roomType === 'exit' || roomType === 'boss') {
      return [];
    }

    // Treasure rooms get valuable items
    if (context.isTreasure) {
      const treasureItems = this.getItemsByType(['treasure', 'artifact', 'key_item'], themeId);
      if (treasureItems.length > 0) {
        const count = 1 + Math.floor(this.rng() * 2); // 1-2 items
        const items = [];
        for (let i = 0; i < count; i++) {
          const item = randomChoice(this.rng, treasureItems);
          items.push({ id: item.id, taken: false });
        }
        return items;
      }
    }


    // Normal rooms: 30% chance for item
    if (this.rng() > 0.3) {
      return [];
    }

    // Select random consumable or material
    const commonItems = this.getItemsByType(['consumable', 'material', 'tool'], themeId);
    if (commonItems.length > 0) {
      const item = randomChoice(this.rng, commonItems);
      return [{ id: item.id, taken: false }];
    }

    return [];
  }

  /**
   * Select clues for environmental storytelling
   */
  selectClues(area, context) {
    const roomType = area.type || 'normal';

    // Start, Exit, Treasure, and Boss rooms NEVER get clues
    // Boss rooms should focus solely on the boss encounter
    if (context.isStart || context.isExit || context.isTreasure || context.isBoss ||
        roomType === 'start' || roomType === 'exit' || roomType === 'treasure' || roomType === 'boss') {
      return [];
    }

    // 30% of other rooms get clues
    if (this.rng() > 0.3) {
      return [];
    }

    const themeId = this.theme.id || 'terminal';
    const clues = this.getCluesByTheme(themeId);

    if (clues.length > 0) {
      const clue = randomChoice(this.rng, clues);
      return [{
        id: clue.id,
        name: clue.name,
        description: clue.description,
        triggerPhrases: this.generateTriggerPhrases(clue),
        revealed: false
      }];
    }

    return [];
  }

  /**
   * Select location by affinity to room role, depth, and size
   * @param {Object} area - Area object
   * @param {Object} context - Room context
   * @returns {string|null} - Location ID or null
   */
  selectLocationByAffinity(area, context) {
    const themeId = this.theme.id || 'terminal';
    const locations = this.getLocationTemplatesByTheme(themeId);

    if (locations.length === 0) return null;

    // Filter out already used locations
    const availableLocations = locations.filter(loc => !this.usedLocations.has(loc.id));

    // If all locations are used, allow reuse but log it
    if (availableLocations.length === 0) {
      console.log(`⚠️  All ${themeId} locations used, allowing duplicates`);
      availableLocations.push(...locations);
    }

    // Calculate affinity scores for each available location
    const scoredLocations = availableLocations.map(loc => ({
      location: loc,
      score: this.calculateLocationAffinityScore(loc, area, context)
    }));

    // Sort by score (highest first)
    scoredLocations.sort((a, b) => b.score - a.score);

    // Get top candidates (within 5 points of best score for variety)
    const bestScore = scoredLocations[0].score;
    const candidates = scoredLocations.filter(s => s.score >= bestScore - 5);

    // Randomly select from top candidates
    const selected = randomChoice(this.rng, candidates);

    // Track this location as used
    if (selected && selected.location.id) {
      this.usedLocations.add(selected.location.id);
      console.log(`📍 Selected location: ${selected.location.name || selected.location.id} (${this.usedLocations.size} unique locations used)`);
    }

    return selected ? selected.location.id : null;
  }

  /**
   * Calculate affinity score for a location
   */
  calculateLocationAffinityScore(location, area, context) {
    let score = 0;
    const roomType = area.type || 'normal';
    const depthRatio = context.roomNumber / context.totalRooms;
    const depth = depthRatio > 0.7 ? 'late' : depthRatio > 0.3 ? 'mid' : 'early';

    // +15 points: Room role match (boss location for boss room)
    if (location.preferredRoomRoles && location.preferredRoomRoles.includes(roomType)) {
      score += 15;
    }

    // Size matching for ALL areas (calculate area size from rect)
    const areaSize = this.calculateAreaSize(area);
    const locationSize = location.size || 'medium'; // Default to medium if not specified

    // +10 points: Exact size match
    if (areaSize === locationSize) {
      score += 10;
    }
    // +5 points: Adjacent size match (small<->medium, medium<->large, large<->xl)
    else if (
      (areaSize === 'small' && locationSize === 'medium') ||
      (areaSize === 'medium' && (locationSize === 'small' || locationSize === 'large')) ||
      (areaSize === 'large' && (locationSize === 'medium' || locationSize === 'xl')) ||
      (areaSize === 'xl' && locationSize === 'large')
    ) {
      score += 5;
    }
    // -5 points: Size mismatch (small area with large location, etc.)
    else if (
      (areaSize === 'small' && (locationSize === 'large' || locationSize === 'xl')) ||
      (areaSize === 'xl' && (locationSize === 'small' || locationSize === 'medium')) ||
      ((areaSize === 'medium' || areaSize === 'large') && Math.abs(this.sizeToNumber(areaSize) - this.sizeToNumber(locationSize)) > 1)
    ) {
      score -= 5;
    }

    // Base variety score (1-3 random points for natural variation)
    score += Math.floor(this.rng() * 3) + 1;

    return score;
  }

  /**
   * Calculate area size category from rect dimensions
   * @param {Object} area - Area with rect { w, h }
   * @returns {string} - Size category: 'small', 'medium', 'large', 'xl'
   */
  calculateAreaSize(area) {
    if (!area.rect) return 'medium';

    const area_size = area.rect.w * area.rect.h;

    // Size thresholds based on typical dungeon area dimensions
    if (area_size <= 48) return 'small';      // 6x6 or smaller
    if (area_size <= 80) return 'medium';     // 8x8 or smaller
    if (area_size <= 120) return 'large';     // 10x10 or smaller
    return 'xl';                              // Larger than 10x10
  }

  /**
   * Convert size string to number for comparison
   */
  sizeToNumber(size) {
    const sizeMap = { small: 0, medium: 1, large: 2, xl: 3 };
    return sizeMap[size] || 1;
  }

  /**
   * Select encounters by affinity to assigned location
   */
  selectEncountersByAffinity(area, context) {
    const roomType = area.type || 'normal';
    const themeId = this.theme.id || 'terminal';

    // Boss rooms ALWAYS get boss encounter
    if (context.isBoss) {
      // Try affinity-based selection first
      if (area.location) {
        const locationTemplate = this.assets.locations[area.location];
        if (locationTemplate && locationTemplate.preferredEncounters && locationTemplate.preferredEncounters.length > 0) {
          // Check if any preferred encounters exist and are bosses
          for (const encId of locationTemplate.preferredEncounters) {
            const encounter = this.assets.encounters[encId];
            if (encounter && encounter.type === 'boss' && (encounter.theme === themeId || encounter.theme === 'any')) {
              console.log(`✨ Affinity match: ${encounter.name} → ${locationTemplate.name}`);
              return [{ id: encounter.id, defeated: false }];
            }
          }
        }
      }

      // Fallback to themed boss
      const bossEncounters = this.getEncountersByType('boss', themeId);
      if (bossEncounters.length > 0) {
        const boss = randomChoice(this.rng, bossEncounters);
        return [{ id: boss.id, defeated: false }];
      }
    }

    // Start, Exit, and Treasure rooms NEVER get encounters
    if (context.isStart || context.isExit || context.isTreasure || roomType === 'exit' || roomType === 'treasure') {
      return [];
    }

    // Calculate encounter chance based on room depth
    const depthRatio = context.roomNumber / context.totalRooms;
    let encounterChance = 0.3; // Base 30%

    // Reduce encounters near boss (85%+) to allow player to prepare
    if (depthRatio > 0.85) {
      encounterChance = 0.2; // Very late game (near boss): 20%
    } else if (depthRatio > 0.7) {
      encounterChance = 0.5; // Late game: 50% (reduced from 60%)
    } else if (depthRatio > 0.3) {
      encounterChance = 0.4; // Mid game: 40% (reduced from 45%)
    }

    // Roll for encounter
    if (this.rng() > encounterChance) {
      return [];
    }

    // Try affinity-based selection first
    if (area.location) {
      const encounter = this.selectEncounterByLocationAffinity(area.location, depthRatio, themeId);
      if (encounter) {
        console.log(`✨ Affinity match: ${encounter.name} in ${this.assets.locations[area.location]?.name || area.location}`);
        return [{ id: encounter.id, defeated: false }];
      }
    }

    // Fallback to original random selection
    let encounterType = 'monster';
    if (depthRatio > 0.7 && this.rng() < 0.3) {
      encounterType = 'elite';
    }

    const encounters = this.getEncountersByType(encounterType, themeId);
    if (encounters.length > 0) {
      const encounter = randomChoice(this.rng, encounters);
      return [{ id: encounter.id, defeated: false }];
    }

    return [];
  }

  /**
   * Select encounter by affinity to location
   */
  selectEncounterByLocationAffinity(locationId, depthRatio, themeId) {
    const depth = depthRatio > 0.7 ? 'late' : depthRatio > 0.3 ? 'mid' : 'early';
    const encounterType = (depthRatio > 0.7 && this.rng() < 0.3) ? 'elite' : 'monster';

    // Get all encounters of the right type and theme
    const candidates = this.getEncountersByType(encounterType, themeId);
    if (candidates.length === 0) return null;

    // Score each encounter by affinity
    const scoredEncounters = candidates.map(enc => ({
      encounter: enc,
      score: this.calculateEncounterAffinityScore(enc, locationId, depth)
    }));

    // Sort by score
    scoredEncounters.sort((a, b) => b.score - a.score);

    // If best score is 10+, use affinity matching
    if (scoredEncounters[0].score >= 10) {
      // Get top candidates (within 5 points)
      const bestScore = scoredEncounters[0].score;
      const topCandidates = scoredEncounters.filter(s => s.score >= bestScore - 5);
      const selected = randomChoice(this.rng, topCandidates);
      return selected.encounter;
    }

    // Otherwise fall back to random
    return null;
  }

  /**
   * Calculate encounter affinity score
   */
  calculateEncounterAffinityScore(encounter, locationId, depth) {
    let score = 0;

    // +15 points: Exact location match
    if (encounter.preferredLocations && encounter.preferredLocations.includes(locationId)) {
      score += 15;
    }

    // +5 points: Depth match
    if (encounter.preferredDepth === depth || encounter.preferredDepth === 'any') {
      score += 5;
    }

    // -50 points: Avoid location
    if (encounter.avoidLocations && encounter.avoidLocations.includes(locationId)) {
      score -= 50;
    }

    return score;
  }

  /**
   * Select items by affinity to location and encounter
   * Now includes guaranteed progression items based on depth
   */
  selectItemsByAffinity(area, context) {
    const roomType = area.type || 'normal';
    const themeId = this.theme.id || 'terminal';

    // Start and Exit rooms NEVER get items
    if (context.isStart || context.isExit || roomType === 'start' || roomType === 'exit') {
      return [];
    }

    // Boss rooms CAN get items now (removed from exclusion)
    // This allows pre-boss preparation items
    if (context.isBoss || roomType === 'boss') {
      // Place preparation items for the boss fight
      return this.selectBossPreparationItems(area, context, themeId);
    }

    // Treasure rooms get valuable items (affinity-aware)
    if (context.isTreasure) {
      return this.selectTreasureItemsByAffinity(area, themeId);
    }

    // Check if this room should have guaranteed progression items
    const progressionItem = this.selectGuaranteedProgressionItem(area, context, themeId);
    if (progressionItem) {
      console.log(`🎯 Guaranteed progression: ${progressionItem.name} (depth ${(context.roomNumber / context.totalRooms).toFixed(2)})`);
      return [{ id: progressionItem.id, taken: false }];
    }

    // Normal rooms: 40% chance for item (increased from 30%)
    if (this.rng() > 0.4) {
      return [];
    }

    // Try affinity-based selection
    if (area.location || (area.metadata?.encounters && area.metadata.encounters.length > 0)) {
      const item = this.selectItemByAffinity(area, themeId);
      if (item) {
        console.log(`✨ Affinity match: ${item.name} in ${this.assets.locations[area.location]?.name || area.location}`);
        return [{ id: item.id, taken: false }];
      }
    }

    // Fallback to random consumable/material
    const commonItems = this.getItemsByType(['consumable', 'material', 'tool'], themeId);
    if (commonItems.length > 0) {
      const item = randomChoice(this.rng, commonItems);
      return [{ id: item.id, taken: false }];
    }

    return [];
  }

  /**
   * Select guaranteed progression items based on depth
   * Ensures player has minimum required gear by game stage
   */
  selectGuaranteedProgressionItem(area, context, themeId) {
    const depthRatio = context.roomNumber / context.totalRooms;

    // Track what's already been placed (use a class-level tracker)
    if (!this.progressionTracker) {
      this.progressionTracker = {
        weaponPlaced: false,
        armorPlaced: false,
        healingPlaced: false,
        powerWeaponPlaced: false,
        fullHealPlaced: false
      };
    }

    // Early game (0-0.3): Weapon upgrade if not yet placed
    if (depthRatio <= 0.3 && !this.progressionTracker.weaponPlaced) {
      const weapons = this.getItemsByType(['weapon'], themeId)
        .filter(w => w.damage && this.parseDamageFormula(w.damage).max >= 6); // At least 1d8 or equivalent

      if (weapons.length > 0) {
        this.progressionTracker.weaponPlaced = true;
        return randomChoice(this.rng, weapons);
      }
    }

    // Mid game (0.3-0.5): Armor if not yet placed
    if (depthRatio > 0.3 && depthRatio <= 0.5 && !this.progressionTracker.armorPlaced) {
      const armor = this.getItemsByType(['armor'], themeId)
        .filter(a => a.bonus >= 2); // At least +2 AC

      if (armor.length > 0) {
        this.progressionTracker.armorPlaced = true;
        return randomChoice(this.rng, armor);
      }
    }

    // Mid game (0.5-0.7): Healing item if not yet placed
    if (depthRatio > 0.5 && depthRatio <= 0.7 && !this.progressionTracker.healingPlaced) {
      const healing = this.getItemsByType(['consumable'], themeId)
        .filter(h => h.effect === 'heal' && h.value && h.value !== 'full_heal');

      if (healing.length > 0) {
        this.progressionTracker.healingPlaced = true;
        return randomChoice(this.rng, healing);
      }
    }

    // Late game (0.7-0.85): Powerful weapon if not yet placed
    if (depthRatio > 0.7 && depthRatio <= 0.85 && !this.progressionTracker.powerWeaponPlaced) {
      const powerWeapons = this.getItemsByType(['weapon'], themeId)
        .filter(w => w.damage && this.parseDamageFormula(w.damage).max >= 12); // At least 2d6 or equivalent

      if (powerWeapons.length > 0) {
        this.progressionTracker.powerWeaponPlaced = true;
        return randomChoice(this.rng, powerWeapons);
      }
    }

    // Very late game (0.85+): Full heal before boss if not yet placed
    if (depthRatio > 0.85 && !this.progressionTracker.fullHealPlaced) {
      const fullHeals = this.getItemsByType(['consumable'], themeId)
        .filter(h => h.effect === 'heal' && h.value === 'full_heal');

      if (fullHeals.length > 0) {
        this.progressionTracker.fullHealPlaced = true;
        return randomChoice(this.rng, fullHeals);
      }
    }

    return null;
  }

  /**
   * Select boss preparation items
   * Places 1-2 powerful items in the boss room before the fight
   */
  selectBossPreparationItems(area, context, themeId) {
    const items = [];

    // Always try to place a powerful weapon
    const powerWeapons = this.getItemsByType(['weapon'], themeId)
      .filter(w => w.damage && this.parseDamageFormula(w.damage).max >= 12);

    if (powerWeapons.length > 0) {
      const weapon = randomChoice(this.rng, powerWeapons);
      items.push({ id: weapon.id, taken: false });
      console.log(`⚔️  Boss prep: ${weapon.name}`);
    }

    // 70% chance to also place a full heal or armor
    if (this.rng() < 0.7) {
      const supportItems = [
        ...this.getItemsByType(['consumable'], themeId).filter(h => h.effect === 'heal' && h.value === 'full_heal'),
        ...this.getItemsByType(['armor'], themeId).filter(a => a.bonus >= 3)
      ];

      if (supportItems.length > 0) {
        const support = randomChoice(this.rng, supportItems);
        items.push({ id: support.id, taken: false });
        console.log(`🛡️  Boss prep: ${support.name}`);
      }
    }

    return items;
  }

  /**
   * Parse damage formula to get max potential damage
   * Examples: "1d4" -> {max: 4}, "2d8" -> {max: 16}, "1d8+1" -> {max: 9}
   */
  parseDamageFormula(formula) {
    const match = formula.match(/(\d+)d(\d+)([+-]\d+)?/);
    if (!match) return { max: 0 };

    const [, numDice, diceSize, modifier] = match;
    const max = parseInt(numDice) * parseInt(diceSize) + (modifier ? parseInt(modifier) : 0);

    return { max };
  }

  /**
   * Reset progression tracker (call when starting a new map)
   */
  resetProgressionTracker() {
    this.progressionTracker = {
      weaponPlaced: false,
      armorPlaced: false,
      healingPlaced: false,
      powerWeaponPlaced: false,
      fullHealPlaced: false
    };
  }

  /**
   * Select treasure items by affinity
   */
  selectTreasureItemsByAffinity(area, themeId) {
    const treasureItems = this.getItemsByType(['treasure', 'artifact', 'key_item'], themeId);
    if (treasureItems.length === 0) return [];

    const count = 1 + Math.floor(this.rng() * 2); // 1-2 items
    const items = [];

    // Try to get items with affinity first
    const affinityItems = treasureItems.filter(item => {
      if (!area.location) return false;
      return item.preferredLocations && item.preferredLocations.includes(area.location);
    });

    for (let i = 0; i < count; i++) {
      let item;
      if (affinityItems.length > 0 && this.rng() < 0.7) {
        // 70% chance to use affinity item if available
        item = randomChoice(this.rng, affinityItems);
      } else {
        item = randomChoice(this.rng, treasureItems);
      }
      items.push({ id: item.id, taken: false });
    }

    return items;
  }

  /**
   * Select item by affinity to location/encounter
   */
  selectItemByAffinity(area, themeId) {
    const commonItems = this.getItemsByType(['consumable', 'material', 'tool'], themeId);
    if (commonItems.length === 0) return null;

    const encounterId = area.metadata?.encounters?.[0]?.id;

    // Score items by affinity
    const scoredItems = commonItems.map(item => ({
      item,
      score: this.calculateItemAffinityScore(item, area.location, encounterId)
    }));

    scoredItems.sort((a, b) => b.score - a.score);

    // If best score is 10+, use affinity
    if (scoredItems[0].score >= 10) {
      const bestScore = scoredItems[0].score;
      const topCandidates = scoredItems.filter(s => s.score >= bestScore - 5);
      const selected = randomChoice(this.rng, topCandidates);
      return selected.item;
    }

    return null;
  }

  /**
   * Calculate item affinity score
   */
  calculateItemAffinityScore(item, locationId, encounterId) {
    let score = 0;

    // +15 points: Location match
    if (locationId && item.preferredLocations && item.preferredLocations.includes(locationId)) {
      score += 15;
    }

    // +10 points: Encounter match (drops from specific boss)
    if (encounterId && item.preferredEncounters && item.preferredEncounters.includes(encounterId)) {
      score += 10;
    }

    return score;
  }

  /**
   * Select clues by affinity to location
   */
  selectCluesByAffinity(area, context) {
    const roomType = area.type || 'normal';

    // Start, Exit, Treasure, and Boss rooms NEVER get clues
    if (context.isStart || context.isExit || context.isTreasure || context.isBoss ||
        roomType === 'start' || roomType === 'exit' || roomType === 'treasure' || roomType === 'boss') {
      return [];
    }

    // 30% of other rooms get clues
    if (this.rng() > 0.3) {
      return [];
    }

    const themeId = this.theme.id || 'terminal';

    // Try affinity-based selection
    if (area.location) {
      const clue = this.selectClueByAffinity(area.location, themeId);
      if (clue) {
        console.log(`✨ Affinity match: ${clue.name} in ${this.assets.locations[area.location]?.name || area.location}`);
        return [{
          id: clue.id,
          name: clue.name,
          description: clue.description,
          triggerPhrases: this.generateTriggerPhrases(clue),
          revealed: false
        }];
      }
    }

    // Fallback to random clue
    const clues = this.getCluesByTheme(themeId);
    if (clues.length > 0) {
      const clue = randomChoice(this.rng, clues);
      return [{
        id: clue.id,
        name: clue.name,
        description: clue.description,
        triggerPhrases: this.generateTriggerPhrases(clue),
        revealed: false
      }];
    }

    return [];
  }

  /**
   * Select clue by affinity to location
   */
  selectClueByAffinity(locationId, themeId) {
    const clues = this.getCluesByTheme(themeId);
    if (clues.length === 0) return null;

    // Score clues by affinity
    const scoredClues = clues.map(clue => ({
      clue,
      score: this.calculateClueAffinityScore(clue, locationId)
    }));

    scoredClues.sort((a, b) => b.score - a.score);

    // If best score is 10+, use affinity
    if (scoredClues[0].score >= 10) {
      const bestScore = scoredClues[0].score;
      const topCandidates = scoredClues.filter(s => s.score >= bestScore - 5);
      const selected = randomChoice(this.rng, topCandidates);
      return selected.clue;
    }

    return null;
  }

  /**
   * Calculate clue affinity score
   */
  calculateClueAffinityScore(clue, locationId) {
    let score = 0;

    // +15 points: Preferred location match
    if (clue.preferredLocations && clue.preferredLocations.includes(locationId)) {
      score += 15;
    }

    // -50 points: Avoid location
    if (clue.avoidLocations && clue.avoidLocations.includes(locationId)) {
      score -= 50;
    }

    return score;
  }

  /**
   * Generate area features
   */
  generateFeatures(area, context) {
    const features = area.metadata?.features || {};

    // Determine if area is dark
    const depthRatio = context.roomNumber / context.totalRooms;

    // Start areas are never dark
    if (context.isStart) {
      features.isDark = false;
    } else {
      // Deeper areas more likely to be dark
      features.isDark = this.rng() < (0.2 + depthRatio * 0.3); // 20-50% based on depth
    }

    // Note: encounter and item info is derived from metadata.encounters/items arrays
    // Removed redundant hasEncounter, encounterId, hasItem, itemId flags

    // Boss and treasure areas
    features.isBossArea = context.isBoss;
    features.isTreasureArea = context.isTreasure;

    return features;
  }

  /**
   * Helper: Get location templates by theme
   */
  getLocationTemplatesByTheme(themeId) {
    const locations = [];
    for (const [id, loc] of Object.entries(this.assets.locations)) {
      if (id === '_meta') continue;
      if (id.startsWith('undefined')) continue; // Skip corrupted entries
      if (loc.theme === themeId || loc.theme === 'any') {
        locations.push(loc);
      }
    }
    return locations;
  }

  /**
   * Helper: Get encounters by type and theme
   */
  getEncountersByType(type, themeId) {
    const encounters = [];
    for (const [id, enc] of Object.entries(this.assets.encounters)) {
      if (id === '_meta') continue;
      if (id.startsWith('undefined')) continue; // Skip corrupted entries
      if (enc.type === type && (enc.theme === themeId || enc.theme === 'any')) {
        encounters.push(enc);
      }
    }
    return encounters;
  }

  /**
   * Helper: Get items by type and theme
   */
  getItemsByType(types, themeId) {
    const items = [];
    for (const [id, item] of Object.entries(this.assets.items)) {
      if (id === '_meta') continue;
      if (id.startsWith('undefined')) continue; // Skip corrupted entries
      if (types.includes(item.type) && (item.theme === themeId || item.theme === 'any')) {
        items.push(item);
      }
    }
    return items;
  }

  /**
   * Helper: Get clues by theme
   */
  getCluesByTheme(themeId) {
    const clues = [];
    for (const [id, clue] of Object.entries(this.assets.clues)) {
      if (id === '_meta') continue;
      if (id.startsWith('undefined')) continue; // Skip corrupted entries
      if (clue.theme === themeId || clue.theme === 'any') {
        clues.push(clue);
      }
    }
    return clues;
  }

  /**
   * Helper: Fill name pattern with variables
   */
  fillNamePattern(pattern, context) {
    return pattern
      .replace('{letter}', String.fromCharCode(65 + (context.roomNumber % 26)))
      .replace('{number}', String(context.roomNumber))
      .replace('{hexcode}', context.roomNumber.toString(16).toUpperCase().padStart(4, '0'))
      .replace('{aspect}', randomChoice(this.rng, ['Shadows', 'Whispers', 'Echoes', 'Void', 'Dreams']))
      .replace('{deity}', randomChoice(this.rng, ['Deep Ones', 'Outer Gods', 'Elder Things', 'Nameless One']))
      .replace('{section}', String.fromCharCode(65 + (context.roomNumber % 26)));
  }

  /**
   * Helper: Generate trigger phrases for clue examination
   */
  generateTriggerPhrases(clue) {
    const basePhrases = [];

    // Add name-based phrases if clue has a name
    if (clue.name) {
      const nameLower = clue.name.toLowerCase();
      basePhrases.push(
        `examine ${nameLower}`,
        `inspect ${nameLower}`,
        `look at ${nameLower}`
      );
    }

    // Add type-specific phrases
    if (clue.type === 'marking') {
      basePhrases.push(`examine stain`, `inspect marks`);
    } else if (clue.type === 'sound') {
      basePhrases.push(`listen`, `listen carefully`);
    } else if (clue.type === 'object') {
      basePhrases.push(`examine object`, `inspect item`);
    }

    // Fallback if no phrases were generated
    if (basePhrases.length === 0) {
      basePhrases.push(`examine clue`, `inspect clue`, `look at clue`);
    }

    return basePhrases;
  }
}

module.exports = AreaEnricher;
