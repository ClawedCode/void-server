import { useState, useRef, useEffect } from 'react';
import { Pencil, Search, Skull, Gem } from 'lucide-react';
import './MapView.css';

/**
 * Level map visualiser: variable-sized areas, doors, corridors and stairs drawn
 * as React SVG elements (all labels are text nodes, never injected markup).
 * Supports pan/zoom, multiple floors and an optional layout edit mode.
 */

const AREA_TYPES = ['start', 'boss', 'treasure', 'exit', 'normal'];
const FLOOR_GAP = 5; // cells between floors in the all-floors view
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;

const clampZoom = value => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value));
const floorOf = area => area?.floor || 0;
const floorLabel = floor => (floor === 0 ? 'G' : floor > 0 ? `F${floor}` : `B${Math.abs(floor)}`);
const isStairs = corridor => corridor.connectionType === 'stairs-up' || corridor.connectionType === 'stairs-down';
const isSameFloorType = corridor => !corridor.connectionType || corridor.connectionType === 'horizontal' || corridor.connectionType === 'secret';
const touches = (corridor, areaId) => corridor.fromArea === areaId || corridor.toArea === areaId;
const otherEnd = (corridor, areaId) => (corridor.fromArea === areaId ? corridor.toArea : corridor.fromArea);
const samePoint = (a, b) => Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1;
const endsAt = (corridor, door) =>
  corridor.path?.length >= 2 && (samePoint(corridor.path[0], door) || samePoint(corridor.path[corridor.path.length - 1], door));
const count = list => list?.length || 0;

// ===== Geometry (grid units) =====

const floorBounds = (level, floor) => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const include = (x1, y1, x2, y2) => {
    minX = Math.min(minX, x1);
    minY = Math.min(minY, y1);
    maxX = Math.max(maxX, x2);
    maxY = Math.max(maxY, y2);
  };
  Object.values(level.areas)
    .filter(area => floorOf(area) === floor)
    .forEach(({ rect }) => include(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h));
  Object.values(level.corridors || {})
    .filter(c => (c.connectionType === 'horizontal' || !c.connectionType) &&
      floorOf(level.areas[c.fromArea]) === floor && floorOf(level.areas[c.toArea]) === floor)
    .forEach(c => (c.path || []).forEach(p => include(p.x, p.y, p.x, p.y)));

  if (minX === Infinity) return { x: 0, y: 0, w: level.gridSize.w, h: level.gridSize.h };
  const padding = 2;
  return {
    x: Math.max(0, minX - padding),
    y: Math.max(0, minY - padding),
    w: (maxX - minX) + padding * 2,
    h: (maxY - minY) + padding * 2
  };
};

// Viewport plus, in the all-floors view, the translation that places each floor side by side
const layoutBounds = (level, floors, showAll, floor) => {
  if (!showAll) return { ...floorBounds(level, floor), offsets: {} };
  const offsets = {};
  let x = 0;
  let maxHeight = 0;
  for (const f of floors) {
    const b = floorBounds(level, f);
    offsets[f] = { x: x - b.x, y: -b.y, w: b.w, labelX: x + b.w / 2 };
    x += b.w + FLOOR_GAP;
    maxHeight = Math.max(maxHeight, b.h);
  }
  // 5 cells above for floor labels, 2 below
  return { x: 0, y: -5, w: x, h: maxHeight + 7, offsets };
};

// Door on the edge of `area` that faces `other`
const doorFacing = (area, other) => {
  if (!area || !other) return null;
  const { rect } = area;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const dx = other.rect.x + other.rect.w / 2 - cx;
  const dy = other.rect.y + other.rect.h / 2 - cy;
  if (Math.abs(dx) > Math.abs(dy)) return { x: dx > 0 ? rect.x + rect.w : rect.x, y: cy };
  return { x: cx, y: dy > 0 ? rect.y + rect.h : rect.y };
};

// Door on the area edge closest to a click, kept one cell away from the corners
const doorNearClick = ({ rect }, click) => {
  const left = rect.x, right = rect.x + rect.w, top = rect.y, bottom = rect.y + rect.h;
  const margin = 1;
  const along = (value, from, to) => Math.max(from + margin, Math.min(to - margin, value));
  const distances = [
    [Math.abs(click.x - left), () => ({ x: left, y: along(click.y, top, bottom) })],
    [Math.abs(click.x - right), () => ({ x: right, y: along(click.y, top, bottom) })],
    [Math.abs(click.y - top), () => ({ x: along(click.x, left, right), y: top })],
    [Math.abs(click.y - bottom), () => ({ x: along(click.x, left, right), y: bottom })]
  ];
  return distances.reduce((best, entry) => (entry[0] < best[0] ? entry : best))[1]();
};

