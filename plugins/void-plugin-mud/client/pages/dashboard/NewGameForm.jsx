import { useState } from 'react';
import { Dices } from 'lucide-react';
import toast from 'react-hot-toast';
import useMudLibrary, { selectTemplates } from '../../hooks/useMudLibrary';

const isGameInstance = map => map.tags?.includes('game-instance');

// Seed text → integer, '' → null (random), anything else → undefined (invalid)
const parseSeed = text => {
  if (text.trim() === '') return null;
  const seed = Number(text);
  return Number.isSafeInteger(seed) ? seed : undefined;
};

/**
 * New game: theme, host and player (from player records), a library map or a procedural
 * one (optional template and seed). onCreate(body) resolves once the game exists.
 */
export default function NewGameForm({ players, busy, onCreate }) {
  const themes = useMudLibrary('themes');
  const maps = useMudLibrary('maps');
  const templates = useMudLibrary('templates', selectTemplates);
  const [form, setForm] = useState({ theme: '', hostPlayerId: '', playerPlayerId: '', mapId: '', templateId: '', seed: '' });

  const set = (key, value) => setForm(prev => ({ ...prev, [key]: value }));
  // Empty selections fall back to the first theme, the first player as host and the second as player
  const theme = form.theme || themes.items[0]?.id || '';
  const hostPlayerId = form.hostPlayerId || players[0]?.id || '';
  const playerPlayerId = form.playerPlayerId || (players[1] || players[0])?.id || '';
  const themeMaps = maps.items.filter(map => map.theme === theme && !isGameInstance(map));

  const submit = async e => {
    e.preventDefault();
    const seed = parseSeed(form.seed);
    if (seed === undefined) {
      toast.error('Seed must be a whole number');
      return;
    }
    const body = { theme, hostPlayerId, playerPlayerId };
    if (form.mapId) body.mapId = form.mapId;
    else {
      if (form.templateId) body.templateId = form.templateId;
      if (seed !== null) body.seed = seed;
    }
    await onCreate(body);
  };

  const selectTheme = value => setForm(prev => ({ ...prev, theme: value, mapId: '' }));

  return (
    <form onSubmit={submit} className="card space-y-4" data-testid="mud-new-game-form">
      <h2 className="flex items-center gap-2 text-lg font-bold text-[var(--color-text-primary)]">
        <Dices className="w-5 h-5 text-[var(--color-primary)]" /> New Game
      </h2>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div>
          <label htmlFor="mud-new-theme" className="form-label">Theme</label>
          <select id="mud-new-theme" value={theme} onChange={e => selectTheme(e.target.value)} className="form-input">
            {themes.items.map(entry => <option key={entry.id} value={entry.id}>{entry.name || entry.id}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="mud-new-host" className="form-label">Host (game master)</label>
          <select id="mud-new-host" value={hostPlayerId} onChange={e => set('hostPlayerId', e.target.value)} className="form-input">
            {players.map(player => <option key={player.id} value={player.id}>{player.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="mud-new-player" className="form-label">Player</label>
          <select id="mud-new-player" value={playerPlayerId} onChange={e => set('playerPlayerId', e.target.value)} className="form-input">
            {players.map(player => <option key={player.id} value={player.id}>{player.name}</option>)}
          </select>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div>
          <label htmlFor="mud-new-map" className="form-label">Map ({themeMaps.length} saved for {theme || 'this theme'})</label>
          <select id="mud-new-map" value={form.mapId} onChange={e => set('mapId', e.target.value)} className="form-input">
            <option value="">Generate a new map</option>
            {themeMaps.map(map => <option key={map.id} value={map.id}>{map.name} (used {map.timesUsed || 0}x)</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="mud-new-template" className="form-label">Template</label>
          <select id="mud-new-template" value={form.templateId} onChange={e => set('templateId', e.target.value)} disabled={Boolean(form.mapId)} className="form-input">
            <option value="">Theme default</option>
            {templates.items.map(template => <option key={template.id} value={template.id}>{template.name || template.id}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="mud-new-seed" className="form-label">Seed (empty for random)</label>
          <input id="mud-new-seed" type="number" step="1" value={form.seed} onChange={e => set('seed', e.target.value)} disabled={Boolean(form.mapId)} className="form-input" />
        </div>
      </div>
      {players.length === 0 && (
        <p className="text-sm text-[var(--color-warning)]">Create a host and a player on the Players page first.</p>
      )}
      <button
        type="submit"
        disabled={busy || !theme || !hostPlayerId || !playerPlayerId}
        className="btn btn-primary w-full"
        data-testid="mud-create-game"
      >
        {busy ? 'Generating...' : 'Create Game'}
      </button>
    </form>
  );
}
