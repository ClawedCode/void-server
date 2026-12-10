/**
 * Area placement using BSP + Poisson disk sampling
 * Combines structural grid (BSP) with organic distribution (Poisson)
 */

const { randomInt, randomChoice } = require('../core/rng');
const {
  overlapsAny,
  rectInBounds,
  rectCenter
} = require('../core/geometry');

/**
 * Binary Space Partition cell
 * @typedef {Object} BSPCell
 * @property {Object} bounds - {x, y, w, h}
 * @property {BSPCell|null} left - Left child
 * @property {BSPCell|null} right - Right child
 * @property {boolean} isLeaf - Whether this is a leaf node
 */

/**
 * Subdivide space using Binary Space Partitioning
 * @param {Object} bounds - {x, y, w, h}
 * @param {number} depth - Current recursion depth
 * @param {number} maxDepth - Maximum splits (3-5)
 * @param {function} rng - RNG function
 * @returns {BSPCell}
 */
function subdivideSpace(bounds, depth, maxDepth, rng) {
  const cell = {
    bounds,
    left: null,
    right: null,
    isLeaf: true
  };

  // Stop if max depth or too small
  if (depth >= maxDepth || bounds.w < 15 || bounds.h < 15) {
    return cell;
  }

  // Decide split direction (prefer longer axis)
  const splitVertical = bounds.w > bounds.h ? rng() > 0.3 : rng() > 0.7;

  let splitPos;
  if (splitVertical) {
    // Split along width - ensure minimum 10 units on each side
    const minPos = bounds.x + 10;
    const maxPos = bounds.x + bounds.w - 10;
    if (maxPos <= minPos) return cell;

    splitPos = randomInt(rng, minPos, maxPos);

    cell.left = subdivideSpace(
      { x: bounds.x, y: bounds.y, w: splitPos - bounds.x, h: bounds.h },
      depth + 1,
      maxDepth,
      rng
    );
    cell.right = subdivideSpace(
      { x: splitPos, y: bounds.y, w: bounds.x + bounds.w - splitPos, h: bounds.h },
      depth + 1,
      maxDepth,
      rng
    );
  } else {
    // Split along height - ensure minimum 10 units on each side
    const minPos = bounds.y + 10;
    const maxPos = bounds.y + bounds.h - 10;
    if (maxPos <= minPos) return cell;

    splitPos = randomInt(rng, minPos, maxPos);

    cell.left = subdivideSpace(
      { x: bounds.x, y: bounds.y, w: bounds.w, h: splitPos - bounds.y },
      depth + 1,
      maxDepth,
      rng
    );
    cell.right = subdivideSpace(
      { x: bounds.x, y: splitPos, w: bounds.w, h: bounds.y + bounds.h - splitPos },
      depth + 1,
      maxDepth,
      rng
    );
  }

  cell.isLeaf = false;
  return cell;
}

/**
 * Collect all leaf cells from BSP tree
 * @param {BSPCell} root
 * @returns {BSPCell[]}
 */
function collectLeafCells(root) {
  const leaves = [];

  function traverse(cell) {
    if (cell.isLeaf) {
      leaves.push(cell);
    } else {
      if (cell.left) traverse(cell.left);
      if (cell.right) traverse(cell.right);
    }
  }

  traverse(root);
  return leaves;
}

/**
 * Poisson disk sampling within a cell
 * Attempts to place multiple areas with minimum distance constraint
 * @param {Object} bounds - Cell bounds {x, y, w, h}
 * @param {number} minDist - Minimum distance between area centers
 * @param {number} maxAttempts - Max tries per area
 * @param {function} rng - RNG function
 * @param {number} minSize - Minimum area dimension
 * @param {number} maxSize - Maximum area dimension
 * @param {number} padding - Padding around areas
 * @param {Object[]} existingAreas - Areas already placed (to check global collisions)
 * @returns {Object[]} Array of area rectangles
 */
function poissonSample(bounds, minDist, maxAttempts, rng, minSize, maxSize, padding, existingAreas = []) {
  const areas = [];
  const activeList = [];

  // Start with random point in cell
  const firstArea = generateAreaInBounds(bounds, minSize, maxSize, padding, rng);
  if (firstArea && !overlapsAny(firstArea, existingAreas, padding)) {
    areas.push(firstArea);
    activeList.push(rectCenter(firstArea));
  }

  while (activeList.length > 0) {
    const idx = randomInt(rng, 0, activeList.length - 1);
    const point = activeList[idx];
    let found = false;

    for (let i = 0; i < maxAttempts; i++) {
      // Generate point in annulus around active point
      const angle = rng() * Math.PI * 2;
      const radius = minDist + rng() * minDist;
      const newX = Math.floor(point.x + Math.cos(angle) * radius);
      const newY = Math.floor(point.y + Math.sin(angle) * radius);

      // Try to place area centered at this point
      const areaW = randomInt(rng, minSize, maxSize);
      const areaH = randomInt(rng, minSize, maxSize);
      const newArea = {
        x: newX - Math.floor(areaW / 2),
        y: newY - Math.floor(areaH / 2),
        w: areaW,
        h: areaH
      };

      // Check if valid - must not overlap with local OR existing areas
      if (
        rectInBounds(newArea, bounds) &&
        !overlapsAny(newArea, areas, padding) &&
        !overlapsAny(newArea, existingAreas, padding)
      ) {
        areas.push(newArea);
        activeList.push(rectCenter(newArea));
        found = true;
        break;
      }
    }

    if (!found) {
      activeList.splice(idx, 1);
    }
  }

  return areas;
}

