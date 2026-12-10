/**
 * Type definitions and schema for map generation
 * Used for JSDoc type hints and validation
 */

/**
 * @typedef {Object} Point
 * @property {number} x
 * @property {number} y
 */

/**
 * @typedef {Object} Rect
 * @property {number} x - Top-left X coordinate
 * @property {number} y - Top-left Y coordinate
 * @property {number} w - Width
 * @property {number} h - Height
 */

/**
 * @typedef {Object} Area
 * @property {string} id - Unique area identifier (e.g., "R1", "R2")
 * @property {Rect} rect - Area dimensions and position
 * @property {string} type - Area type: "normal" | "start" | "boss" | "treasure" | "exit"
 * @property {Point[]} doors - Door positions on area perimeter
 * @property {number} [floor=0] - Floor level (0=ground, positive=upper, negative=lower/basement)
 * @property {Object} metadata - Additional area data (description, encounters, etc.)
 */

/**
 * @typedef {Object} Corridor
 * @property {string} id - Unique corridor identifier (e.g., "C1", "C2")
 * @property {Point[]} path - Polyline path (array of points)
 * @property {string} fromArea - Source area ID
 * @property {string} toArea - Target area ID
 * @property {string} type - Corridor type: "main" | "loop" | "secret"
 * @property {string} [connectionType='horizontal'] - Connection type: "horizontal" | "stairs-up" | "stairs-down" | "ladder-up" | "ladder-down"
 * @property {number} [fromFloor] - Source floor (for vertical connections)
 * @property {number} [toFloor] - Target floor (for vertical connections)
 */

/**
 * @typedef {Object} GraphNode
 * @property {string} id - Area ID
 * @property {Point} pos - Area center position
 */

/**
 * @typedef {Object} GraphEdge
 * @property {string} from - Source area ID
 * @property {string} to - Target area ID
 * @property {number} weight - Edge weight (typically distance)
 * @property {string} type - Edge type: "mst" | "loop" | "secret"
 */

/**
 * @typedef {Object} Graph
 * @property {GraphNode[]} nodes - All area nodes
 * @property {GraphEdge[]} edges - All connections
 */

/**
 * @typedef {Object} MapMetrics
 * @property {number} areaCount - Total areas
 * @property {number} corridorCount - Total corridors
 * @property {number} loops - Extra connections beyond MST
 * @property {number} deadEnds - Areas with only 1 connection
 * @property {number} secrets - Number of secret corridors
 * @property {number} density - Areas per 100 grid cells
 * @property {number} connectivity - Average connections per area
 */

/**
 * @typedef {Object} Level
 * @property {number} version - Schema version (2)
 * @property {number} seed - Generation seed
 * @property {{w: number, h: number}} gridSize - Map dimensions
 * @property {number} [floorCount=1] - Number of floors (1=single level, 2+=multi-level)
 * @property {Object.<string, Area>} areas - Area objects by ID
 * @property {Object.<string, Corridor>} corridors - Corridor objects by ID
 * @property {Graph} graph - Connectivity graph
 * @property {MapMetrics} metrics - Generation statistics
 */

/**
 * @typedef {Object} GenerationParams
 * @property {number} seed - Random seed
 * @property {{w: number, h: number}} gridSize - Map dimensions
 * @property {Object} areaConfig - Area placement settings
 * @property {number} areaConfig.minSize - Minimum area dimension
 * @property {number} areaConfig.maxSize - Maximum area dimension
 * @property {number} areaConfig.count - Target area count
 * @property {number} areaConfig.padding - Minimum spacing between areas
 * @property {Object} corridorConfig - Corridor routing settings
 * @property {number} corridorConfig.loops - Extra connections to add
 * @property {number} corridorConfig.secretChance - Probability of secret doors
 * @property {number} corridorConfig.meanderChance - Probability of corridor meander
 * @property {Object} [floorConfig] - Multi-floor settings (optional)
 * @property {number} [floorConfig.floors=1] - Number of floors
 * @property {number} [floorConfig.verticalConnectionChance=0.15] - Probability of vertical connections
 */

/**
 * Default generation parameters
 */
const DEFAULT_PARAMS = {
  gridSize: { w: 80, h: 60 },
  areaConfig: {
    minSize: 4,
    maxSize: 8,
    count: 20,
    padding: 1
  },
  corridorConfig: {
    loops: 3,
    secretChance: 0.1,
    meanderChance: 0.3
  }
};

/**
 * Area type weights for distribution
 * Note: exit is assigned explicitly during post-processing, not randomly
 */
const AREA_TYPE_WEIGHTS = {
  normal: 10,
  treasure: 2,
  exit: 0
};

/**
 * Validate Level structure
 * @param {Level} level
 * @returns {{valid: boolean, errors: string[]}}
 */
function validateLevel(level) {
  const errors = [];

  if (level.version !== 2) {
    errors.push(`Invalid version: ${level.version}`);
  }

  if (!Number.isInteger(level.seed)) {
    errors.push('Seed must be an integer');
  }

  if (!level.gridSize || level.gridSize.w <= 0 || level.gridSize.h <= 0) {
    errors.push('Invalid grid size');
  }

  if (!level.areas || Object.keys(level.areas).length === 0) {
    errors.push('No areas defined');
  }

  if (!level.graph || !level.graph.nodes || !level.graph.edges) {
    errors.push('Invalid graph structure');
  }

  // Check for start area
  const hasStart = Object.values(level.areas).some(area => area.type === 'start');
  if (!hasStart) {
    errors.push('No start area defined');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

module.exports = {
  DEFAULT_PARAMS,
  AREA_TYPE_WEIGHTS,
  validateLevel
};
