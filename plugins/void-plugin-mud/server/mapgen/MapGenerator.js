/**
 * Main Map Generator
 * Orchestrates area placement, graph connectivity, corridor routing, and cleanup
 */

const { createSeededRNG } = require('./core/rng');
const { DEFAULT_PARAMS, validateLevel } = require('./core/types');
const { placeAreas } = require('./placement/area-placer');
const { buildGraph } = require('./graph/graph-builder');
const { buildCorridors, simplifyPath } = require('./routing/corridor-router');
const { runCleanup } = require('./cleanup/post-process');
const { loadTemplates } = require('./placement/template-loader');

class MapGenerator {
  /**
   * @param {string} theme
   * @param {number|string} seed
   * @param {Object} customParams
   * @param {{templatesFile?: string}} options - templatesFile: path to templates.json (needed for template placement)
   */
  constructor(theme, seed, customParams = {}, { templatesFile } = {}) {
    if (templatesFile) loadTemplates(templatesFile);
    this.theme = theme;
    this.seed = seed;
    this.params = { ...DEFAULT_PARAMS, ...customParams };
    this.rng = createSeededRNG(seed);
  }

  /**
   * Generate complete level
   * @returns {Object} Level data
   */
  generate() {
    const gridStr = `${this.params.gridSize.w}×${this.params.gridSize.h}`;
    const floorStr = this.params.floorConfig ? `, ${this.params.floorConfig.floors} floors` : '';
    const secretStr = `, secret=${Math.round((this.params.corridorConfig.secretChance || 0) * 100)}%`;
    const stairStr = this.params.floorConfig?.verticalConnectionChance ? `, stairs=${Math.round(this.params.floorConfig.verticalConnectionChance * 100)}%` : '';
    console.log(`🎲 Generating map: seed=${this.seed}, grid=${gridStr}, areas=${this.params.areaConfig.count}, loops=${this.params.corridorConfig.loops}${floorStr}${secretStr}${stairStr}`);

    // Step 1: Place areas
    const placementResult = placeAreas(this.params, this.rng);

    // Check if this is a baseLayout template (returns {areas, corridors, metadata})
    let areaRects, templateMetadata, baseCorridors = null;
    const isBaseLayout = placementResult && placementResult.metadata && placementResult.metadata.isBaseLayout;

    if (isBaseLayout) {
      // BaseLayout: use exact areas and corridors from template
      areaRects = placementResult.areas;
      baseCorridors = placementResult.corridors;
      templateMetadata = placementResult.metadata;
      console.log(`📐 Using base layout: ${templateMetadata.template} (${areaRects.length} areas, ${baseCorridors.length} corridors)`);
    } else if (placementResult && placementResult.rooms && placementResult.metadata) {
      // Parametric template: generate corridors from metadata
      areaRects = placementResult.rooms;
      templateMetadata = placementResult.metadata;
      console.log(`📦 Placed ${areaRects.length} areas using template: ${templateMetadata.template}`);
    } else {
      // Organic placement (returns array of rects)
      areaRects = placementResult;
      templateMetadata = null;
      console.log(`📦 Placed ${areaRects.length} areas (organic)`);
    }

    if (areaRects.length === 0) {
      throw new Error('Failed to place any areas');
    }

    // Step 2: Convert to area objects with floor assignment
    const floors = this.params.floorConfig?.floors || 1;
    const areas = {};
    const areaList = areaRects.map((rect, i) => {
      const id = `R${i + 1}`;

      // Use floor from rect if specified (template placement), otherwise distribute evenly
      const floor = rect.floor !== undefined
        ? rect.floor
        : (floors > 1
          ? Math.floor((i / areaRects.length) * floors) - Math.floor(floors / 2)
          : 0);

      const area = {
        id,
        rect,
        type: rect.type || 'normal', // Use type from baseLayout if available
        doors: [],
        floor,
        anchorId: rect.anchorId, // Template anchor ID
        anchorRole: rect.anchorRole, // Template role
        metadata: {}
      };
      areas[id] = area;
      return area;
    });

    let corridors = {};
    let graph = null;

    if (isBaseLayout && baseCorridors) {
      // Step 3a: Use predefined corridors from baseLayout
      baseCorridors.forEach(corridor => {
        const path = corridor.points.map(p => ({ x: p[0], y: p[1] }));

        // Determine proper connectionType for rendering
        const fromArea = areas[corridor.from];
        const toArea = areas[corridor.to];
        const fromFloor = fromArea?.floor || 0;
        const toFloor = toArea?.floor || 0;

        let connectionType = corridor.connectionType || 'normal';
        // MapView expects 'horizontal' for same-floor corridors, not 'normal'
        if (connectionType === 'normal' && fromFloor === toFloor) {
          connectionType = 'horizontal';
        }

        corridors[corridor.id] = {
          ...corridor,
          fromArea: corridor.from,
          toArea: corridor.to,
          path,
          connectionType,
          isSecret: corridor.connectionType === 'secret'
        };

        // Add doors to areas based on corridor endpoints
        if (path.length >= 2) {
          const fromDoor = path[0];
          const toDoor = path[path.length - 1];

          if (areas[corridor.from]) {
            areas[corridor.from].doors.push(fromDoor);
          }
          if (areas[corridor.to]) {
            areas[corridor.to].doors.push(toDoor);
          }
        }
      });
      console.log(`🛤️  Using ${baseCorridors.length} predefined corridors from base layout`);

      // Build minimal graph from corridors for compatibility
      const edges = baseCorridors.map(c => ({
        from: c.from,
        to: c.to,
        forced: true
      }));
      const nodes = areaList.map(area => ({ id: area.id }));
      graph = { edges, nodes, vertices: areaList.map(area => area.id) };
    } else {
      // Step 3b: Build connectivity graph (with vertical connections if multi-floor, and template metadata)
      graph = buildGraph(
        areaList,
        this.params.corridorConfig.loops,
        this.rng,
        this.params.floorConfig,
        templateMetadata
      );
      console.log(`🔗 Built graph: ${graph.edges.length} connections`);

      // Step 4: Build corridors
      const areaMap = new Map(Object.entries(areas));
      const corridorList = buildCorridors(
        graph.edges,
        areaMap,
        this.params.corridorConfig.meanderChance,
        this.rng
      );

      // Simplify corridor paths
      corridorList.forEach(corridor => {
        corridor.path = simplifyPath(corridor.path);
      });

      corridorList.forEach(corridor => {
        corridors[corridor.id] = corridor;
      });

      console.log(`🛤️  Routed ${corridorList.length} corridors`);
    }

    // Step 5: Assemble level
    let level = {
      version: 2,
      seed: this.seed,
      gridSize: this.params.gridSize,
      floorCount: floors,
      areas: areas,
      corridors,
      graph,
      metrics: {}
    };

    // Step 6: Cleanup passes
    level = runCleanup(
      level,
      this.params.corridorConfig,
      this.rng
    );

    console.log(`✅ Generated ${level.metrics.areaCount} areas, ${level.metrics.corridorCount} corridors`);

    // Step 7: Generate navigation graph
    level.navigation = this.generateNavigation(level);
    console.log(`🧭 Generated navigation graph for ${Object.keys(level.navigation).length} areas`);

    // Step 8: Validate
    const validation = validateLevel(level);
    if (!validation.valid) {
      console.error('❌ Validation failed:', validation.errors);
      throw new Error(`Invalid level: ${validation.errors.join(', ')}`);
    }

    return level;
  }

