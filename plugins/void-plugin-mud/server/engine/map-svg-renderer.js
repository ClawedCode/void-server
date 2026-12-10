/**
 * Shared SVG Map Renderer
 * Used by both React MapView component and server-side HTML generation
 * Single source of truth for map rendering logic
 */

/**
 * Render a progressive discovery map as SVG string
 * @param {Object} level - Map level data
 * @param {number} turnNumber - Current turn number
 * @param {string} playerAreaId - Current player area ID
 * @param {Object} options - Rendering options
 * @returns {string} SVG markup
 */
function renderProgressiveMapSVG(level, turnNumber, playerAreaId, options = {}) {
  const {
    cellSize = 8,
    showDoors = true,
    hideLegend = false,
    compact = true,
    encounterIcon = '💀',
    visitedAreaIds = null,  // Optional: Set of all visited area IDs from game history
    exploredAreas = null,  // Optional: Set of area IDs that have been searched (to show icons)
    hidePlayer = false,  // Optional: Hide player marker (for adventure complete summary)
    // Opt-in options for alternate map views; defaults reproduce the standard output exactly.
    floor = null,  // Only render areas on this floor
    labels = null,  // { [areaId]: name } overrides area.name
    optionStubs = null,  // [{ corridorId, letter }]: array enables stubs/stair markers toward undiscovered areas
    discoveredCorridors = null,  // Secret corridors are only drawn when listed here
    paper = false,  // Dark ink on light paper, no icons/doors, plain cat marker
    fit = false  // Fit the viewBox to the discovered areas even with the player marker shown
  } = options;
  const esc = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const INK = '#1a1a1a';
  const VERTICAL = /stairs|ladder/;
  const fitBounds = hidePlayer || fit;

  if (!level || !level.areas) {
    return '<p style="text-align: center; opacity: 0.6;">No map data</p>';
  }

  // Collect discovered areas for progressive rendering
  const discoveredAreaIds = new Set();

  // If visitedAreaIds provided (from game history), use that for discovered areas
  if (visitedAreaIds && visitedAreaIds.size > 0) {
    visitedAreaIds.forEach(areaId => discoveredAreaIds.add(areaId));
  } else {
    // Fallback to old logic: discover starting area + current area
    // Always discover starting area
    Object.entries(level.areas).forEach(([areaId, area]) => {
      if (area.type === 'start') {
        discoveredAreaIds.add(areaId);
      }
    });

    // For turn 1+, show current area
    if (turnNumber > 0 && playerAreaId) {
      discoveredAreaIds.add(playerAreaId);
    }
  }

  if (floor !== null) {
    Array.from(discoveredAreaIds).forEach(id => {
      if (level.areas[id]?.floor !== floor) discoveredAreaIds.delete(id);
    });
  }

  if (discoveredAreaIds.size === 0) {
    return '<p style="text-align: center; opacity: 0.6;">No areas discovered</p>';
  }

  // Get player's current area center for viewport centering
  let centerX, centerY;
  let viewBoxWidth, viewBoxHeight;
  const playerArea = playerAreaId ? level.areas[playerAreaId] : null;

  if (fitBounds) {
    // Adventure complete: center on full map bounding box
    // Calculate bounds of all discovered areas
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    discoveredAreaIds.forEach(areaId => {
      const area = level.areas[areaId];
      if (area) {
        const x1 = area.rect.x * cellSize;
        const y1 = area.rect.y * cellSize;
        const x2 = (area.rect.x + area.rect.w) * cellSize;
        const y2 = (area.rect.y + area.rect.h) * cellSize;
        minX = Math.min(minX, x1);
        minY = Math.min(minY, y1);
        maxX = Math.max(maxX, x2);
        maxY = Math.max(maxY, y2);
      }
    });

    // Add padding around the map
    const padding = paper ? 110 : 60;
    minX -= padding;
    minY -= padding;
    maxX += padding;
    maxY += padding;

    // Center on the middle of all discovered areas
    centerX = (minX + maxX) / 2;
    centerY = (minY + maxY) / 2;

    // Use bounding box dimensions with some extra space
    viewBoxWidth = maxX - minX;
    viewBoxHeight = maxY - minY;
  } else if (playerArea) {
    // Normal gameplay: center on player's current room
    // FIXED VIEWPORT SIZE - never changes regardless of discovered areas
    viewBoxWidth = 1000;   // Fixed width in SVG units (controls scale)
    viewBoxHeight = 1500;  // Taller to fill tall containers without clipping
    centerX = (playerArea.rect.x + playerArea.rect.w / 2) * cellSize;
    centerY = (playerArea.rect.y + playerArea.rect.h / 2) * cellSize;
  } else {
    // Fallback: center on first discovered area
    viewBoxWidth = 1000;
    viewBoxHeight = 1500;
    const firstAreaId = Array.from(discoveredAreaIds)[0];
    const firstArea = level.areas[firstAreaId];
    centerX = (firstArea.rect.x + firstArea.rect.w / 2) * cellSize;
    centerY = (firstArea.rect.y + firstArea.rect.h / 2) * cellSize;
  }

  // Calculate viewBox centered appropriately
  const viewBoxX = centerX - (viewBoxWidth / 2);
  const viewBoxY = centerY - (viewBoxHeight / 2);

  // Build SVG with viewBox
  // Use "xMidYMid meet" for adventure complete (show full map, fit within container)
  // Use "xMidYMid slice" for gameplay (consistent room sizes, clip if needed)
  const preserveAspectRatio = fitBounds ? 'xMidYMid meet' : 'xMidYMid slice';
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBoxX} ${viewBoxY} ${viewBoxWidth} ${viewBoxHeight}" preserveAspectRatio="${preserveAspectRatio}">`;
  if (paper) {
    svg += `<rect x="${viewBoxX}" y="${viewBoxY}" width="${viewBoxWidth}" height="${viewBoxHeight}" fill="#faf6ea"/>`;
  }

  // Render corridors first (only if both areas are discovered)
  if (level.corridors) {
    Object.values(level.corridors).forEach(corridor => {
      const fromArea = level.areas[corridor.fromArea];
      const toArea = level.areas[corridor.toArea];
      const fromDiscovered = discoveredAreaIds.has(corridor.fromArea);
      const toDiscovered = discoveredAreaIds.has(corridor.toArea);

      // Only render corridor if BOTH areas are discovered
      if (!fromDiscovered || !toDiscovered) {
        return;
      }

      const isSecret = corridor.hidden || corridor.secret || (discoveredCorridors && corridor.isSecret);
      if (discoveredCorridors && isSecret && !discoveredCorridors.includes(corridor.id)) {
        return;
      }
      const strokeColor = paper ? INK : (isSecret ? '#8b5cf6' : '#4b5563');
      const strokeDasharray = isSecret ? '4,2' : 'none';
      const corridorWidth = paper ? 4 : 2;

      const pathStr = corridor.path.map((pt, i) => {
        const x = pt.x * cellSize;
        const y = pt.y * cellSize;
        return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
      }).join(' ');

      svg += `<path d="${pathStr}" stroke="${strokeColor}" stroke-width="${corridorWidth}" fill="none" stroke-dasharray="${strokeDasharray}"/>`;
    });
  }

  // Stubs toward undiscovered areas (and stair markers), with option letters in circles
  function renderStubs() {
    const letters = new Map(optionStubs.map(o => [o.corridorId, o.letter]));
    const letterBadge = (cx, cy, letter) => `<circle cx="${cx}" cy="${cy}" r="${cellSize * 0.8}" fill="#fffdf5" stroke="${INK}" stroke-width="3"/><text x="${cx}" y="${cy + cellSize * 0.4}" text-anchor="middle" fill="${INK}" font-family="Georgia, serif" font-size="${cellSize * 1.1}" font-weight="700">${esc(letter)}</text>`;
    const stairSlots = new Map();
    let out = '';
    Object.values(level.corridors || {}).forEach(c => {
      const isSecret = c.hidden || c.secret || c.isSecret;
      if (discoveredCorridors && isSecret && !discoveredCorridors.includes(c.id)) return;
      const fromHere = discoveredAreaIds.has(c.fromArea);
      const toHere = discoveredAreaIds.has(c.toArea);
      if (fromHere === toHere) return;
      const hereId = fromHere ? c.fromArea : c.toArea;
      const otherId = fromHere ? c.toArea : c.fromArea;
      const here = level.areas[hereId];
      const letter = letters.get(c.id);
      if (VERTICAL.test(c.connectionType || '')) {
        const slot = stairSlots.get(hereId) || 0;
        stairSlots.set(hereId, slot + 1);
        const up = (level.areas[otherId]?.floor ?? 0) > (here.floor ?? 0);
        const sx = (here.rect.x + here.rect.w) * cellSize - cellSize * 1.4 - slot * cellSize * 5.5;
        const sy = (here.rect.y + here.rect.h) * cellSize - cellSize * 1.4;
        const r = cellSize * 0.7;
        const run = up ? [[-1.2, 1], [-0.4, 1], [-0.4, 0.33], [0.4, 0.33], [0.4, -0.33], [1.2, -0.33], [1.2, -1]] : [[-1.2, -1], [-0.4, -1], [-0.4, -0.33], [0.4, -0.33], [0.4, 0.33], [1.2, 0.33], [1.2, 1]];
        const treads = run.map(([px, py], i) => `${i === 0 ? 'M' : 'L'} ${sx + px * r} ${sy + py * r}`).join(' ');
        const ay = up ? -0.45 : 0.45;
        const head = up ? `${sx - 0.8 * r},${sy + (ay - 0.7) * r} ${sx - 1.4 * r},${sy + (ay + 0.3) * r} ${sx - 0.2 * r},${sy + (ay + 0.3) * r}` : `${sx - 0.8 * r},${sy + (ay + 0.7) * r} ${sx - 1.4 * r},${sy + (ay - 0.3) * r} ${sx - 0.2 * r},${sy + (ay - 0.3) * r}`;
        out += `<g data-testid="stair-${c.id}" data-direction="${up ? 'up' : 'down'}"><path d="${treads}" stroke="${INK}" stroke-width="3" fill="none"/><polygon points="${head}" fill="${INK}"/>${letter ? letterBadge(sx - cellSize * 2.4, sy, letter) : ''}</g>`;
        return;
      }
      if (!c.path || !c.path.length) return;
      // Same side rule as the exit list, so the picture and the option text agree
      const door = fromHere ? c.path[0] : c.path[c.path.length - 1];
      const { x: rx, y: ry, w: rw, h: rh } = here.rect;
      const side = door.x <= rx ? 'left' : door.x >= rx + rw ? 'right' : door.y <= ry ? 'top' : 'bottom';
      const alongX = Math.min(Math.max(door.x, rx + 1), rx + rw - 1);
      const alongY = Math.min(Math.max(door.y, ry + 1), ry + rh - 1);
      const edge = {
        left: { x: rx, y: alongY, dx: -1, dy: 0 }, right: { x: rx + rw, y: alongY, dx: 1, dy: 0 },
        top: { x: alongX, y: ry, dx: 0, dy: -1 }, bottom: { x: alongX, y: ry + rh, dx: 0, dy: 1 }
      }[side];
      const stub = [
        { x: edge.x * cellSize, y: edge.y * cellSize },
        { x: (edge.x + edge.dx * 3) * cellSize, y: (edge.y + edge.dy * 3) * cellSize }
      ];
      const end = stub[1];
      const d = stub.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
      const mark = letter ? letterBadge(end.x, end.y, letter)
        : `<text x="${end.x}" y="${end.y + cellSize * 0.5}" text-anchor="middle" fill="${INK}" font-family="Georgia, serif" font-size="${cellSize * 1.5}" font-weight="700">?</text>`;
      out += `<g data-testid="stub-${c.id}" data-side="${side}" data-end="${end.x},${end.y}"><path d="${d}" stroke="${INK}" stroke-width="4" fill="none" stroke-dasharray="${isSecret ? '4,2' : 'none'}"/>${mark}</g>`;
    });
    return out;
  }

  // Paper-mode room label: wrapped, sized to the room, never truncated
  function paperLabel(name, x, y, w, h) {
    if (!name) return '';
    const words = String(name).split(' ');
    const mid = Math.ceil(words.length / 2);
    const lines = name.length > 8 && words.length > 1 ? [words.slice(0, mid).join(' '), words.slice(mid).join(' ')] : [name];
    const longest = Math.max(...lines.map(l => l.length));
    const fontSize = Math.max(11, Math.min(24, (w * 0.8) / (longest * 0.72), h / 4));
    return lines.map((line, i) => `<text x="${x + w / 2}" y="${y + h / 2 + (i - (lines.length - 1) / 2) * fontSize * 1.15 + fontSize * 0.35}" text-anchor="middle" fill="${INK}" font-family="Georgia, 'Times New Roman', serif" font-size="${fontSize}" font-weight="600">${esc(line)}</text>`).join('');
  }

  // Render areas
  discoveredAreaIds.forEach(areaId => {
    const area = level.areas[areaId];
    if (!area) return;

    const x = area.rect.x * cellSize;
    const y = area.rect.y * cellSize;
    const w = area.rect.w * cellSize;
    const h = area.rect.h * cellSize;

    // Area color based on type
    let fillColor = '#a78bfa'; // normal
    let fillOpacity = 0.3;
    let strokeColor = '#a78bfa';
    let strokeWidth = 1;  // Thinner walls

    if (area.type === 'start') {
      fillColor = '#4ade80';
      strokeColor = '#4ade80';
    } else if (area.type === 'boss') {
      fillColor = '#f87171';
      strokeColor = '#f87171';
    } else if (area.type === 'treasure') {
      fillColor = '#fbbf24';
      strokeColor = '#fbbf24';
    } else if (area.type === 'exit') {
      fillColor = '#06b6d4';
      strokeColor = '#06b6d4';
    }

    // Highlight current player location
    if (areaId === playerAreaId) {
      strokeWidth = 2;  // Slightly thicker for current area
    }

    if (paper) {
      svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fffdf5" stroke="${INK}" stroke-width="${areaId === playerAreaId ? 6 : 4}"/>`;
      svg += paperLabel(labels ? labels[areaId] : area.name, x, y, w, h);
      if (areaId === playerAreaId && !hidePlayer) {
        const mx = x + w / 2;
        const my = y + h * 0.2;
        svg += `<g data-testid="cats-marker"><polygon points="${mx - 14},${my - 4} ${mx - 12},${my - 22} ${mx - 3},${my - 12}" fill="${INK}"/><polygon points="${mx + 14},${my - 4} ${mx + 12},${my - 22} ${mx + 3},${my - 12}" fill="${INK}"/><circle cx="${mx}" cy="${my}" r="14" fill="${INK}"/></g>`;
      }
      return;
    }

    svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fillColor}" fill-opacity="${fillOpacity}" stroke="${strokeColor}" stroke-width="${strokeWidth}"/>`;

    const labelX = x + (w / 2);
    const labelY = y + (h / 2);

    // Adaptive font size based on area dimensions (smaller areas = smaller font)
    const areaSize = Math.min(w, h);
    let fontSize = 42;  // Default font size
    if (areaSize < 300) {
      fontSize = 28;  // Smaller font for cramped areas (6x6 grid = 240px)
    } else if (areaSize < 400) {
      fontSize = 34;  // Medium font for mid-sized areas (8x8 grid = 320px)
    }

    const lineSpacing = fontSize * 0.6;  // 60% of font size for line spacing

    // Name label (larger, centered) - split into multiple lines if needed
    const nameText = labels ? labels[areaId] : area.name;
    if (nameText) {
      const nameStr = String(nameText);
      const words = nameStr.split(' ');
      if (nameStr.length > 8 && words.length > 1) {
        // Split into two lines
        const mid = Math.ceil(words.length / 2);
        const line1 = words.slice(0, mid).join(' ');
        const line2 = words.slice(mid).join(' ');
        svg += `<text x="${labelX}" y="${labelY - lineSpacing}" text-anchor="middle" dominant-baseline="middle" fill="#e9d5ff" font-size="${fontSize}" font-weight="500">${esc(line1)}</text>`;
        svg += `<text x="${labelX}" y="${labelY + lineSpacing}" text-anchor="middle" dominant-baseline="middle" fill="#e9d5ff" font-size="${fontSize}" font-weight="500">${esc(line2)}</text>`;
      } else {
        const truncatedName = nameStr.length > 15 ? nameStr.substring(0, 13) + '...' : nameStr;
        svg += `<text x="${labelX}" y="${labelY}" text-anchor="middle" dominant-baseline="middle" fill="#e9d5ff" font-size="${fontSize}" font-weight="500">${esc(truncatedName)}</text>`;
      }
    }

    // Player marker (larger circle with dot above center to avoid overlapping name)
    // Hidden when hidePlayer is true (adventure complete summary)
    if (areaId === playerAreaId && !hidePlayer) {
      const playerY = y + (h * 0.18);  // Position at 18% down to avoid name overlap
      svg += `<circle cx="${labelX}" cy="${playerY}" r="18" fill="#60a5fa" stroke="#fff" stroke-width="2.5"/>`;
      svg += `<circle cx="${labelX}" cy="${playerY}" r="6" fill="#fff"/>`;
    }

    // Content indicators (positioned with more padding from corner, sized to match text)
    if (area.metadata) {
      // Scale icon size to match adaptive font
      const iconSize = fontSize * 1.0;  // Icons same size as font
      const iconSpacing = iconSize * 1.25;  // Space between icons
      const iconPadding = Math.max(iconSize * 0.95, 28);  // Padding from edge

      const iconX = x + iconPadding + 5;
      let iconY = y + iconPadding + 8;

      // Encounters: Always show immediately (player is alerted upon entering room)
      // Items/Clues: Show if area has been visited (player can see them in the room)
      // We show items/clues in visited areas because:
      // 1. The narrator may describe them in the room narration
      // 2. Auto-loot happens when player defeats encounters
      // 3. It's more intuitive for players to see what's in rooms they've been to
      const areaVisited = discoveredAreaIds.has(areaId);

      // Render icon without background
      const iconDisplaySize = iconSize * 1.3;  // 30% larger icons

      if (area.metadata.encounters && area.metadata.encounters.length > 0) {
        // Show encounter icon immediately (active or defeated)
        area.metadata.encounters.forEach(encounter => {
          if (encounter.defeated) {
            // Show defeated encounter with skull emoji
            svg += `<text x="${iconX}" y="${iconY}" text-anchor="middle" dominant-baseline="middle" font-size="${iconDisplaySize}" opacity="0.6">💀</text>`;
          } else {
            // Show active encounter normally
            svg += `<text x="${iconX}" y="${iconY}" text-anchor="middle" dominant-baseline="middle" font-size="${iconDisplaySize}">${esc(encounterIcon)}</text>`;
          }
          iconY += iconSpacing;
        });
      }

      if (areaVisited && area.metadata.items && area.metadata.items.length > 0) {
        // Show item icon in visited areas if there are untaken items
        const hasUntakenItems = area.metadata.items.some(item => !item.taken);
        if (hasUntakenItems) {
          svg += `<text x="${iconX}" y="${iconY}" text-anchor="middle" dominant-baseline="middle" font-size="${iconDisplaySize}">💎</text>`;
          iconY += iconSpacing;
        }
      }

      if (areaVisited && area.metadata.clues && area.metadata.clues.length > 0) {
        // Show clue icon in visited areas
        svg += `<text x="${iconX}" y="${iconY}" text-anchor="middle" dominant-baseline="middle" font-size="${iconDisplaySize}">🔍</text>`;
      }
    }
  });

  // Render doors AFTER areas so they appear on top
  if (showDoors && level.corridors) {
    Object.values(level.corridors).forEach(corridor => {
      const fromDiscovered = discoveredAreaIds.has(corridor.fromArea);
      const toDiscovered = discoveredAreaIds.has(corridor.toArea);

      if (corridor.path && corridor.path.length > 0) {
        const firstPoint = corridor.path[0];
        const lastPoint = corridor.path[corridor.path.length - 1];
        const fromArea = level.areas[corridor.fromArea];
        const toArea = level.areas[corridor.toArea];

        // Render door on discovered area side
        if (fromDiscovered && fromArea?.doors) {
          const door = fromArea.doors.find(d => d.x === firstPoint.x && d.y === firstPoint.y);
          if (door) {
            const doorX = door.x * cellSize;
            const doorY = door.y * cellSize;
            svg += `<circle cx="${doorX}" cy="${doorY}" r="6" fill="#fbbf24" stroke="#fff" stroke-width="1.5"/>`;
          }
        }

        if (toDiscovered && toArea?.doors) {
          const door = toArea.doors.find(d => d.x === lastPoint.x && d.y === lastPoint.y);
          if (door) {
            const doorX = door.x * cellSize;
            const doorY = door.y * cellSize;
            svg += `<circle cx="${doorX}" cy="${doorY}" r="6" fill="#fbbf24" stroke="#fff" stroke-width="1.5"/>`;
          }
        }
      }
    });
  }

  if (optionStubs) {
    svg += renderStubs();
  }

  svg += '</svg>';

  // Build HTML legend (positioned with CSS, not in SVG)
  let legendHtml = '';
  if (!hideLegend) {
    const legendItems = [];

    // Check what elements exist on discovered areas
    let hasActiveEncounters = false;
    let hasDefeatedEncounters = false;
    let hasItems = false;
    let hasDoors = false;
    let hasClues = false;

    discoveredAreaIds.forEach(areaId => {
      const area = level.areas[areaId];
      if (area?.metadata) {
        if (area.metadata.encounters && area.metadata.encounters.length > 0) {
          area.metadata.encounters.forEach(enc => {
            if (enc.defeated) {
              hasDefeatedEncounters = true;
            } else {
              hasActiveEncounters = true;
            }
          });
        }
        if (area.metadata.items && area.metadata.items.length > 0) hasItems = true;
        if (area.metadata.clues && area.metadata.clues.length > 0) hasClues = true;
      }
      if (area?.doors && area.doors.length > 0) hasDoors = true;
    });

    // Only show elements that appear on the map
    if (hasDoors) legendItems.push({ type: 'door', label: 'Door', icon: '<span class="legend-door"></span>' });
    if (hasActiveEncounters) legendItems.push({ type: 'encounter', label: 'Encounter', icon: esc(encounterIcon) });
    if (hasDefeatedEncounters) legendItems.push({ type: 'defeated', label: 'Defeated', icon: '💀' });
    if (hasItems) legendItems.push({ type: 'item', label: 'Item', icon: '💎' });
    if (hasClues) legendItems.push({ type: 'clue', label: 'Clue', icon: '🔍' });
    if (playerAreaId && !hidePlayer) legendItems.push({ type: 'player', label: 'Player', icon: '<span class="legend-player"></span>' });

    const legendItemsHtml = legendItems.map(item => {
      return `<div class="legend-item legend-${item.type}"><span class="legend-icon">${item.icon}</span><span class="legend-label">${item.label}</span></div>`;
    }).join('');

    legendHtml = `<div class="mud-map-legend">${legendItemsHtml}</div>`;
  }

  return { svg, legendHtml };
}

// Export for Node.js
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { renderProgressiveMapSVG };
}

// Export for browser
if (typeof window !== 'undefined') {
  window.renderProgressiveMapSVG = renderProgressiveMapSVG;
}
