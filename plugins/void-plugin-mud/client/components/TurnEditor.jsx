import { useState } from 'react';
import { Sparkles, Plus, Trash2, ChevronDown, ChevronUp } from 'lucide-react';
import LibraryModal from './library/LibraryModal';
import NumberInput from './NumberInput';

const ACTION_LIMIT = 280;
const ITEM_TYPES = ['consumable', 'weapon', 'armor', 'key_item', 'treasure', 'material', 'light_source'];
const NUMBER_FIELDS = [
  ['hpChange', 'HP change', -1000, 1000],
  ['xpGained', 'XP gained', 0, 100000],
  ['encounterDamage', 'Encounter damage', 0, 1000]
];

const Toggle = ({ label, checked, onChange }) => (
  <label className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)]">
    <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} /> {label}
  </label>
);

const Section = ({ title, open, onToggle, children }) => (
  <div className="space-y-2">
    <button type="button" onClick={onToggle} className="flex items-center gap-1 text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]">
      {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />} {title}
    </button>
    {open && children}
  </div>
);

/**
 * Owner edits to one play turn: action, narration, state changes, items and dice rolls.
 * AI helpers: a fresh action, a rewrite of the current action by instruction, and a new
 * narration for the current action (that one is saved by the server at once).
 * onSave(changes) resolves truthy when stored; the editor then closes.
 */