// Manhattan route between two doors: straight when aligned, otherwise a Z-bend
const orthogonalPath = (from, to) => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) < 0.1 || Math.abs(dy) < 0.1) return [from, to];
  if (Math.abs(dx) > Math.abs(dy)) {
    const bendX = from.x + dx * 0.5;
    return [from, { x: bendX, y: from.y }, { x: bendX, y: to.y }, to];
  }
  const bendY = from.y + dy * 0.5;
  return [from, { x: from.x, y: bendY }, { x: to.x, y: bendY }, to];
};

const rerouteCorridor = (corridor, areas) => {
  const from = areas[corridor.fromArea];
  const to = areas[corridor.toArea];
  const fromDoor = doorFacing(from, to);
  const toDoor = doorFacing(to, from);
  return fromDoor && toDoor ? orthogonalPath(fromDoor, toDoor) : corridor.path;
};

const doorsFor = (areaId, areas, corridors) => Object.values(corridors)
  .filter(c => touches(c, areaId))
  .map(c => doorFacing(areas[areaId], areas[otherEnd(c, areaId)]))
  .filter(Boolean);

// Closest edge/centre alignment with another area on the same floor, per axis
const bestSnap = (rect, area, areas, threshold) => {
  const best = { x: null, dx: Infinity, y: null, dy: Infinity };
  for (const other of Object.values(areas)) {
    if (other.id === area.id || floorOf(other) !== floorOf(area)) continue;
    const o = other.rect;
    const xs = [
      [rect.x, o.x, o.x],
      [rect.x + rect.w, o.x + o.w, o.x + o.w - rect.w],
      [rect.x + rect.w / 2, o.x + o.w / 2, o.x + o.w / 2 - rect.w / 2]
    ];
    const ys = [
      [rect.y, o.y, o.y],
      [rect.y + rect.h, o.y + o.h, o.y + o.h - rect.h],
      [rect.y + rect.h / 2, o.y + o.h / 2, o.y + o.h / 2 - rect.h / 2]
    ];
    for (const [mine, theirs, snapped] of xs) {
      const d = Math.abs(mine - theirs);
      if (d <= threshold && d < best.dx) Object.assign(best, { x: snapped, dx: d });
    }
    for (const [mine, theirs, snapped] of ys) {
      const d = Math.abs(mine - theirs);
      if (d <= threshold && d < best.dy) Object.assign(best, { y: snapped, dy: d });
    }
  }
  return best;
};

const alignmentGuides = (moved, areas, threshold = 2) => {
  const guides = [];
  const m = moved.rect;
  for (const other of Object.values(areas)) {
    if (other.id === moved.id || floorOf(other) !== floorOf(moved)) continue;
    const o = other.rect;
    const y1 = Math.min(m.y, o.y), y2 = Math.max(m.y + m.h, o.y + o.h);
    const x1 = Math.min(m.x, o.x), x2 = Math.max(m.x + m.w, o.x + o.w);
    [[m.x, o.x], [m.x + m.w, o.x + o.w], [m.x + m.w / 2, o.x + o.w / 2]].forEach(([mine, theirs]) => {
      if (Math.abs(mine - theirs) <= threshold) guides.push({ type: 'vertical', x: theirs, y1, y2 });
    });
    [[m.y, o.y], [m.y + m.h, o.y + o.h], [m.y + m.h / 2, o.y + o.h / 2]].forEach(([mine, theirs]) => {
      if (Math.abs(mine - theirs) <= threshold) guides.push({ type: 'horizontal', y: theirs, x1, x2 });
    });
  }
  return guides;
};

const clampToGrid = (level, rect, x, y) => ({
  ...rect,
  x: Math.max(0, Math.min(level.gridSize.w - rect.w, x)),
  y: Math.max(0, Math.min(level.gridSize.h - rect.h, y))
});

// Reroute the corridors of the given areas and rebuild their (and their neighbours') doors
const relink = (level, areas, areaIds) => {
  const corridors = { ...level.corridors };
  const touched = new Set(areaIds);
  for (const corridor of Object.values(corridors)) {
    if (!areaIds.some(id => touches(corridor, id))) continue;
    corridors[corridor.id] = { ...corridor, path: rerouteCorridor(corridor, areas) };
    touched.add(corridor.fromArea);
    touched.add(corridor.toArea);
  }
  const next = { ...areas };
  for (const id of touched) {
    if (next[id]) next[id] = { ...next[id], doors: doorsFor(id, next, corridors) };
  }
  return { ...level, areas: next, corridors };
};