/**
 * Generate random area within bounds
 * @param {Object} bounds - {x, y, w, h}
 * @param {number} minSize
 * @param {number} maxSize
 * @param {number} padding
 * @param {function} rng
 * @returns {Object|null}
 */
function generateAreaInBounds(bounds, minSize, maxSize, padding, rng) {
  const areaW = randomInt(rng, minSize, maxSize);
  const areaH = randomInt(rng, minSize, maxSize);

  const maxX = bounds.x + bounds.w - areaW - padding;
  const maxY = bounds.y + bounds.h - areaH - padding;
  const minX = bounds.x + padding;
  const minY = bounds.y + padding;

  if (maxX < minX || maxY < minY) return null;

  return {
    x: randomInt(rng, minX, maxX),
    y: randomInt(rng, minY, maxY),
    w: areaW,
    h: areaH
  };
}

/**
 * Place areas using BSP + Poisson hybrid strategy (organic placement)
 * @param {Object} params - Generation parameters
 * @param {function} rng - RNG function
 * @returns {Object[]} Array of area rectangles
 */
function placeAreasOrganic(params, rng) {
  const { gridSize, areaConfig } = params;
  const { minSize, maxSize, count, padding } = areaConfig;

  // Step 1: BSP subdivision (3-5 splits based on desired area count)
  const bspDepth = count < 10 ? 3 : count < 20 ? 4 : 5;
  const bspRoot = subdivideSpace(
    { x: 0, y: 0, w: gridSize.w, h: gridSize.h },
    0,
    bspDepth,
    rng
  );

  // Step 2: Collect leaf cells
  const cells = collectLeafCells(bspRoot);

  // Step 3: Poisson sampling in each cell
  const allAreas = [];
  const areasPerCell = Math.ceil(count / cells.length);
  const minDist = (minSize + maxSize) / 2 + padding * 2;

  for (const cell of cells) {
    const cellAreas = poissonSample(
      cell.bounds,
      minDist,
      30, // Max attempts per point
      rng,
      minSize,
      maxSize,
      padding,
      allAreas // Pass existing areas to check global collisions
    );

    // Limit areas per cell for distribution
    allAreas.push(...cellAreas.slice(0, areasPerCell));

    if (allAreas.length >= count) break;
  }

  // Step 4: Shuffle and take desired count
  const shuffled = [...allAreas];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  return shuffled.slice(0, count);
}

/**
 * Place areas using template or organic strategy
 * @param {Object} params - Generation parameters
 * @param {function} rng - RNG function
 * @returns {Object[]|Object} Array of area rectangles OR {areas, corridors, metadata} for baseLayout
 */
function placeAreas(params, rng) {
  const strategy = params.placementStrategy || 'organic';

  // Template-based placement
  if (strategy === 'template') {
    const template = params.layoutTemplate;
    const { isBaseLayout } = require('./base-layout-loader');

    // Check if this is a visual baseLayout template
    if (isBaseLayout(template)) {
      const { loadBaseLayout, addVariationAreas, addVariationConnections } = require('./base-layout-loader');
      const { getTemplate } = require('./template-loader');
      let result = loadBaseLayout(template, params.gridSize);

      // Apply variations if configured
      const templateObj = getTemplate(template);
      if (templateObj.variations) {
        result = addVariationAreas(result, templateObj.variations, params.gridSize, rng);
        result = addVariationConnections(result, templateObj.variations, rng);
      }

      // Convert areas to have rect format and preserve type
      result.areas = result.areas.map(area => ({
        x: area.x,
        y: area.y,
        w: area.w,
        h: area.h,
        floor: area.floor,
        type: area.type,
        isBaseLayoutArea: true
      }));

      console.log(`📐 Loaded base layout template: ${template} (${result.areas.length} areas, ${result.corridors.length} corridors)`);
      return result;
    }

    // Parametric templates
    const layouts = require('./template-layouts');

    switch (template) {
      case 'mansion':
        return layouts.generateMansionLayout(params, rng);
      case 'manor':
        return layouts.generateManorLayout(params, rng);
      case 'dungeon':
        return layouts.generateDungeonLayout(params, rng);
      case 'hub_spoke':
        return layouts.generateHubSpokeLayout(params, rng);
      case 'adventure_dungeon':
        return layouts.generateAdventureDungeonLayout(params, rng);
      case 'organic':
        // Explicitly use organic placement
        break;
      default:
        console.warn(`⚠️  Unknown template: ${template}, falling back to organic`);
        // Fall through to organic
    }
  }

  // Organic placement (default)
  return placeAreasOrganic(params, rng);
}

module.exports = {
  placeAreas,
  subdivideSpace,
  collectLeafCells,
  poissonSample
};
