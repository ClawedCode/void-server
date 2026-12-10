/**
 * Template-based layout generators
 * Each function returns array of area rectangles with conceptual anchor positions and metadata
 */

const { randomInt, randomChoice } = require('../core/rng');
const { overlapsAny, rectInBounds } = require('../core/geometry');
const { poissonSample } = require('./area-placer');
const {
  getTemplate,
  getSizeMultiplier,
  parsePosition,
  matchesPattern
} = require('./template-loader');

/**
 * Place anchor area at specific position
 * @param {number} x - X position (center)
 * @param {number} y - Y position (center)
 * @param {number} w - Width
 * @param {number} h - Height
 * @param {Object} gridSize - Grid bounds
 * @param {number} padding - Padding
 * @returns {Object|null} Area rectangle or null if invalid
 */
function placeAnchor(x, y, w, h, gridSize, padding) {
  const area = {
    x: Math.floor(x - w / 2),
    y: Math.floor(y - h / 2),
    w,
    h
  };

  // Ensure area is within bounds with padding
  if (!rectInBounds(area, { x: padding, y: padding, w: gridSize.w - padding * 2, h: gridSize.h - padding * 2 })) {
    return null;
  }

  return area;
}

/**
 * Generate layout from template configuration
 * @param {string} templateId - Template ID from templates.json
 * @param {Object} params - Generation parameters
 * @param {function} rng - RNG function
 * @returns {Object} { areas: [], metadata: { template, anchors, connections } }
 */
function generateFromTemplate(templateId, params, rng) {
  const template = getTemplate(templateId);
  if (!template) {
    throw new Error(`Template not found: ${templateId}`);
  }

  const { gridSize, areaConfig } = params;
  const { minSize, maxSize, count, padding } = areaConfig;
  const baseSize = (minSize + maxSize) / 2;

  const centerX = Math.floor(gridSize.w / 2);
  const centerY = Math.floor(gridSize.h / 2);

  const anchors = [];
  const anchorMetadata = [];

  // Process each anchor definition
  for (const anchorDef of template.anchors) {
    const anchorCount = anchorDef.count || 1;
    const size = getSizeMultiplier(anchorDef.size, baseSize);
    const position = parsePosition(anchorDef.position || 'center', gridSize);

    // Handle radial distribution (hub-spoke, wings)
    if (anchorDef.distribution === 'radial') {
      const radius = Math.min(gridSize.w, gridSize.h) * (anchorDef.radius || 0.35);

      for (let i = 0; i < anchorCount; i++) {
        const angle = (i / anchorCount) * Math.PI * 2;
        const x = position.x + Math.floor(Math.cos(angle) * radius);
        const y = position.y + Math.floor(Math.sin(angle) * radius);
        const area = placeAnchor(x, y, size, size, gridSize, padding);

        if (area && !overlapsAny(area, anchors, padding)) {
          area.anchorId = `${anchorDef.id}${anchorCount > 1 ? i + 1 : ''}`;
          area.anchorRole = anchorDef.role;
          if (anchorDef.floor !== undefined) area.floor = anchorDef.floor;
          anchors.push(area);
          anchorMetadata.push({ id: area.anchorId, role: area.anchorRole });
        }
      }
    }
    // Handle cluster distribution (attic areas, catacombs)
    else if (anchorDef.distribution === 'cluster') {
      const spread = 30;
      for (let i = 0; i < anchorCount; i++) {
        const offsetX = randomInt(rng, -spread, spread);
        const offsetY = randomInt(rng, -spread, spread);
        const x = position.x + offsetX;
        const y = position.y + offsetY;
        const area = placeAnchor(x, y, size, size, gridSize, padding);

        if (area && !overlapsAny(area, anchors, padding)) {
          area.anchorId = `${anchorDef.id}${anchorCount > 1 ? i + 1 : ''}`;
          area.anchorRole = anchorDef.role;
          if (anchorDef.floor !== undefined) area.floor = anchorDef.floor;
          anchors.push(area);
          anchorMetadata.push({ id: area.anchorId, role: area.anchorRole });
        }
      }
    }
    // Handle around distribution (positioned around center at cardinal/ordinal points)
    else if (anchorDef.distribution === 'around') {
      const radius = Math.min(gridSize.w, gridSize.h) * (anchorDef.radius || 0.25);
      const positions = [
        { dx: radius, dy: 0 }, // E
        { dx: -radius, dy: 0 }, // W
        { dx: radius * 0.7, dy: -radius * 0.7 }, // NE
        { dx: -radius * 0.7, dy: -radius * 0.7 }, // NW
        { dx: radius * 0.7, dy: radius * 0.7 }, // SE
        { dx: -radius * 0.7, dy: radius * 0.7 }, // SW
      ];

      for (let i = 0; i < Math.min(anchorCount, positions.length); i++) {
        const pos = positions[i];
        const x = position.x + Math.floor(pos.dx);
        const y = position.y + Math.floor(pos.dy);
        const area = placeAnchor(x, y, size, size, gridSize, padding);

        if (area && !overlapsAny(area, anchors, padding)) {
          area.anchorId = `${anchorDef.id}${anchorCount > 1 ? i + 1 : ''}`;
          area.anchorRole = anchorDef.role;
          if (anchorDef.floor !== undefined) area.floor = anchorDef.floor;
          anchors.push(area);
          anchorMetadata.push({ id: area.anchorId, role: area.anchorRole });
        }
      }
    }
    // Handle single fixed-position anchor
    else {
      const area = placeAnchor(position.x, position.y, size, size, gridSize, padding);
      if (area && !overlapsAny(area, anchors, padding)) {
        area.anchorId = anchorDef.id;
        area.anchorRole = anchorDef.role;
        if (anchorDef.floor !== undefined) area.floor = anchorDef.floor;
        anchors.push(area);
        anchorMetadata.push({ id: area.anchorId, role: area.anchorRole });
      }
    }
  }

  // Fill remaining space with procedural areas
  const fillPercentage = template.fillPercentage || 0.4;
  // fillPercentage determines what percentage of total areas should be organic fill
  // If fillPercentage = 0.6, and we want 15 total areas, we generate 9 organic areas (60% of 15)
  const organicAreaCount = Math.floor(count * fillPercentage);
  const fillCount = Math.max(0, organicAreaCount);

  const fillAreas = poissonSample(
    { x: 0, y: 0, w: gridSize.w, h: gridSize.h },
    baseSize + padding * 2,
    30,
    rng,
    minSize,
    maxSize,
    padding,
    anchors
  );

  fillAreas.forEach(area => { area.floor = area.floor || 0; });

  return {
    areas: [...anchors, ...fillAreas.slice(0, fillCount)],
    metadata: {
      template: templateId,
      anchors: anchorMetadata,
      connections: template.connections || []
    }
  };
}

