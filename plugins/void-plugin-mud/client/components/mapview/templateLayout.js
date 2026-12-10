// Conversions between a visual template's baseLayout and the level shape MapView draws

export const GRID_SIZES = {
  small: { w: 40, h: 30 },
  medium: { w: 60, h: 40 },
  large: { w: 80, h: 60 }
};

export const emptyLevel = (gridSize = GRID_SIZES.medium) => ({
  version: 2,
  seed: 1,
  gridSize,
  floorCount: 1,
  areas: {},
  corridors: {},
  graph: { edges: [], vertices: [] },
  metrics: { areaCount: 0, corridorCount: 0, connectivity: 0 }
});

// Smallest grid that holds every area with a 5-cell margin (at least 60x40)
const fittedGrid = areas => Object.values(areas).reduce(
  (grid, { rect }) => ({ w: Math.max(grid.w, rect.x + rect.w + 5), h: Math.max(grid.h, rect.y + rect.h + 5) }),
  { ...GRID_SIZES.medium }
);

// Named grid size closest to the fitted grid
export const closestGridSize = level => {
  const fitted = fittedGrid(level.areas);
  return Object.entries(GRID_SIZES).reduce((best, [name, dims]) => {
    const diff = Math.abs(dims.w - fitted.w) + Math.abs(dims.h - fitted.h);
    return diff < best.diff ? { name, diff } : best;
  }, { name: 'medium', diff: Infinity }).name;
};

export const layoutToLevel = (baseLayout, gridSize) => {
  const areas = {};
  for (const area of baseLayout?.areas || []) {
    areas[area.id] = {
      id: area.id,
      rect: { x: area.x, y: area.y, w: area.w, h: area.h },
      type: area.type,
      floor: area.floor || 0,
      doors: [],
      metadata: {}
    };
  }

  const corridors = {};
  for (const corridor of baseLayout?.corridors || []) {
    const path = (corridor.points || []).map(([x, y]) => ({ x, y }));
    const fromFloor = areas[corridor.from]?.floor || 0;
    const toFloor = areas[corridor.to]?.floor || 0;
    const secret = corridor.connectionType === 'secret';
    // MapView draws same-floor corridors typed 'horizontal'
    const type = corridor.connectionType || 'normal';
    corridors[corridor.id] = {
      id: corridor.id,
      fromArea: corridor.from,
      toArea: corridor.to,
      path,
      connectionType: type === 'normal' && fromFloor === toFloor ? 'horizontal' : type,
      fromFloor,
      toFloor,
      isSecret: secret,
      type: secret ? 'secret' : 'main'
    };
    if (path.length >= 2) {
      areas[corridor.from]?.doors.push(path[0]);
      areas[corridor.to]?.doors.push(path[path.length - 1]);
    }
  }

  const floors = Object.values(areas).map(area => Math.abs(area.floor));
  return {
    ...emptyLevel(gridSize || fittedGrid(areas)),
    floorCount: floors.length ? Math.max(...floors) + 1 : 1,
    areas,
    corridors,
    metrics: {
      areaCount: Object.keys(areas).length,
      corridorCount: Object.keys(corridors).length,
      connectivity: Object.keys(corridors).length > 0 ? 1 : 0
    }
  };
};

export const levelToLayout = level => ({
  version: '1.0',
  created: new Date().toISOString(),
  author: 'user',
  areas: Object.values(level.areas).map(({ id, rect, type, floor }) => ({
    id, x: rect.x, y: rect.y, w: rect.w, h: rect.h, type, floor: floor || 0
  })),
  corridors: Object.values(level.corridors).map(corridor => {
    const fromFloor = level.areas[corridor.fromArea]?.floor || 0;
    const toFloor = level.areas[corridor.toArea]?.floor || 0;
    const connectionType = corridor.isSecret
      ? 'secret'
      : fromFloor !== toFloor ? (toFloor > fromFloor ? 'stairs-up' : 'stairs-down') : 'normal';
    return {
      id: corridor.id,
      from: corridor.fromArea,
      to: corridor.toArea,
      points: (corridor.path || []).map(p => [p.x, p.y]),
      connectionType
    };
  })
});
