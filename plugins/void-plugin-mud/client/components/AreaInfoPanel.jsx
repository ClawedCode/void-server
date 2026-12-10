import { Pencil, Skull, Gem, Search } from 'lucide-react';

const byId = (list, id) => list.find(entry => entry.id === id) || null;

const FEATURES = [['isDark', 'Dark'], ['isBossArea', 'Boss area'], ['isTreasureArea', 'Treasure'], ['isExit', 'Exit']];

const Encounter = ({ placed, entry }) => {
  const max = entry?.hp ?? placed.maxHP ?? null;
  const current = placed.defeated ? 0 : placed.currentHP ?? max;
  const tone = placed.defeated ? 'text-[var(--color-text-secondary)] line-through' : 'text-[var(--color-error)]';
  return (
    <li className="space-y-1">
      <div className={tone}>{entry?.name || placed.id}{entry?.type === 'boss' ? ' (boss)' : ''}</div>
      <div className="text-[var(--color-text-secondary)]">
        {placed.defeated ? 'Defeated' : `HP ${current ?? '?'} / ${max ?? '?'}`}
        {entry?.ac !== undefined && ` · AC ${entry.ac}`}
        {entry?.attacks?.length ? ` · ${entry.attacks.join(', ')}` : ''}
      </div>
    </li>
  );
};

/**
 * Game-master view of one area at the viewed turn: encounters with their HP, items not
 * yet taken, revealed clues and features. Hidden from players; never rendered on cards.
 */
export default function AreaInfoPanel({ area, here, encounters = [], items = [], onEdit }) {
  if (!area) {
    return <div className="card text-sm text-[var(--color-text-secondary)]" data-testid="mud-area-info">No area selected</div>;
  }

  const meta = area.metadata || {};
  const placedEncounters = meta.encounters || [];
  const availableItems = (meta.items || []).filter(item => !item.taken);
  const revealedClues = (meta.clues || []).filter(clue => clue.revealed);
  const features = FEATURES.filter(([key]) => meta.features?.[key]);

  return (
    <div className="card space-y-3 font-mono text-xs" data-testid="mud-area-info">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[var(--color-primary)]">{area.locationName || area.name || area.id}</h3>
          <div className="text-[var(--color-text-secondary)]">
            {area.id} · {area.type || 'normal'}{here ? ' · hero is here' : ''}
          </div>
        </div>
        {onEdit && (
          <button type="button" onClick={() => onEdit(area.id)} className="btn btn-secondary btn-sm flex items-center gap-1">
            <Pencil className="w-3 h-3" /> Edit
          </button>
        )}
      </div>

      {placedEncounters.length > 0 && (
        <section>
          <div className="mb-1 flex items-center gap-1 text-[var(--color-error)]"><Skull className="w-3 h-3" /> Encounters</div>
          <ul className="space-y-2">
            {placedEncounters.map((placed, i) => <Encounter key={`${placed.id}-${i}`} placed={placed} entry={byId(encounters, placed.id)} />)}
          </ul>
        </section>
      )}

      {availableItems.length > 0 && (
        <section>
          <div className="mb-1 flex items-center gap-1 text-[var(--color-warning)]"><Gem className="w-3 h-3" /> Items</div>
          <ul className="space-y-0.5">
            {availableItems.map((item, i) => <li key={`${item.id}-${i}`}>• {byId(items, item.id)?.name || item.id}</li>)}
          </ul>
        </section>
      )}

      {revealedClues.length > 0 && (
        <section>
          <div className="mb-1 flex items-center gap-1 text-[var(--color-info)]"><Search className="w-3 h-3" /> Clues</div>
          <ul className="space-y-0.5">
            {revealedClues.map((clue, i) => <li key={`${clue.id}-${i}`}>• {clue.name || clue.id}: {clue.description || clue.text}</li>)}
          </ul>
        </section>
      )}

      {features.length > 0 && (
        <div className="text-[var(--color-text-secondary)]">{features.map(([, label]) => label).join(' · ')}</div>
      )}

      {placedEncounters.length === 0 && availableItems.length === 0 && revealedClues.length === 0 && (
        <div className="text-[var(--color-text-secondary)]">No encounters or items here</div>
      )}
    </div>
  );
}
