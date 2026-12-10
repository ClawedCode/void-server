/**
 * Base Layout Loader - Loads concrete template layouts as-is
 * Unlike parametric templates, these are exact area/corridor definitions created visually
 */

const { getTemplate } = require('./template-loader');

/**
 * Load a base layout template
 * Returns the exact areas and corridors defined in the template
 * @param {string} templateId - Template ID from templates.json
 * @param {Object} gridSize - Grid bounds (for validation only)
 * @returns {Object} { areas: [], corridors: [], metadata: {} }
 */
function loadBaseLayout(templateId, gridSize) {
  const template = getTemplate(templateId);
  if (!template) {
    throw new Error(`Template not found: ${templateId}`);
  }

  if (!template.baseLayout) {
    throw new Error(`Template ${templateId} is not a base layout template (missing baseLayout)`);
  }

  const { baseLayout } = template;

  // Clone areas and corridors to avoid mutation
  const areas = JSON.parse(JSON.stringify(baseLayout.areas || []));
  const corridors = JSON.parse(JSON.stringify(baseLayout.corridors || []));

  // Validate areas are within bounds
  for (const area of areas) {
    if (area.x < 0 || area.y < 0 ||
        area.x + area.w > gridSize.w ||
        area.y + area.h > gridSize.h) {
      console.warn(`⚠️  Area ${area.id} in template ${templateId} exceeds grid bounds`);
    }
  }

  // Add default floor if not specified
  areas.forEach(area => {
    if (area.floor === undefined) area.floor = 0;
  });

  return {
    areas,
    corridors,
    metadata: {
      template: templateId,
      isBaseLayout: true,
      version: baseLayout.version || '1.0',
      created: baseLayout.created,
      author: baseLayout.author,
      description: template.description
    }
  };
}

/**
 * Check if template is a base layout (concrete) or parametric
 * @param {string} templateId - Template ID
 * @returns {boolean} True if base layout, false if parametric
 */
function isBaseLayout(templateId) {
  const template = getTemplate(templateId);
  return template && template.baseLayout !== undefined;
}

/**
 * Add variation areas to a base layout
 * Uses Poisson sampling to add extra areas that don't overlap with base layout
 * @param {Object} result - Base layout result { areas, corridors, metadata }
 * @param {Object} variations - Variation config { allowExtraAreas, maxExtraAreas }
 * @param {Object} gridSize - Grid bounds
 * @param {function} rng - RNG function
 * @returns {Object} Updated result with additional areas
 */
function addVariationAreas(result, variations, gridSize, rng) {
  if (!variations.allowExtraAreas || variations.maxExtraAreas === 0) {
    return result;
  }

  const { poissonSample } = require('./area-placer');
  const { randomInt } = require('../core/rng');

  // Convert base layout areas to rect format for overlap checking
  const existingAreas = result.areas.map(a => ({
    x: a.x,
    y: a.y,
    w: a.w,
    h: a.h
  }));

  const minSize = 5;
  const maxSize = 10;
  const padding = 2;
  const minDist = (minSize + maxSize) / 2 + padding * 2;

  // Sample additional areas
  const extraAreas = poissonSample(
    { x: 0, y: 0, w: gridSize.w, h: gridSize.h },
    minDist,
    30,
    rng,
    minSize,
    maxSize,
    padding,
    existingAreas
  );

  // Take up to maxExtraAreas
  const count = Math.min(extraAreas.length, variations.maxExtraAreas);
  const selected = extraAreas.slice(0, count);

  // Add to result with unique IDs
  const nextId = result.areas.length + 1;
  const newAreas = selected.map((rect, i) => ({
    id: `AV${nextId + i}`,
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    type: 'normal',
    floor: 0,
    isVariation: true
  }));

  result.areas.push(...newAreas);
  console.log(`🎲 Added ${newAreas.length} variation areas to base layout`);

  return result;
}

/**
 * Add variation connections to a base layout
 * Adds random loop connections between existing areas
 * @param {Object} result - Base layout result { areas, corridors, metadata }
 * @param {Object} variations - Variation config { allowExtraConnections, maxExtraConnections }
 * @param {function} rng - RNG function
 * @returns {Object} Updated result with additional corridors
 */
function addVariationConnections(result, variations, rng) {
  if (!variations.allowExtraConnections || variations.maxExtraConnections === 0) {
    return result;
  }

  const { randomChoice } = require('../core/rng');

  // Get all existing connections as pairs
  const existingPairs = new Set();
  result.corridors.forEach(c => {
    existingPairs.add(`${c.from}-${c.to}`);
    existingPairs.add(`${c.to}-${c.from}`);
  });

  // Identify exit areas (areas with anchorRole 'exit')
  const exitAreaIds = new Set(
    result.areas
      .filter(a => a.anchorRole === 'exit')
      .map(a => a.id)
  );

  // Find potential new connections (areas on same floor)
  // IMPORTANT: Exit areas should NOT be source nodes (from), but CAN be destination nodes (to)
  // This prevents orphaned areas beyond the exit
  const potentialConnections = [];
  for (let i = 0; i < result.areas.length; i++) {
    for (let j = i + 1; j < result.areas.length; j++) {
      const a1 = result.areas[i];
      const a2 = result.areas[j];

      // Skip if either area is an exit (exits should not lead to new connections)
      if (exitAreaIds.has(a1.id) || exitAreaIds.has(a2.id)) {
        continue;
      }

      if (a1.floor === a2.floor) {
        const pair = `${a1.id}-${a2.id}`;
        if (!existingPairs.has(pair)) {
          potentialConnections.push({ from: a1.id, to: a2.id, a1, a2 });
        }
      }
    }
  }

  // Add random connections up to max
  const count = Math.min(potentialConnections.length, variations.maxExtraConnections);
  const nextId = result.corridors.length + 1;

  for (let i = 0; i < count; i++) {
    const connection = randomChoice(rng, potentialConnections);
    if (!connection) break;

    // Remove from candidates
    const idx = potentialConnections.indexOf(connection);
    potentialConnections.splice(idx, 1);

    // Create simple straight corridor
    const { a1, a2 } = connection;
    const a1Center = { x: a1.x + Math.floor(a1.w / 2), y: a1.y + Math.floor(a1.h / 2) };
    const a2Center = { x: a2.x + Math.floor(a2.w / 2), y: a2.y + Math.floor(a2.h / 2) };

    const newCorridor = {
      id: `CV${nextId + i}`,
      from: connection.from,
      to: connection.to,
      points: [[a1Center.x, a1Center.y], [a2Center.x, a2Center.y]],
      connectionType: 'normal',
      isVariation: true
    };

    result.corridors.push(newCorridor);
  }

  if (count > 0) {
    console.log(`🎲 Added ${count} variation connections to base layout`);
  }

  return result;
}

module.exports = {
  loadBaseLayout,
  isBaseLayout,
  addVariationAreas,
  addVariationConnections
};
