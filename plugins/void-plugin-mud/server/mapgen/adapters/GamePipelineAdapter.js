/**
 * GamePipelineAdapter
 * Converts new Level format to game map format
 */

const { rectCenter } = require('../core/geometry');

class GamePipelineAdapter {
  /**
   * Convert new Level to game map format (Level-based only)
   * @param {Object} level - New Level format
   * @param {Object} theme - Theme data
   * @returns {Object} Game map format with level data
   */
  static toGameMap(level, theme = {}) {
    const gridSize = Math.max(level.gridSize.w, level.gridSize.h);

    // Process level.areas with basic game metadata
    const enrichedAreas = {};

    for (const [areaId, area] of Object.entries(level.areas)) {
      const center = rectCenter(area.rect);

      enrichedAreas[areaId] = {
        ...area,
        center: [center.x, center.y]
      };
    }

    // Mark start location
    const startArea = Object.values(level.areas).find(area => area.type === 'start');
    const startAreaId = startArea ? Object.keys(level.areas).find(id => level.areas[id].type === 'start') : null;
    const startLocation = startArea ? rectCenter(startArea.rect) : null;

    // Assemble new format with embedded level
    const enrichedLevel = {
      ...level,
      areas: enrichedAreas
    };

    return {
      metadata: {
        theme: theme.id || 'terminal',
        generatedAt: new Date().toISOString(),
        seed: level.seed,
        gridSize,
        totalAreas: level.metrics.areaCount,
        startLocation: startLocation ? [startLocation.x, startLocation.y] : null,
        startArea: startAreaId
      },
      level: enrichedLevel
    };
  }

  /**
   * Extract Level format from game map (already in new format)
   * @param {Object} gameMap - Game map with level property
   * @returns {Object} Level format
   */
  static fromGameMap(gameMap) {
    if (!gameMap.level) {
      throw new Error('Game map does not contain level data');
    }
    return gameMap.level;
  }
}

module.exports = GamePipelineAdapter;
