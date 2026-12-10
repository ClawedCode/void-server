/**
 * Geometry utilities for rectangle-based map generation
 */

/**
 * Check if two rectangles overlap
 * @param {Object} rect1 - {x, y, w, h}
 * @param {Object} rect2 - {x, y, w, h}
 * @returns {boolean}
 */
function rectsOverlap(rect1, rect2) {
  return !(
    rect1.x + rect1.w <= rect2.x ||
    rect2.x + rect2.w <= rect1.x ||
    rect1.y + rect1.h <= rect2.y ||
    rect2.y + rect2.h <= rect1.y
  );
}

/**
 * Check if rect overlaps with any in array
 * @param {Object} rect - Rectangle to check
 * @param {Array} rects - Array of rectangles
 * @param {number} padding - Additional spacing to enforce
 * @returns {boolean}
 */
function overlapsAny(rect, rects, padding = 0) {
  const padded = padding > 0 ? expandRect(rect, padding) : rect;

  for (const other of rects) {
    if (rectsOverlap(padded, other)) {
      return true;
    }
  }

  return false;
}

/**
 * Expand rectangle by padding on all sides
 * @param {Object} rect - {x, y, w, h}
 * @param {number} padding - Pixels to expand
 * @returns {Object} New expanded rectangle
 */
function expandRect(rect, padding) {
  return {
    x: rect.x - padding,
    y: rect.y - padding,
    w: rect.w + padding * 2,
    h: rect.h + padding * 2
  };
}

/**
 * Get center point of rectangle
 * @param {Object} rect - {x, y, w, h}
 * @returns {Object} {x, y}
 */
function rectCenter(rect) {
  return {
    x: rect.x + Math.floor(rect.w / 2),
    y: rect.y + Math.floor(rect.h / 2)
  };
}

/**
 * Check if point is inside rectangle
 * @param {Object} point - {x, y}
 * @param {Object} rect - {x, y, w, h}
 * @returns {boolean}
 */
function pointInRect(point, rect) {
  return (
    point.x >= rect.x &&
    point.x < rect.x + rect.w &&
    point.y >= rect.y &&
    point.y < rect.y + rect.h
  );
}

/**
 * Get Manhattan distance between two points
 * @param {Object} p1 - {x, y}
 * @param {Object} p2 - {x, y}
 * @returns {number}
 */
function manhattanDistance(p1, p2) {
  return Math.abs(p2.x - p1.x) + Math.abs(p2.y - p1.y);
}

/**
 * Get Euclidean distance between two points
 * @param {Object} p1 - {x, y}
 * @param {Object} p2 - {x, y}
 * @returns {number}
 */
function euclideanDistance(p1, p2) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Clamp value between min and max
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Check if rectangle is within bounds
 * @param {Object} rect - {x, y, w, h}
 * @param {Object} bounds - {w, h}
 * @returns {boolean}
 */
function rectInBounds(rect, bounds) {
  return (
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.x + rect.w <= bounds.w &&
    rect.y + rect.h <= bounds.h
  );
}

/**
 * Get intersection of two rectangles
 * @param {Object} rect1 - {x, y, w, h}
 * @param {Object} rect2 - {x, y, w, h}
 * @returns {Object|null} Intersection rect or null if no overlap
 */
function rectIntersection(rect1, rect2) {
  const x = Math.max(rect1.x, rect2.x);
  const y = Math.max(rect1.y, rect2.y);
  const w = Math.min(rect1.x + rect1.w, rect2.x + rect2.w) - x;
  const h = Math.min(rect1.y + rect1.h, rect2.y + rect2.h) - y;

  if (w <= 0 || h <= 0) return null;

  return { x, y, w, h };
}

module.exports = {
  rectsOverlap,
  overlapsAny,
  expandRect,
  rectCenter,
  pointInRect,
  manhattanDistance,
  euclideanDistance,
  clamp,
  rectInBounds,
  rectIntersection
};
