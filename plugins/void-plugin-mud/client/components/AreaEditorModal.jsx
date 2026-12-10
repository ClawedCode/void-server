import { useState } from 'react';
import { Trash2, Skull, Gem, Search } from 'lucide-react';
import LibraryModal from './library/LibraryModal';
import useMudLibrary from '../hooks/useMudLibrary';

// Library entries usable on a map of this theme (untagged entries count as "any")
const forTheme = (entries, theme) => entries.filter(entry => (entry.theme || 'any') === 'any' || entry.theme === theme);

const hints = entry => [
  entry.preferredDepth && entry.preferredDepth !== 'any' ? `[${entry.preferredDepth}]` : '',
  entry.preferredRoomRoles?.length ? `{${entry.preferredRoomRoles.join(',')}}` : '',
  entry.preferredLocations?.length ? `prefers ${entry.preferredLocations.slice(0, 2).join(', ')}` : '',
  entry.avoidLocations?.length ? `avoids ${entry.avoidLocations.slice(0, 2).join(', ')}` : ''
].filter(Boolean).join(' ');

const optionLabel = entry => [entry.name || entry.id, entry.type ? `(${entry.type})` : '', hints(entry)].filter(Boolean).join(' ');

const DETAILS = {
  encounters: entry => `HP: ${entry.hp ?? '?'} | AC: ${entry.ac ?? '?'} | DMG: ${entry.damage ?? '?'}`,
  items: entry => [entry.type, entry.value ? `Value: ${entry.value}` : ''].filter(Boolean).join(' | '),
  clues: entry => entry.description
};

// Placed entries for one content kind plus a select to add more
const ContentSection = ({ kind, title, icon: Icon, iconClass, placed, library, onAdd, onRemove }) => (
  <section className="space-y-2" data-testid={`area-${kind}`}>
    <h3 className="flex items-center gap-2 border-b border-[var(--color-border)] pb-1 text-sm font-semibold uppercase text-[var(--color-text-primary)]">
      <Icon className={`w-4 h-4 ${iconClass}`} /> {title}
    </h3>
    {placed.length === 0 && <p className="text-xs text-[var(--color-text-secondary)]">None</p>}
    {placed.map((entry, index) => {
      const known = library.find(candidate => candidate.id === entry.id);
      return (
        <div key={`${entry.id}-${index}`} className="flex items-center justify-between gap-2 rounded border border-[var(--color-border)] px-3 py-2">
          <div className="min-w-0">
            <div className="text-sm text-[var(--color-text-primary)]">{known?.name || entry.name || entry.id}</div>
            {known && <div className="truncate text-xs text-[var(--color-text-secondary)]">{DETAILS[kind](known)}</div>}
          </div>
          <button type="button" onClick={() => onRemove(index)} aria-label={`Remove ${entry.id}`} className="text-[var(--color-error)] hover:opacity-80">
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      );
    })}
    <select
      aria-label={`Add ${title.toLowerCase()}`}
      value=""
      onChange={e => e.target.value && onAdd(e.target.value)}
      className="form-input"
    >
      <option value="">Add {title.toLowerCase()}...</option>
      {library.map(entry => <option key={entry.id} value={entry.id}>{optionLabel(entry)}</option>)}
    </select>
  </section>
);

const startingDraft = area => ({
  ...area,
  name: area.name || `Area ${area.id}`,
  description: area.description || '',
  metadata: {
    ...area.metadata,
    encounters: area.metadata?.encounters || [],
    items: area.metadata?.items || [],
    clues: area.metadata?.clues || [],
    features: area.metadata?.features || {}
  }
});

/**
 * Edit one map area's name, description, location and placed content.
 * onSave(areaId, area) resolves truthy when stored; the modal then closes.
 */
export default function AreaEditorModal({ area, theme, onSave, onClose }) {
  const [draft, setDraft] = useState(() => startingDraft(area));
  const [saving, setSaving] = useState(false);
  const encounters = useMudLibrary('encounters');
  const items = useMudLibrary('items');
  const clues = useMudLibrary('clues');
  const locations = useMudLibrary('locations');

  const library = {
    encounters: forTheme(encounters.items, theme),
    items: forTheme(items.items, theme),
    clues: forTheme(clues.items, theme),
    locations: forTheme(locations.items, theme)
  };
  const location = library.locations.find(loc => loc.id === draft.location);

  const setContent = (kind, list) => setDraft(prev => ({ ...prev, metadata: { ...prev.metadata, [kind]: list } }));

  // Placed entries carry the per-game state flags the engine expects
  const placedEntry = (kind, id) => {
    if (kind === 'encounters') return { id, defeated: false };
    if (kind === 'items') return { id, taken: false };
    const clue = library.clues.find(entry => entry.id === id);
    return { id, name: clue?.name, description: clue?.description, triggerPhrases: clue?.triggerPhrases || [], revealed: false };
  };

  const add = kind => id => setContent(kind, [...draft.metadata[kind], placedEntry(kind, id)]);
  const remove = kind => index => setContent(kind, draft.metadata[kind].filter((_, i) => i !== index));

  const save = async () => {
    setSaving(true);
    const saved = await onSave(area.id, draft);
    setSaving(false);
    if (saved) onClose();
  };

  const sectionProps = kind => ({ kind, placed: draft.metadata[kind], library: library[kind], onAdd: add(kind), onRemove: remove(kind) });

  return (
    <LibraryModal title={`Edit Area: ${area.id}`} onClose={onClose} wide>
      <div className="grid gap-6 lg:grid-cols-2" data-testid="area-editor">
        <div className="space-y-4">
          <div>
            <label className="form-label" htmlFor="area-name">Area name</label>
            <input id="area-name" type="text" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} className="form-input" />
          </div>
          <div>
            <label className="form-label" htmlFor="area-description">Description</label>
            <textarea id="area-description" rows={3} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} className="form-input" />
          </div>
          <div>
            <label className="form-label" htmlFor="area-location">Location template</label>
            <select
              id="area-location"
              value={draft.location || ''}
              onChange={e => {
                const picked = library.locations.find(loc => loc.id === e.target.value);
                setDraft({ ...draft, location: e.target.value || undefined, locationName: picked?.name || null });
              }}
              className="form-input"
            >
              <option value="">None</option>
              {library.locations.map(loc => (
                <option key={loc.id} value={loc.id}>
                  {[loc.name || loc.id, loc.size ? `[${loc.size}]` : '', loc.preferredRoomRoles?.length ? `{${loc.preferredRoomRoles.join(',')}}` : ''].filter(Boolean).join(' ')}
                </option>
              ))}
            </select>
            {location && <p className="mt-1 text-xs text-[var(--color-text-secondary)]">{location.description}</p>}
          </div>
          <ContentSection {...sectionProps('encounters')} title="Encounters" icon={Skull} iconClass="text-[var(--color-error)]" />
        </div>
        <div className="space-y-4">
          <ContentSection {...sectionProps('items')} title="Items" icon={Gem} iconClass="text-[var(--color-warning)]" />
          <ContentSection {...sectionProps('clues')} title="Clues" icon={Search} iconClass="text-[var(--color-info)]" />
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] pt-3">
        <div className="font-mono text-xs text-[var(--color-text-secondary)]">
          Type: {area.type} | Position: {area.rect.x},{area.rect.y} | Size: {area.rect.w}x{area.rect.h}
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="btn btn-secondary">Cancel</button>
          <button type="button" onClick={save} disabled={saving} className="btn btn-primary">Save Changes</button>
        </div>
      </div>
    </LibraryModal>
  );
}