export default function TurnEditor({ turn, busy, onSave, onGenerateAction, onRewriteAction, onGenerateNarration, onClose }) {
  const [draft, setDraft] = useState(() => ({
    action: turn.action || '',
    narration: turn.narration || '',
    stateChanges: { ...turn.stateChanges },
    rolls: turn.rolls || []
  }));
  const [instruction, setInstruction] = useState('');
  const [showItems, setShowItems] = useState(false);
  const [showRolls, setShowRolls] = useState(false);
  const [saving, setSaving] = useState(false);

  const changes = draft.stateChanges;
  const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }));
  const setChange = (key, value) => setDraft(prev => ({ ...prev, stateChanges: { ...prev.stateChanges, [key]: value } }));
  const gained = changes.itemsGained || [];
  const setGained = (index, updates) => setChange('itemsGained', gained.map((item, i) => (i === index ? { ...item, ...updates } : item)));
  const setRoll = (index, updates) => set('rolls', draft.rolls.map((roll, i) => (i === index ? { ...roll, ...updates } : roll)));

  // A fresh action, or with an instruction a rewrite of the current one
  const aiAction = async () => {
    const result = instruction.trim() && draft.action.trim()
      ? await onRewriteAction(draft.action, instruction.trim())
      : await onGenerateAction(turn.turn);
    if (result?.action) set('action', result.action);
  };

  const aiNarration = async () => {
    const saved = await onGenerateNarration(draft.action, turn.turn);
    if (saved) setDraft(prev => ({ ...prev, narration: saved.narration, stateChanges: { ...saved.stateChanges }, rolls: saved.rolls || [] }));
  };

  const save = async () => {
    setSaving(true);
    const saved = await onSave(draft);
    setSaving(false);
    if (saved) onClose();
  };

  const tooLong = draft.action.length > ACTION_LIMIT;

  return (
    <LibraryModal title={`Edit Turn ${turn.turn}`} onClose={onClose} wide>
      <div className="space-y-4" data-testid="mud-turn-editor">
        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="turn-action" className="form-label">Player action</label>
            <span className={`text-xs ${tooLong ? 'text-[var(--color-error)]' : 'text-[var(--color-text-secondary)]'}`}>
              {draft.action.length} / {ACTION_LIMIT}
            </span>
          </div>
          <div className="flex gap-2">
            <textarea id="turn-action" rows={2} value={draft.action} onChange={e => set('action', e.target.value)} className="form-input flex-1" />
            <button type="button" onClick={aiAction} disabled={busy} className="btn btn-secondary flex h-fit items-center gap-1" title="Generate or rewrite the action with AI">
              <Sparkles className="w-4 h-4" /> AI
            </button>
          </div>
          <input
            type="text"
            aria-label="Rewrite instruction"
            value={instruction}
            onChange={e => setInstruction(e.target.value)}
            placeholder="Optional rewrite instruction, e.g. 'make it more cautious'"
            className="form-input mt-2 text-xs"
          />
        </div>

        <div>
          <label htmlFor="turn-narration" className="form-label">Narration</label>
          <div className="flex gap-2">
            <textarea id="turn-narration" rows={6} value={draft.narration} onChange={e => set('narration', e.target.value)} className="form-input flex-1" />
            <button
              type="button"
              onClick={aiNarration}
              disabled={busy || !draft.action.trim()}
              className="btn btn-secondary flex h-fit items-center gap-1"
              title="Narrate the current action with AI (saves the turn)"
            >
              <Sparkles className="w-4 h-4" /> AI
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {NUMBER_FIELDS.map(([key, label, min, max]) => (
            <div key={key}>
              <label htmlFor={`turn-${key}`} className="form-label">{label}</label>
              <NumberInput id={`turn-${key}`} min={min} max={max} integer value={changes[key] ?? 0} onChange={value => setChange(key, value)} className="form-input" />
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <Toggle label="Level up" checked={Boolean(changes.levelUp)} onChange={value => setChange('levelUp', value)} />
          <Toggle label="Fled encounter" checked={Boolean(changes.encounterFled)} onChange={value => setChange('encounterFled', value)} />
          <label className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)]">
            Encounter defeated
            <input type="text" value={changes.encounterDefeated || ''} onChange={e => setChange('encounterDefeated', e.target.value || null)} className="form-input w-36 py-1" placeholder="encounter id" />
          </label>
          <label className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)]">
            Moved to
            <input type="text" value={changes.movedTo || ''} onChange={e => setChange('movedTo', e.target.value || null)} className="form-input w-24 py-1" placeholder="area id" />
          </label>
        </div>

        <Section title={`Items (${gained.length} gained)`} open={showItems} onToggle={() => setShowItems(!showItems)}>
          {gained.map((item, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <input type="text" aria-label="Item id" value={item.id || ''} onChange={e => setGained(i, { id: e.target.value })} className="form-input w-32 py-1" placeholder="item_id" />
              <input type="text" aria-label="Item name" value={item.name || ''} onChange={e => setGained(i, { name: e.target.value })} className="form-input flex-1 py-1" placeholder="Item name" />
              <select aria-label="Item type" value={item.type || 'consumable'} onChange={e => setGained(i, { type: e.target.value })} className="form-input w-auto py-1">
                {ITEM_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
              </select>
              <button type="button" onClick={() => setChange('itemsGained', gained.filter((_, j) => j !== i))} aria-label="Remove item" className="text-[var(--color-error)]">
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
          <button type="button" onClick={() => setChange('itemsGained', [...gained, { id: '', name: '', type: 'consumable', description: '' }])} className="btn btn-secondary btn-sm flex items-center gap-1">
            <Plus className="w-3 h-3" /> Add item
          </button>
          <div>
            <label htmlFor="turn-items-used" className="form-label">Items used (comma-separated ids)</label>
            <input
              id="turn-items-used"
              type="text"
              value={(changes.itemsUsed || []).join(', ')}
              onChange={e => setChange('itemsUsed', e.target.value.split(',').map(id => id.trim()).filter(Boolean))}
              className="form-input"
            />
          </div>
        </Section>

        <Section title={`Dice rolls (${draft.rolls.length})`} open={showRolls} onToggle={() => setShowRolls(!showRolls)}>
          {draft.rolls.map((roll, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <input type="text" aria-label="Roll type" value={roll.type || ''} onChange={e => setRoll(i, { type: e.target.value })} className="form-input w-36 py-1" />
              <input type="text" aria-label="Dice" value={roll.dice || ''} onChange={e => setRoll(i, { dice: e.target.value })} className="form-input w-20 py-1" placeholder="1d20" />
              <NumberInput aria-label="Roll result" min={-100} max={1000} integer value={roll.result ?? 0} onChange={value => setRoll(i, { result: value })} className="form-input w-20 py-1" />
              <Toggle label="Success" checked={roll.success !== false} onChange={value => setRoll(i, { success: value })} />
              <button type="button" onClick={() => set('rolls', draft.rolls.filter((_, j) => j !== i))} aria-label="Remove roll" className="text-[var(--color-error)]">
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => set('rolls', [...draft.rolls, { type: 'Custom', dice: '1d20', rolls: [10], bonus: 0, result: 10, success: true }])}
            className="btn btn-secondary btn-sm flex items-center gap-1"
          >
            <Plus className="w-3 h-3" /> Add roll
          </button>
        </Section>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] pt-3">
          <span className="font-mono text-xs text-[var(--color-text-secondary)]">
            Location: {turn.locationName || turn.location} ({turn.areaId})
          </span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="btn btn-secondary">Cancel</button>
            <button type="button" onClick={save} disabled={saving || busy || !draft.narration.trim()} className="btn btn-primary">
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    </LibraryModal>
  );
}