// Level after dragging an area to a grid point (snap to 1 cell, or 5 with shift)
const dragArea = (level, drag, point, coarse) => {
  const area = level.areas[drag.areaId];
  const step = coarse ? 5 : 1;
  const snap = value => Math.round(value / step) * step;
  const candidate = { ...area.rect, x: snap(drag.areaX + point.x - drag.x), y: snap(drag.areaY + point.y - drag.y) };
  const aligned = bestSnap(candidate, area, level.areas, 2);
  const moved = { ...area, rect: clampToGrid(level, area.rect, aligned.x ?? candidate.x, aligned.y ?? candidate.y) };
  const next = relink(level, { ...level.areas, [area.id]: moved }, [area.id]);
  return { level: next, guides: alignmentGuides(moved, next.areas) };
};

// Nudge every area into alignment with its neighbours so corridors run straight
const alignAll = level => {
  const areas = { ...level.areas };
  let changed = false;
  for (const id of Object.keys(areas)) {
    const area = areas[id];
    const snap = bestSnap(area.rect, area, areas, 3);
    if (snap.x === null && snap.y === null) continue;
    areas[id] = { ...area, rect: clampToGrid(level, area.rect, snap.x ?? area.rect.x, snap.y ?? area.rect.y) };
    changed = true;
  }
  return changed ? relink(level, areas, Object.keys(areas)) : null;
};

const removeArea = (level, areaId) => {
  const removed = Object.values(level.corridors || {}).filter(c => touches(c, areaId));
  const corridors = Object.fromEntries(Object.entries(level.corridors || {}).filter(([, c]) => !touches(c, areaId)));
  const areas = { ...level.areas };
  delete areas[areaId];
  // Drop the doors that led to the removed area
  for (const corridor of removed) {
    const neighbour = areas[otherEnd(corridor, areaId)];
    if (neighbour) areas[neighbour.id] = { ...neighbour, doors: (neighbour.doors || []).filter(door => !endsAt(corridor, door)) };
  }
  return { ...level, areas, corridors };
};

// Remove the corridor between two areas, or create one with doors where they were clicked
const toggleCorridor = (level, first, second, secret) => {
  const corridors = level.corridors || {};
  const existing = Object.values(corridors).find(c => touches(c, first.areaId) && touches(c, second.areaId));
  if (existing) {
    const rest = { ...corridors };
    delete rest[existing.id];
    const areas = { ...level.areas };
    for (const id of [first.areaId, second.areaId]) areas[id] = { ...areas[id], doors: doorsFor(id, areas, rest) };
    return { ...level, areas, corridors: rest };
  }

  const fromArea = level.areas[first.areaId];
  const toArea = level.areas[second.areaId];
  const maxId = Math.max(0, ...Object.keys(corridors).map(key => Number(key.match(/^C(\d+)$/)?.[1] || 0)));
  const id = `C${maxId + 1}`;
  const fromDoor = doorNearClick(fromArea, first.point);
  const toDoor = doorNearClick(toArea, second.point);
  const fromFloor = floorOf(fromArea);
  const toFloor = floorOf(toArea);
  const vertical = fromFloor !== toFloor;
  const connectionType = vertical
    ? (toFloor > fromFloor ? 'stairs-up' : 'stairs-down')
    : (secret ? 'secret' : 'horizontal');

  return {
    ...level,
    areas: {
      ...level.areas,
      [fromArea.id]: { ...fromArea, doors: [...(fromArea.doors || []), fromDoor] },
      [toArea.id]: { ...toArea, doors: [...(toArea.doors || []), toDoor] }
    },
    corridors: {
      ...corridors,
      [id]: {
        id,
        fromArea: fromArea.id,
        toArea: toArea.id,
        type: secret ? 'secret' : 'main',
        connectionType,
        isSecret: secret,
        path: orthogonalPath(fromDoor, toDoor),
        ...(vertical && { fromFloor, toFloor })
      }
    }
  };
};

// Client point -> SVG user units
const svgPoint = (svg, event) => {
  const pt = svg.createSVGPoint();
  pt.x = event.clientX;
  pt.y = event.clientY;
  return pt.matrixTransform(svg.getScreenCTM().inverse());
};

// ===== Rendering pieces =====

// Location names wrap at word boundaries, bottom-aligned inside the area
const wrapWords = (text, maxLength = 15) => {
  if (text.length <= maxLength) return [text];
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    const joined = `${line} ${word}`.trim();
    if (joined.length <= maxLength) line = joined;
    else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
};

