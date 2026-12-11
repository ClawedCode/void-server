// Pure helpers for the World Lab page (staging and balance tabs), kept free of React so they can be tested.

export const STATUS_BADGE = {
  queued: 'badge-secondary',
  running: 'badge-info',
  ready: 'badge-success',
  failed: 'badge-danger',
  promoted: 'badge-info'
};

export const OUTCOME_BADGE = {
  victory: 'badge-success',
  death: 'badge-danger',
  softlock: 'badge-warning',
  'max-steps': 'badge-secondary'
};

export const SIZES = ['small', 'medium', 'large', 'xl'];

export const POLICIES = [
  { value: 'explorer', label: 'Explorer', description: 'Visit every reachable room, then head for a goal' },
  { value: 'completionist', label: 'Completionist', description: 'Also search every room and loot every NPC' },
  { value: 'speedrunner', label: 'Speedrunner', description: 'Shortest path to the nearest goal' },
  { value: 'random', label: 'Random walk', description: 'Seeded random moves, searches and fights' }
];

// Batch requests: `count` worlds with the same settings; seeds count up from firstSeed (or are left to the server)
export const buildBatch = ({ theme, size, roomCount, count, firstSeed, replaceMapId }) =>
  Array.from({ length: count }, (_, i) => ({
    theme,
    size,
    roomCount,
    ...(Number.isInteger(firstSeed) ? { seed: firstSeed + i } : {}),
    ...(replaceMapId ? { replaceMapId } : {})
  }));

const KIND_LABEL = { room: 'room', item: 'item', encounter: 'NPC', clue: 'clue', map: 'map' };

// "R1 north → R9", "room R2 · item lamp", ...
export const pointerLabel = pointer => {
  if (!pointer) return '';
  if (pointer.kind === 'exit') return `${pointer.room} ${pointer.direction} → ${pointer.to}`;
  const head = [KIND_LABEL[pointer.kind] || pointer.kind, pointer.id].filter(Boolean).join(' ');
  const extra = [
    pointer.item && `item ${pointer.item}`,
    pointer.encounter && `NPC ${pointer.encounter}`,
    pointer.clue && `clue ${pointer.clue}`,
    pointer.room && `room ${pointer.room}`,
    pointer.field
  ].filter(Boolean);
  return [head, ...extra].join(' · ');
};

export const formatDelta = delta => (typeof delta !== 'number' ? '—' : delta > 0 ? `+${delta}` : String(delta));

const DIFF_PARTS = [
  ['rooms', 'Rooms'],
  ['exits', 'Exits'],
  ['items', 'Items'],
  ['encounters', 'NPCs'],
  ['clues', 'Clues']
];

const entryLine = entry => [entry.id, entry.name].filter(Boolean).join(' ');
const exitLine = exit => `${exit.room} ${exit.direction} → ${exit.to}`;

// Diff parts that have changes, as lines of text
export const diffSections = diff =>
  DIFF_PARTS.map(([key, label]) => {
    const part = diff?.[key] || {};
    const isExit = key === 'exits';
    const line = isExit ? exitLine : entryLine;
    return {
      key,
      label,
      added: (part.added || []).map(line),
      removed: (part.removed || []).map(line),
      changed: (part.changed || []).map(e =>
        isExit ? `${e.room} ${e.direction}: ${e.from} → ${e.to}` : `${entryLine(e)} (${e.fields.join(', ')})`
      )
    };
  }).filter(section => section.added.length || section.removed.length || section.changed.length);

// The report's rule groups, each with its issues
export const issuesByGroup = report =>
  (report?.groups || []).map(group => ({ ...group, issues: report.issues.filter(issue => issue.code === group.code) }));

// Two runs at most are compared; picking a third drops the oldest pick
export const toggleCompare = (selected, id) =>
  selected.includes(id) ? selected.filter(s => s !== id) : [...selected, id].slice(-2);