  /**
   * Generate navigation graph from Level corridors
   * Maps area IDs to their connected areas by direction
   * @param {Object} level - Level data
   * @returns {Object} Navigation graph { areaId: { direction: areaId } }
   */
  generateNavigation(level) {
    const navigation = {};

    // Initialize empty objects for each area
    Object.keys(level.areas).forEach(areaId => {
      navigation[areaId] = {};
    });

    // Process each corridor to build connections
    Object.values(level.corridors).forEach(corridor => {
      const { fromArea, toArea, isSecret } = corridor;
      const fromAreaData = level.areas[fromArea];
      const toAreaData = level.areas[toArea];

      // Calculate direction from BOTH areas' perspectives (not just opposite)
      const fromDirection = this.calculateDirection(fromAreaData, corridor);
      const toDirection = this.calculateDirection(toAreaData, corridor);

      if (isSecret) {
        // Secret passages go in special "secret" array
        navigation[fromArea].secret = navigation[fromArea].secret || [];
        navigation[fromArea].secret.push(toArea);

        navigation[toArea].secret = navigation[toArea].secret || [];
        navigation[toArea].secret.push(fromArea);
      } else {
        // Regular exits use directional keys calculated from each area's door
        navigation[fromArea][fromDirection] = toArea;
        navigation[toArea][toDirection] = fromArea;
      }
    });

    return navigation;
  }