const CONTENT_ICONS = [
  ['clues', Search, 'map-icon-clue'],
  ['encounters', Skull, 'map-icon-encounter'],
  ['items', Gem, 'map-icon-item']
];

const Door = ({ door, area, level, cellSize }) => {
  const corridors = Object.values(level.corridors || {});
  const cx = door.x * cellSize;
  const cy = door.y * cellSize;
  const stairs = corridors.find(c => isStairs(c) && touches(c, area.id) && endsAt(c, door));

  if (stairs) {
    // Label with the floor this staircase leads to
    const fromFloor = stairs.fromFloor ?? floorOf(level.areas[stairs.fromArea]);
    const toFloor = stairs.toFloor ?? floorOf(level.areas[stairs.toArea]);
    const destination = stairs.fromArea === area.id ? toFloor : fromFloor;
    const size = cellSize * 2.4;
    return (
      <g>
        {stairs.isSecret && (
          <rect x={cx - cellSize * 1.4} y={cy - cellSize * 1.4} width={cellSize * 2.8} height={cellSize * 2.8}
            className="map-stairs-outline" strokeWidth={1} strokeDasharray="2,2" opacity={0.7} />
        )}
        <rect x={cx - size / 2} y={cy - size / 2} width={size} height={size}
          className={`map-stairs${stairs.isSecret ? ' is-secret' : ''}`} strokeWidth={2} />
        <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" className="map-stairs-label"
          fontSize={cellSize * 1.2} fontWeight="bold">
          {floorLabel(destination)}
        </text>
      </g>
    );
  }

  if (corridors.some(c => c.connectionType === 'secret' && touches(c, area.id) && endsAt(c, door))) {
    const r = cellSize * 0.5;
    return (
      <g>
        <path d={`M ${cx},${cy - r} L ${cx + r},${cy} L ${cx},${cy + r} L ${cx - r},${cy} Z`}
          className="map-secret-door" strokeWidth={1.5} opacity={0.8} />
        <circle cx={cx} cy={cy} r={cellSize * 0.15} className="map-secret-door-core" />
      </g>
    );
  }

  return <circle cx={cx} cy={cy} r={cellSize * 0.4} className="map-door" strokeWidth={1} />;
};

const Legend = ({ level, visibleAreas, showDoors, showStairs, playerAreaId }) => {
  const hasSecrets = Object.values(level.corridors || {}).some(c => c.type === 'secret');
  return (
    <div className="map-legend">
      {playerAreaId && (
        <div className="legend-item"><span className="legend-player" /><span>Player</span></div>
      )}
      {visibleAreas.some(area => area.type === 'normal') && (
        <div className="legend-item"><span className="legend-color legend-color-normal" /><span>Area</span></div>
      )}
      {showDoors && (
        <div className="legend-item"><span className="legend-color legend-door" /><span>Door</span></div>
      )}
      {hasSecrets && (
        <div className="legend-item"><div className="legend-secret" /><span>Secret</span></div>
      )}
      {showStairs && (
        <div className="legend-item"><div className="legend-stairs" /><span>Stairs</span></div>
      )}
      <div className="legend-item"><Skull className="w-3.5 h-3.5 map-icon-encounter" /><span>Encounter</span></div>
      <div className="legend-item"><Gem className="w-3.5 h-3.5 map-icon-item" /><span>Item</span></div>
      <div className="legend-item"><Search className="w-3.5 h-3.5 map-icon-clue" /><span>Clue</span></div>
    </div>
  );
};

const Stats = ({ level }) => {
  const areas = Object.values(level.areas);
  const total = key => areas.reduce((sum, area) => sum + count(area.metadata?.[key]), 0);
  const clues = total('clues');
  const dark = areas.filter(area => area.metadata?.features?.isDark).length;
  const { metrics } = level;
  return (
    <div className="map-stats" data-testid="map-stats">
      <div>Areas: {metrics.areaCount ?? areas.length}</div>
      {metrics.secrets > 0 && <div>Secrets: {metrics.secrets}</div>}
      {metrics.loops > 0 && <div>Loops: {metrics.loops}</div>}
      {metrics.deadEnds !== undefined && <div>Dead Ends: {metrics.deadEnds}</div>}
      <div>Encounters: {total('encounters')}</div>
      <div>Items: {total('items')}</div>
      {clues > 0 && <div>Clues: {clues}</div>}
      {dark > 0 && <div>Dark Areas: {dark}</div>}
    </div>
  );
};

