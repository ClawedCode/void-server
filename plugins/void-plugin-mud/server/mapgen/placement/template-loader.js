/**
 * Template loader and configuration manager
 * Reads template definitions from JSON and provides helper functions
 */

const fs = require('fs');

// Templates are cached per file; the most recently loaded file is the active
// set used by getTemplate/getAllTemplates.
const cacheByFile = new Map();
let activeFile = null;

/**
 * Load templates from file (cached per file) and make it the active set
 * @param {string} templatesFile - Absolute path to templates.json
 * @returns {Object} Templates configuration
 */
function loadTemplates(templatesFile) {
  if (typeof templatesFile !== 'string' || !templatesFile) {
    throw new Error('loadTemplates requires a templatesFile path');
  }
  if (!cacheByFile.has(templatesFile)) {
    cacheByFile.set(templatesFile, JSON.parse(fs.readFileSync(templatesFile, 'utf8')));
  }
  activeFile = templatesFile;
  return cacheByFile.get(templatesFile);
}

function activeTemplates() {
  if (!activeFile) {
    throw new Error('Templates not loaded: call loadTemplates(templatesFile) first');
  }
  return cacheByFile.get(activeFile);
}

/**
 * Get specific template by ID
 * @param {string} templateId
 * @returns {Object|null} Template configuration
 */
function getTemplate(templateId) {
  return activeTemplates().templates[templateId] || null;
}

/**
 * Get all available templates
 * @returns {Object[]} Array of template objects
 */
function getAllTemplates() {
  return Object.values(activeTemplates().templates);
}

/**
 * Reload templates from disk (clears cache for the file)
 * @param {string} [templatesFile] - Defaults to the active file
 */
function reloadTemplates(templatesFile = activeFile) {
  cacheByFile.delete(templatesFile);
  return loadTemplates(templatesFile);
}

/**
 * Get size multiplier for size string
 * @param {string} size - 'small' | 'medium' | 'large' | 'xlarge'
 * @param {number} baseSize - Base area size
 * @returns {number} Size in grid units
 */
function getSizeMultiplier(size, baseSize) {
  const multipliers = {
    small: 0.8,
    medium: 1.0,
    large: 1.5,
    xlarge: 2.0
  };
  return Math.floor(baseSize * (multipliers[size] || 1.0));
}

/**
 * Parse position spec to grid coordinates
 * @param {string|Object} position - 'center' | {x, y} (as fractions)
 * @param {{w: number, h: number}} gridSize
 * @returns {{x: number, y: number}}
 */
function parsePosition(position, gridSize) {
  if (position === 'center') {
    return {
      x: Math.floor(gridSize.w / 2),
      y: Math.floor(gridSize.h / 2)
    };
  }

  if (typeof position === 'object' && position.x !== undefined && position.y !== undefined) {
    return {
      x: Math.floor(position.x * gridSize.w),
      y: Math.floor(position.y * gridSize.h)
    };
  }

  // Default to center if invalid
  return {
    x: Math.floor(gridSize.w / 2),
    y: Math.floor(gridSize.h / 2)
  };
}

/**
 * Check if anchor ID matches pattern
 * @param {string} anchorId - Anchor ID (e.g., "spoke1", "spoke2")
 * @param {string} pattern - Pattern (e.g., "spoke*", "spoke1")
 * @returns {boolean}
 */
function matchesPattern(anchorId, pattern) {
  if (pattern === anchorId) return true;
  if (pattern.endsWith('*')) {
    const prefix = pattern.slice(0, -1);
    return anchorId.startsWith(prefix);
  }
  return false;
}

/**
 * Get forced connections for a template
 * @param {string} templateId
 * @returns {Array} Forced connection rules
 */
function getForcedConnections(templateId) {
  const template = getTemplate(templateId);
  if (!template || !template.connections) return [];

  return template.connections.filter(c => c.type === 'forced');
}

module.exports = {
  loadTemplates,
  getTemplate,
  getAllTemplates,
  reloadTemplates,
  getSizeMultiplier,
  parsePosition,
  matchesPattern,
  getForcedConnections
};