  /**
   * Calculate which direction a corridor exits from an area
   * @param {Object} area - Area data with rect and doors
   * @param {Object} corridor - Corridor data with path
   * @returns {string} Direction: 'north', 'south', 'east', or 'west'
   */
  calculateDirection(area, corridor) {
    const rect = area.rect;
    const areaCenterX = rect.x + Math.floor(rect.w / 2);
    const areaCenterY = rect.y + Math.floor(rect.h / 2);

    // Find the door that connects to this corridor
    // Use tolerance matching to handle approximate positions (same tolerance as cleanup)
    const TOLERANCE = 0.5;
    const door = area.doors.find(d =>
      corridor.path.some(p => {
        const dx = Math.abs(p.x - d.x);
        const dy = Math.abs(p.y - d.y);
        return dx <= TOLERANCE && dy <= TOLERANCE;
      })
    );

    if (!door) {
      console.warn(`⚠️  No door found for corridor in area ${area.id}`);
      return 'east'; // Fallback
    }

    // Determine direction based on door position relative to area center
    // Use <= for boundaries to catch doors on edges
    if (door.y <= rect.y) {
      return 'north';
    } else if (door.y >= rect.y + rect.h - 1) {
      return 'south';
    } else if (door.x <= rect.x) {
      return 'west';
    } else if (door.x >= rect.x + rect.w - 1) {
      return 'east';
    }

    // Fallback: use relative position from center
    const dx = door.x - areaCenterX;
    const dy = door.y - areaCenterY;

    if (Math.abs(dx) > Math.abs(dy)) {
      return dx > 0 ? 'east' : 'west';
    } else {
      return dy > 0 ? 'south' : 'north';
    }
  }

  /**
   * Get opposite direction
   * @param {string} direction
   * @returns {string} Opposite direction
   */
  getOppositeDirection(direction) {
    const opposites = {
      'north': 'south',
      'south': 'north',
      'east': 'west',
      'west': 'east'
    };
    return opposites[direction] || direction;
  }

  /**
   * Generate with retries on failure
   * @param {number} maxRetries
   * @returns {Object} Level data
   */
  generateWithRetries(maxRetries = 10) {
    const isTemplateStrategy = this.params.placementStrategy === 'template';

    for (let i = 0; i < maxRetries; i++) {
      const level = this.generate();

      // For template-based maps, accept lower area counts since anchors are more important
      // For organic maps, require 60% of target
      const minAreaCount = isTemplateStrategy
        ? Math.max(3, this.params.areaConfig.count * 0.3)  // Accept 30% of target, minimum 3 areas
        : this.params.areaConfig.count * 0.6;

      if (level.metrics.areaCount >= minAreaCount) {
        return level;
      }

      console.log(`⚠️  Retry ${i + 1}/${maxRetries}: Only ${level.metrics.areaCount} areas (need ${Math.ceil(minAreaCount)})`);

      // Adjust seed for retry
      this.seed += 1;
      this.rng = createSeededRNG(this.seed);
    }

    throw new Error('Failed to generate acceptable level after retries');
  }
}

module.exports = MapGenerator;
