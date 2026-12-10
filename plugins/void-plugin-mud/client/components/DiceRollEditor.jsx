import { useState } from 'react';
import { Dices, RefreshCw, Save } from 'lucide-react';
import NumberInput from './NumberInput';

// "1d20+2", or the dice with every die shown when rolled with advantage
const formula = roll => {
  if (!(roll.dice && roll.rolls)) return roll.formula || '';
  if (roll.advantage && roll.rolls.length > 1) return `${roll.dice} (${roll.rolls.join(', ')})`;
  return `${roll.dice}${roll.bonus ? `+${roll.bonus}` : ''}`;
};

const damageTypeOf = attack => attack.type.replace('Attack', 'Damage');

// Switching an attack to a hit adds its damage roll; switching it to a miss removes it
const withSuccess = (rolls, index, success) => {
  const next = rolls.map((roll, i) => (i === index ? { ...roll, success } : roll));
  const attack = next[index];
  if (!attack.type.includes('Attack')) return next;
  const damageAt = next.findIndex(roll => roll.type === damageTypeOf(attack));
  if (success && damageAt === -1) {
    next.splice(index + 1, 0, { type: damageTypeOf(attack), dice: '1d6', rolls: [1], bonus: 0, result: 1 });
  } else if (!success && damageAt !== -1) {
    next.splice(damageAt, 1);
  }
  return next;
};

const RollRow = ({ roll, index, onResult, onSuccess }) => (
  <div className="flex flex-wrap items-center gap-2 rounded border border-[var(--color-border)] p-2" data-testid={`roll-${index}`}>
    <span className="min-w-0 flex-1 truncate text-[var(--color-text-primary)]">
      {roll.type}{roll.attackName ? ` (${roll.attackName})` : ''}
    </span>
    <span className="text-[var(--color-text-secondary)]">{formula(roll)} =</span>
    <NumberInput
      aria-label={`${roll.type} result`}
      min={-100}
      max={1000}
      integer
      value={roll.result}
      onChange={value => onResult(index, value)}
      className="form-input w-16 py-0.5"
    />
    {Object.hasOwn(roll, 'success') && (
      <label className="flex items-center gap-1">
        <input type="checkbox" checked={Boolean(roll.success)} onChange={e => onSuccess(index, e.target.checked)} />
        {roll.success ? 'Hit' : 'Miss'}
      </label>
    )}
  </div>
);

/**
 * Dice rolls of one turn. Edited rolls can be saved as they are (the turn and its card are
 * re-saved), or the turn's narration regenerated with the edited rolls stored on it.
 */
export default function DiceRollEditor({ turn, busy, onSave, onRegenerate }) {
  const [rolls, setRolls] = useState(turn.rolls || []);
  const [shownTurn, setShownTurn] = useState(turn);

  // Follow navigation to another turn or a reloaded turn
  if (turn !== shownTurn) {
    setShownTurn(turn);
    setRolls(turn.rolls || []);
  }

  const setResult = (index, result) => setRolls(prev => prev.map((roll, i) => (i === index ? { ...roll, result } : roll)));
  const setSuccess = (index, success) => setRolls(prev => withSuccess(prev, index, success));
  const players = rolls.map((roll, index) => ({ roll, index })).filter(({ roll }) => roll.type.includes('Player'));
  const enemies = rolls.map((roll, index) => ({ roll, index })).filter(({ roll }) => !roll.type.includes('Player'));

  const group = (title, entries) => entries.length > 0 && (
    <div className="space-y-1">
      <div className="text-[var(--color-text-secondary)]">{title}</div>
      {entries.map(({ roll, index }) => <RollRow key={index} roll={roll} index={index} onResult={setResult} onSuccess={setSuccess} />)}
    </div>
  );

  return (
    <div className="card space-y-3 font-mono text-xs" data-testid="dice-roll-editor">
      <h3 className="flex items-center gap-2 text-sm font-bold text-[var(--color-text-primary)]">
        <Dices className="w-4 h-4 text-[var(--color-primary)]" /> Dice rolls · turn {turn.turn}
      </h3>
      {rolls.length === 0 && <p className="text-[var(--color-text-secondary)]">No dice rolls recorded for this turn.</p>}
      {group('Player rolls', players)}
      {group('Enemy rolls', enemies)}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => onRegenerate(rolls)} disabled={busy} className="btn btn-secondary btn-sm flex items-center gap-1">
          <RefreshCw className="w-3 h-3" /> Regenerate narration
        </button>
        <button type="button" onClick={() => onSave(rolls)} disabled={busy || rolls.length === 0} className="btn btn-secondary btn-sm flex items-center gap-1">
          <Save className="w-3 h-3" /> Save rolls
        </button>
      </div>
    </div>
  );
}
