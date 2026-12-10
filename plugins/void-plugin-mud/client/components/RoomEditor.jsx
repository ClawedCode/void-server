import AreaEditorModal from './AreaEditorModal';

/**
 * Edits one area of a game's own map (name, description, placed encounters, items, clues).
 * `area` comes from the game's base map, not the per-turn view, so saved content applies
 * from the start; onSave(areaId, updates) resolves truthy once stored.
 */
export default function RoomEditor({ area, theme, onSave, onClose }) {
  const save = (areaId, draft) => onSave(areaId, {
    name: draft.name,
    description: draft.description,
    metadata: draft.metadata
  });
  return <AreaEditorModal area={area} theme={theme} onSave={save} onClose={onClose} />;
}
