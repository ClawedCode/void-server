const STATS = [['strength', 'STR'], ['dexterity', 'DEX'], ['wisdom', 'WIS'], ['charisma', 'CHA']];

const hpTone = percent => (percent > 60 ? 'bg-[var(--color-success)]' : percent > 30 ? 'bg-[var(--color-warning)]' : 'bg-[var(--color-error)]');

const itemName = (hero, entry) => (typeof entry === 'object' ? entry?.name : hero.inventory?.find(item => item.id === entry)?.name || entry);

// Hero after the viewed turn: level, HP, stats, equipment, inventory and location
export default function StatsPanel({ hero, locationName }) {
  if (!hero) {
    return (
      <div className="card text-sm text-[var(--color-text-secondary)]" data-testid="mud-stats">
        No hero yet: the hero appears with turn 1.
      </div>
    );
  }

  const max = hero.hp?.max || 1;
  const current = Math.max(0, hero.hp?.current ?? 0);
  const percent = Math.round((current / max) * 100);
  const { weapon, armor } = hero.equipment || {};

  return (
    <div className="card space-y-3 font-mono text-xs" data-testid="mud-stats">
      <div>
        <h3 className="text-sm font-bold text-[var(--color-primary)]">{hero.name || 'Adventurer'}</h3>
        <div className="text-[var(--color-text-secondary)]">Level {hero.level} · {hero.xp} XP</div>
      </div>

      <div>
        <div className="mb-1 flex justify-between">
          <span>HP</span>
          <span data-testid="mud-hero-hp">{current} / {max}</span>
        </div>
        <div className="h-2 w-full rounded bg-[var(--color-background)]">
          <div className={`h-full rounded transition-all ${hpTone(percent)}`} style={{ width: `${percent}%` }} />
        </div>
      </div>

      {hero.stats && (
        <div className="grid grid-cols-4 gap-1 text-center">
          {STATS.map(([key, label]) => (
            <div key={key} className="rounded border border-[var(--color-border)] p-1">
              <div className="text-[var(--color-text-secondary)]">{label}</div>
              <div className="text-[var(--color-text-primary)]">{hero.stats[key] ?? '-'}</div>
            </div>
          ))}
        </div>
      )}

      {(weapon || armor) && (
        <div className="space-y-1 border-t border-[var(--color-border)] pt-2">
          {weapon && <div className="truncate"><span className="text-[var(--color-text-secondary)]">Weapon: </span>{itemName(hero, weapon)}</div>}
          {armor && <div className="truncate"><span className="text-[var(--color-text-secondary)]">Armor: </span>{itemName(hero, armor)}</div>}
        </div>
      )}

      {hero.inventory?.length > 0 && (
        <div className="border-t border-[var(--color-border)] pt-2">
          <div className="mb-1 text-[var(--color-text-secondary)]">Inventory ({hero.inventory.length})</div>
          <ul className="max-h-32 space-y-0.5 overflow-y-auto">
            {hero.inventory.map((item, i) => <li key={`${item.id}-${i}`} className="truncate">• {item.name}</li>)}
          </ul>
        </div>
      )}

      {locationName && (
        <div className="border-t border-[var(--color-border)] pt-2">
          <div className="text-[var(--color-text-secondary)]">Location</div>
          <div className="truncate text-[var(--color-primary)]">{locationName}</div>
        </div>
      )}

      {hero.activeLight && hero.lightDuration > 0 && (
        <div className="text-[var(--color-warning)]">Light: {hero.lightDuration} turns left</div>
      )}
    </div>
  );
}