/**
 * Mansion Layout (Backrooms theme)
 * - Grand entrance (south-center)
 * - Main hall (center, large)
 * - 4-6 wings radiating from hall
 * - Fill remaining space with Poisson sampling
 *
 * @param {Object} params - Generation parameters
 * @param {function} rng - RNG function
 * @returns {Object[]} Array of area rectangles
 */
function generateMansionLayout(params, rng) {
  return generateFromTemplate('mansion', params, rng);
}

/**
 * Eldritch Manor Layout (Lovecraftian theme)
 * - Ground floor (z=0): entrance, parlor, study, dining (linear)
 * - Attic (z=+1): 2-3 cramped areas
 * - Basement (z=-1): ritual chamber, catacombs
 * - Fill with additional areas
 *
 * @param {Object} params - Generation parameters
 * @param {function} rng - RNG function
 * @returns {Object[]} Array of area rectangles
 */
function generateManorLayout(params, rng) {
  return generateFromTemplate('manor', params, rng);
}

/**
 * Classic Dungeon Layout (Glitch/Terminal themes)
 * - Entrance corridor (linear from south)
 * - Main chamber (large central)
 * - 3-4 side chambers branching off main
 * - Boss area (north, single entrance)
 * - Fill with treasure/puzzle areas
 *
 * @param {Object} params - Generation parameters
 * @param {function} rng - RNG function
 * @returns {Object[]} Array of area rectangles
 */
function generateDungeonLayout(params, rng) {
  return generateFromTemplate('dungeon', params, rng);
}

/**
 * Hub-and-Spoke Layout (Void theme)
 * - Central hub (large, dead center)
 * - 6-8 spokes radiating at angles
 * - Mini-areas halfway along spokes
 * - Fill gaps with Poisson sampling
 *
 * @param {Object} params - Generation parameters
 * @param {function} rng - RNG function
 * @returns {Object[]} Array of area rectangles
 */
function generateHubSpokeLayout(params, rng) {
  return generateFromTemplate('hub_spoke', params, rng);
}

/**
 * Adventure Dungeon Layout
 * Classic linear progression: Start → Clue → Encounter → Item → Boss → Treasure → Exit
 * With optional branching side areas
 *
 * @param {Object} params - Generation parameters
 * @param {function} rng - RNG function
 * @returns {Object[]} Array of area rectangles
 */
function generateAdventureDungeonLayout(params, rng) {
  return generateFromTemplate('adventure_dungeon', params, rng);
}

module.exports = {
  generateFromTemplate,
  generateMansionLayout,
  generateManorLayout,
  generateDungeonLayout,
  generateHubSpokeLayout,
  generateAdventureDungeonLayout
};