const PlayerMarker = ({ x, y, cellSize }) => {
  const size = cellSize * 0.7;
  return (
    <g>
      <circle cx={x} cy={y} r={size * 1.5} className="map-player-pulse" opacity="0.3">
        <animate attributeName="r" values={`${size * 1.2};${size * 1.8};${size * 1.2}`} dur="2s" repeatCount="indefinite" />
        <animate attributeName="opacity" values="0.3;0.1;0.3" dur="2s" repeatCount="indefinite" />
      </circle>
      <circle cx={x} cy={y} r={size} className="map-player-dot" strokeWidth={2} />
      <circle cx={x} cy={y} r={size * 0.4} className="map-player-core" />
    </g>
  );
};

/**
 * Props:
 * - level: { gridSize, areas, corridors, graph?, metrics? }
 * - editable + onLevelChange: enables the layout editor (drag, corridors, align, delete)
 * - onAreaSelect + selectedAreaId: controlled selection (otherwise internal)
 * - onAreaOpen(areaId): shows an edit button on hovered areas in view mode
 * - onMapClick(gridX, gridY): background clicks while editing
 */
function MapCanvas({
  level,
  cellSize = 10,
  showDoors = true,
  showGraph = false,
  compact = false,
  editable = false,
  onLevelChange,
  initialShowAllFloors = false,
  playerAreaId = null,
  hideControls = false,
  hideStats = false,
  hideLegend = false,
  autoZoom = false,
  onMapClick = null,
  onAreaSelect = null,
  onAreaOpen = null,
  selectedAreaId = null
}) {
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [panStart, setPanStart] = useState(null);
  const svgRef = useRef(null);
  const containerRef = useRef(null);

  const [editMode, setEditMode] = useState(false);
  const [internalSelected, setInternalSelected] = useState(null);
  const [drag, setDrag] = useState(null);
  const [corridorMode, setCorridorMode] = useState(false);
  const [secretMode, setSecretMode] = useState(false);
  const [firstPick, setFirstPick] = useState(null); // { areaId, point } awaiting the second area
  const [guides, setGuides] = useState([]);
  const [hoveredArea, setHoveredArea] = useState(null);

  const selectedArea = onAreaSelect ? selectedAreaId : internalSelected;
  const selectArea = onAreaSelect || setInternalSelected;

  const floors = [...new Set(Object.values(level.areas).map(floorOf))].sort((a, b) => b - a);
  const isMultiFloor = floors.length > 1;
  const startFloor = floorOf(Object.values(level.areas).find(area => area.type === 'start'));

  const [selectedFloor, setSelectedFloor] = useState(startFloor);
  const [showAllFloors, setShowAllFloors] = useState(initialShowAllFloors);

  // A different start floor means a different map: jump to its start
  useEffect(() => {
    setSelectedFloor(startFloor);
  }, [startFloor]);

  const floor = floors.includes(selectedFloor) ? selectedFloor : startFloor;
  const allFloors = showAllFloors && isMultiFloor;
  const bounds = layoutBounds(level, floors, allFloors, floor);
  const width = bounds.w * cellSize;
  const height = bounds.h * cellSize;
  const offsetOf = f => bounds.offsets[f] || { x: 0, y: 0 };

  // Pan with the mouse (view mode only)
  useEffect(() => {
    if (!panStart) return undefined;
    const move = e => setPan({ x: e.clientX - panStart.x, y: e.clientY - panStart.y });
    const up = () => setPanStart(null);
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    return () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
  }, [panStart]);

  // Drag an area (edit mode)
  useEffect(() => {
    if (!drag) return undefined;
    const move = e => {
      const p = svgPoint(svgRef.current, e);
      const result = dragArea(level, drag, { x: p.x / cellSize, y: p.y / cellSize }, e.shiftKey);
      setGuides(result.guides);
      onLevelChange?.(result.level);
    };
    const up = () => {
      setDrag(null);
      setGuides([]);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    return () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
  }, [drag, level, cellSize, onLevelChange]);

  // Wheel zoom needs a non-passive listener to stop the page scrolling.
  // Compact previews have no zoom controls, so the wheel keeps scrolling the page.
  useEffect(() => {
    if (compact) return undefined;
    const svg = svgRef.current;
    const onWheel = e => {
      e.preventDefault();
      setZoom(prev => clampZoom(prev * (e.deltaY > 0 ? 0.9 : 1.1)));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [compact]);

  // Fit the map into the container, leaving room for the legend
  useEffect(() => {
    if (!autoZoom || !containerRef.current) return;
    const { clientWidth, clientHeight } = containerRef.current;
    const legendHeight = 100;
    const padding = 40;
    setZoom(clampZoom(Math.min((clientWidth - padding) / width, (clientHeight - legendHeight - padding) / height)));
    setPan({ x: 0, y: 0 });
  }, [autoZoom, width, height]);

  const handleMouseDown = e => {
    if (editMode || compact) return;
    setPanStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handleSvgClick = e => {
    if (!editMode || !onMapClick || ['rect', 'text', 'circle'].includes(e.target.tagName)) return;
    const p = svgPoint(svgRef.current, e);
    onMapClick(p.x / cellSize, p.y / cellSize);
  };

  const handleAreaMouseDown = (e, area) => {
    if (!editMode) return;
    e.stopPropagation();
    const p = svgPoint(svgRef.current, e);
    const offset = offsetOf(floorOf(area));
    const point = { x: p.x / cellSize - offset.x, y: p.y / cellSize - offset.y };

    if (corridorMode) {
      if (!firstPick) setFirstPick({ areaId: area.id, point });
      else {
        if (firstPick.areaId !== area.id) onLevelChange?.(toggleCorridor(level, firstPick, { areaId: area.id, point }, secretMode));
        setFirstPick(null);
      }
      return;
    }

    selectArea(area.id);
    setDrag({ areaId: area.id, x: p.x / cellSize, y: p.y / cellSize, areaX: area.rect.x, areaY: area.rect.y });
  };

  const handleAlign = () => {
    const aligned = alignAll(level);
    if (aligned) onLevelChange?.(aligned);
  };

  const handleDeleteArea = () => {
    if (!selectedArea) return;
    onLevelChange?.(removeArea(level, selectedArea));
    selectArea(null);
  };

  const toggleEditMode = () => {
    setEditMode(!editMode);
    selectArea(null);
    setCorridorMode(false);
    setFirstPick(null);
  };

  const toggleCorridorMode = () => {
    setCorridorMode(!corridorMode);
    setFirstPick(null);
    selectArea(null);
  };

  const renderArea = area => {
    const tone = AREA_TYPES.includes(area.type) ? area.type : 'normal';
    const x = area.rect.x * cellSize;
    const y = area.rect.y * cellSize;
    const w = area.rect.w * cellSize;
    const h = area.rect.h * cellSize;
    const isSelected = editMode && selectedArea === area.id;
    const isPicked = corridorMode && firstPick?.areaId === area.id;
    const highlighted = isSelected || isPicked;
    const stateClass = isPicked ? ' is-picked' : isSelected ? ' is-selected' : '';
    const locationLines = area.locationName ? wrapWords(String(area.locationName)) : [];
    const lineHeight = cellSize * 0.7;
    const locationTop = y + h - cellSize * 0.5 - locationLines.length * lineHeight + lineHeight - 5;
    const icons = CONTENT_ICONS.filter(([key]) => count(area.metadata?.[key]) > 0);
    const iconSize = cellSize * 1.0;

    return (
      <g
        key={area.id}
        className={`map-area map-area-${tone}`}
        onMouseEnter={() => setHoveredArea(area.id)}
        onMouseLeave={() => setHoveredArea(null)}
      >
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          className={`map-area-rect${stateClass}`}
          fillOpacity={highlighted ? 0.5 : 0.3}
          strokeWidth={highlighted ? 3 : 2}
          onMouseDown={e => handleAreaMouseDown(e, area)}
          style={{ cursor: editMode ? (corridorMode ? 'pointer' : 'move') : 'default' }}
          data-area-id={area.id}
        />

        {!editMode && onAreaOpen && hoveredArea === area.id && (
          <g
            className="map-area-edit"
            role="button"
            aria-label={`Edit area ${area.id}`}
            data-testid={`map-area-edit-${area.id}`}
            onClick={e => {
              e.stopPropagation();
              onAreaOpen(area.id);
            }}
          >
            <circle cx={x + w - cellSize * 0.8 - 2} cy={y + cellSize * 0.8 + 2} r={cellSize * 0.65} strokeWidth={1} />
            <Pencil x={x + w - cellSize * 1.1 - 2} y={y + cellSize * 0.5 + 2} size={cellSize * 0.6} />
          </g>
        )}

        <text x={x + w / 2} y={y + h / 2} textAnchor="middle" dominantBaseline="middle" className="map-area-id"
          fontSize={cellSize * 1.2} fontWeight="bold" pointerEvents="none">
          {area.id}
        </text>

        {area.type !== 'normal' && (
          <text x={x + w / 2} y={y + h / 2 - cellSize * 1.5} textAnchor="middle" dominantBaseline="middle"
            className="map-area-type" fontSize={cellSize * 0.8} pointerEvents="none">
            {area.type}
          </text>
        )}

        {locationLines.map((line, i) => (
          <text key={`location-${i}`} x={x + w / 2} y={locationTop + i * lineHeight} textAnchor="middle"
            dominantBaseline="middle" className="map-area-location" fontSize={cellSize * 0.65} opacity={0.95} pointerEvents="none">
            {line}
          </text>
        ))}

        {icons.map(([key, Icon, className], i) => (
          <Icon
            key={key}
            className={className}
            x={x + cellSize * 0.6 - iconSize / 2}
            y={y + cellSize * 0.7 + i * cellSize * 1.3 - iconSize / 2}
            size={iconSize}
            pointerEvents="none"
          />
        ))}

        {showDoors && (area.doors || []).map((door, i) => (
          <Door key={`door-${i}`} door={door} area={area} level={level} cellSize={cellSize} />
        ))}
      </g>
    );
  };

  const visibleFloors = allFloors ? floors : [floor];
  const corridorsOn = f => Object.values(level.corridors || {}).filter(c => {
    const from = level.areas[c.fromArea];
    const to = level.areas[c.toArea];
    return isSameFloorType(c) && from && to && floorOf(from) === f && floorOf(to) === f;
  });
  const visibleAreas = Object.values(level.areas).filter(area => visibleFloors.includes(floorOf(area)));
  const showStairs = isMultiFloor && Object.values(level.corridors || {}).some(c =>
    isStairs(c) && (allFloors || floorOf(level.areas[c.fromArea]) === floor || floorOf(level.areas[c.toArea]) === floor));
  const playerArea = playerAreaId ? level.areas[playerAreaId] : null;
  const playerVisible = playerArea && visibleFloors.includes(floorOf(playerArea));
  const gridW = level.gridSize.w * cellSize;
  const gridH = level.gridSize.h * cellSize;
  const svgCursor = compact ? '' : editMode ? (onMapClick ? 'cursor-crosshair' : '') : (panStart ? 'cursor-grabbing' : 'cursor-grab');

  return (
    <div ref={containerRef} className={compact ? 'map-view-compact' : 'map-view'}>
      {!compact && editable && (
        <div className="map-edit-controls">
          <button type="button" onClick={toggleEditMode} className={editMode ? 'active' : ''}>
            {editMode ? 'View Mode' : 'Edit Layout'}
          </button>
          {editMode && (
            <>
              <button type="button" onClick={toggleCorridorMode} className={corridorMode ? 'active' : ''}>
                {corridorMode ? 'Area Mode' : 'Corridor Mode'}
              </button>
              {corridorMode && (
                <button type="button" onClick={() => setSecretMode(!secretMode)} className={secretMode ? 'active secret-mode-btn' : ''}>
                  {secretMode ? 'Secret Mode' : 'Normal Mode'}
                </button>
              )}
              {!corridorMode && <button type="button" onClick={handleAlign}>Align &amp; Simplify</button>}
              {selectedArea && !corridorMode && (
                <>
                  <button type="button" onClick={handleDeleteArea} className="delete-btn">Delete {selectedArea}</button>
                  <span className="edit-hint">Drag to move. Hold Shift for a 5-cell grid.</span>
                </>
              )}
              {corridorMode && (
                <span className="edit-hint">
                  {firstPick ? `Click second area (${firstPick.areaId} selected)` : 'Click first area'}
                  {secretMode && <span className="secret-hint"> (secret passage)</span>}
                </span>
              )}
              {!corridorMode && !selectedArea && <span className="edit-hint">Click an area to select</span>}
            </>
          )}
        </div>
      )}

      {!compact && isMultiFloor && (
        <div className="map-floor-selector">
          {floors.map(f => (
            <button
              type="button"
              key={f}
              onClick={() => {
                setSelectedFloor(f);
                setShowAllFloors(false);
              }}
              className={floor === f && !allFloors ? 'active' : ''}
            >
              {floorLabel(f)}
            </button>
          ))}
          <button type="button" onClick={() => setShowAllFloors(true)} className={allFloors ? 'active' : ''}>All</button>
        </div>
      )}

      {!compact && !hideControls && (
        <div className="map-view-controls">
          <button type="button" aria-label="Zoom in" onClick={() => setZoom(prev => clampZoom(prev * 1.2))}>+</button>
          <button type="button" aria-label="Zoom out" onClick={() => setZoom(prev => clampZoom(prev / 1.2))}>-</button>
          <button type="button" onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}>Reset</button>
          <span className="zoom-level">{Math.round(zoom * 100)}%</span>
        </div>
      )}

      <svg
        ref={svgRef}
        className={`map-svg ${panStart ? 'dragging' : ''} ${editMode ? 'edit-mode' : ''} ${svgCursor}`}
        viewBox={`${bounds.x * cellSize} ${bounds.y * cellSize} ${width} ${height}`}
        width={width * zoom}
        height={height * zoom}
        onMouseDown={handleMouseDown}
        onClick={handleSvgClick}
        style={{ transform: `translate(${pan.x}px, ${pan.y}px)` }}
        data-testid="map-svg"
      >
        <rect x={bounds.x * cellSize} y={bounds.y * cellSize} width={Math.max(gridW, width)} height={Math.max(gridH, height)} className="map-grid-bg" />
        <defs>
          <pattern id={`mud-grid-${cellSize}`} width={cellSize} height={cellSize} patternUnits="userSpaceOnUse">
            <path d={`M ${cellSize} 0 L 0 0 0 ${cellSize}`} className="map-grid-line" strokeWidth="0.5" />
          </pattern>
        </defs>
        <rect x={bounds.x * cellSize} y={bounds.y * cellSize} width={Math.max(gridW, width)} height={Math.max(gridH, height)} fill={`url(#mud-grid-${cellSize})`} />

        {allFloors && floors.map(f => (
          <text key={`floor-label-${f}`} x={bounds.offsets[f].labelX * cellSize} y={-2.5 * cellSize}
            textAnchor="middle" className="map-floor-label" fontSize={cellSize * 2.5} fontWeight="bold">
            {floorLabel(f)}
          </text>
        ))}

        {editMode && drag && guides.map((guide, i) => (guide.type === 'vertical' ? (
          <line key={`guide-${i}`} x1={guide.x * cellSize} y1={guide.y1 * cellSize} x2={guide.x * cellSize} y2={guide.y2 * cellSize}
            className="map-guide" strokeWidth={2} strokeDasharray="5,5" opacity={0.6} pointerEvents="none" />
        ) : (
          <line key={`guide-${i}`} x1={guide.x1 * cellSize} y1={guide.y * cellSize} x2={guide.x2 * cellSize} y2={guide.y * cellSize}
            className="map-guide" strokeWidth={2} strokeDasharray="5,5" opacity={0.6} pointerEvents="none" />
        )))}

        {visibleFloors.map(f => {
          const offset = offsetOf(f);
          return (
            <g key={`corridors-${f}`} transform={`translate(${offset.x * cellSize}, ${offset.y * cellSize})`}>
              {corridorsOn(f).map(corridor => (
                <polyline
                  key={corridor.id}
                  points={(corridor.path || []).map(p => `${p.x * cellSize},${p.y * cellSize}`).join(' ')}
                  className={`map-corridor${corridor.type === 'secret' ? ' is-secret' : ''}`}
                  strokeWidth={cellSize * 0.25}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={corridor.type === 'secret' ? '5,5' : '0'}
                />
              ))}
            </g>
          );
        })}

        {showGraph && (level.graph?.edges || []).map((edge, i) => {
          const from = level.areas[edge.from];
          const to = level.areas[edge.to];
          if (!from || !to) return null;
          const center = ({ rect }) => [(rect.x + rect.w / 2) * cellSize, (rect.y + rect.h / 2) * cellSize];
          const [x1, y1] = center(from);
          const [x2, y2] = center(to);
          return (
            <line key={`edge-${i}`} x1={x1} y1={y1} x2={x2} y2={y2} className="map-graph-edge"
              strokeWidth={edge.type === 'loop' ? 2 : 1} strokeDasharray={edge.type === 'loop' ? '3,3' : '0'} opacity={0.3} />
          );
        })}

        {visibleFloors.map(f => {
          const offset = offsetOf(f);
          return (
            <g key={`areas-${f}`} transform={`translate(${offset.x * cellSize}, ${offset.y * cellSize})`}>
              {Object.values(level.areas).filter(area => floorOf(area) === f).map(renderArea)}
            </g>
          );
        })}

        {playerVisible && (
          <PlayerMarker
            x={(playerArea.rect.x + playerArea.rect.w / 2 + offsetOf(floorOf(playerArea)).x) * cellSize}
            y={(playerArea.rect.y + playerArea.rect.h / 2 + offsetOf(floorOf(playerArea)).y) * cellSize}
            cellSize={cellSize}
          />
        )}
      </svg>

      {!compact && !hideLegend && (
        <Legend level={level} visibleAreas={visibleAreas} showDoors={showDoors} showStairs={showStairs} playerAreaId={playerAreaId} />
      )}

      {!compact && !hideStats && level.metrics && <Stats level={level} />}
    </div>
  );
}

export default function MapView(props) {
  if (!props.level?.areas) return <div className="map-view-empty">No map data</div>;
  return <MapCanvas {...props} />;
}
