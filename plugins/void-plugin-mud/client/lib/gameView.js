// Pure helpers for viewing a loaded game ({ metadata, map, turns, ... }) at a given turn.
// Turn 1 is the invitation response plus the opening narration; play turns start at 2.

export const findTurn = (game, n) => game?.turns?.find(turn => turn.turn === n) || null;

export const latestTurnNumber = game => game?.turns?.at(-1)?.turn ?? 0;

// Requested turn clamped to the turns that exist; 0 means "before turn 1" (the invitation)
export const viewedTurnNumber = (game, requested) => {
  const latest = latestTurnNumber(game);
  if (!Number.isInteger(requested)) return latest;
  return Math.max(0, Math.min(requested, latest));
};

const lastTurnUpTo = (game, n) => (game?.turns || []).filter(turn => turn.turn <= n).at(-1) || null;

const restore = (list, saved, key) => (list || []).map(entry => {
  const state = saved?.find(candidate => candidate.id === entry.id);
  if (!state) return entry;
  const next = { ...entry, [key]: state[key] };
  if (key === 'defeated') {
    next.looted = state.looted || false;
    if (state.currentHP !== null && state.currentHP !== undefined) next.currentHP = state.currentHP;
  }
  return next;
});

// Copy of the game map with the encounter/item state recorded by the last turn at or before n
export const mapAtTurn = (game, n) => {
  const map = game?.map;
  if (!map?.level?.areas) return map || null;
  const discovery = lastTurnUpTo(game, n)?.discoveryState;
  if (!discovery) return map;
  const areas = Object.fromEntries(Object.entries(map.level.areas).map(([id, area]) => {
    const encounters = discovery.encounters && Object.hasOwn(discovery.encounters, id) ? discovery.encounters[id] : null;
    const items = discovery.items && Object.hasOwn(discovery.items, id) ? discovery.items[id] : null;
    if (!encounters && !items) return [id, area];
    const metadata = { ...area.metadata };
    if (encounters) metadata.encounters = restore(metadata.encounters, encounters, 'defeated');
    if (items) metadata.items = restore(metadata.items, items, 'taken');
    return [id, { ...area, metadata }];
  }));
  return { ...map, level: { ...map.level, areas } };
};

export const startAreaId = game => game?.map?.metadata?.startArea || null;

// Area the hero stands in after turn n (the start area before any turn)
export const areaIdAtTurn = (game, n) => lastTurnUpTo(game, n)?.areaId || startAreaId(game);

// Hero after turn n, or null before turn 1
export const heroAtTurn = (game, n) => {
  const turn = lastTurnUpTo(game, n);
  return turn ? turn.heroStateAfter || turn.heroState || null : null;
};

// Areas in visiting order up to turn n: the start area once turn 1 exists, then each turn's area
const visitedInOrder = (game, n) => {
  const ids = (game?.turns || []).filter(turn => turn.turn <= n).map(turn => turn.areaId).filter(Boolean);
  return ids.length && startAreaId(game) ? [startAreaId(game), ...ids] : ids;
};

export const discoveredAreaIds = (game, n) => [...new Set(visitedInOrder(game, n))];

// Level restricted to discovered areas and the corridors between them
export const discoveredLevel = (level, areaIds) => {
  if (!level?.areas) return null;
  const known = new Set(areaIds.filter(id => Object.hasOwn(level.areas, id)));
  const areas = Object.fromEntries([...known].map(id => [id, level.areas[id]]));
  const corridors = Object.fromEntries(Object.entries(level.corridors || {})
    .filter(([, corridor]) => known.has(corridor.fromArea) && known.has(corridor.toArea)));
  return { ...level, areas, corridors };
};

// Area names visited up to turn n, consecutive repeats collapsed
export const navigationPath = (game, n) => {
  const areas = game?.map?.level?.areas || {};
  const nameOf = id => (Object.hasOwn(areas, id) && (areas[id].locationName || areas[id].name)) || id;
  const path = [];
  for (const id of visitedInOrder(game, n)) {
    const name = nameOf(id);
    if (path.at(-1) !== name) path.push(name);
  }
  return path;
};

// Splits [[Name]] markers out of narration so they can be highlighted as text, never as markup
export const splitMarkup = text => String(text ?? '').split(/(\[\[[^\]]+\]\])/).filter(Boolean).map(part => {
  const match = part.match(/^\[\[([^\]]+)\]\]$/);
  return match ? { highlight: true, text: match[1] } : { highlight: false, text: part };
});

// CSP for card HTML previewed in a sandboxed srcdoc iframe (same policy the card route sends)
export const CARD_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'";

const escapeAttribute = value => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

// Card HTML with the CSP added as a meta tag, for an iframe that has no response headers
export const withCardCsp = html => {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(CARD_CSP)}">`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, tag => `${tag}${meta}`) : `${meta}${html}`;
};
