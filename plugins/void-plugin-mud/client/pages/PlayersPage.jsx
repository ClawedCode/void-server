import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { Users, Plus, Pencil, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { usePluginApi } from '@void/contexts/PluginContext';
import LibraryModal from '../components/library/LibraryModal';
import NumberInput from '../components/NumberInput';
import { useOwnerObjectUrl } from '@void/hooks/useOwnerObjectUrl';

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const STAT_KEYS = ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma'];
const BASE = '/players';

const EMPTY_FORM = {
  name: '',
  handle: '',
  personaPrompt: '',
  characterDescription: '',
  level: 1,
  xp: 0,
  stats: { strength: 10, dexterity: 12, constitution: 10, intelligence: 12, wisdom: 12, charisma: 10 }
};

const label = text => text.charAt(0).toUpperCase() + text.slice(1);

const readBase64 = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.onerror = () => reject(new Error('Could not read the file'));
  reader.readAsDataURL(file);
});

// The avatar endpoint needs the owner key, so a plain <img src> would 401; updatedAt re-fetches after an upload.
const Avatar = ({ player, size }) => {
  const api = usePluginApi();
  const url = useOwnerObjectUrl(player.avatar
    ? api.url(`${BASE}/${encodeURIComponent(player.id)}/avatar?v=${encodeURIComponent(player.updatedAt || '')}`)
    : null);
  const box = `${size} rounded-full flex-shrink-0`;
  if (url) return <img src={url} loading="lazy" alt={`${player.name} avatar`} data-testid="player-avatar" className={`${box} object-cover`} />;
  return (
    <div className={`${box} bg-[var(--color-surface-solid)] border border-[var(--color-border)] flex items-center justify-center`}>
      <span className="font-mono text-[var(--color-text-secondary)]">{player.name.charAt(0)}</span>
    </div>
  );
};

const PlayerForm = ({ player, onSave, onCancel }) => {
  const [data, setData] = useState(player ? { ...EMPTY_FORM, ...player, handle: player.handle || '' } : EMPTY_FORM);
  const [file, setFile] = useState(null);
  const [saving, setSaving] = useState(false);

  const set = (key, value) => setData(prev => ({ ...prev, [key]: value }));
  const setStat = (key, value) => setData(prev => ({ ...prev, stats: { ...prev.stats, [key]: value } }));

  const pickFile = e => {
    const picked = e.target.files?.[0] || null;
    if (picked && !AVATAR_TYPES.includes(picked.type)) {
      toast.error('Avatar must be a PNG, JPEG or WebP image');
      e.target.value = '';
      return;
    }
    if (picked && picked.size > MAX_AVATAR_BYTES) {
      toast.error('Avatar must be 2 MB or smaller');
      e.target.value = '';
      return;
    }
    setFile(picked);
  };

  const submit = async e => {
    e.preventDefault();
    setSaving(true);
    const saved = await onSave(data, file);
    if (!saved) setSaving(false);
  };

  return (
    <LibraryModal title={player ? 'Edit Player' : 'Create Player'} onClose={onCancel}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="player-name" className="form-label">Name</label>
            <input id="player-name" type="text" required value={data.name} onChange={e => set('name', e.target.value)} className="form-input" />
          </div>
          <div>
            <label htmlFor="player-handle" className="form-label">Handle (optional)</label>
            <input id="player-handle" type="text" value={data.handle} onChange={e => set('handle', e.target.value)} className="form-input" />
          </div>
        </div>
        <div>
          <label htmlFor="player-persona" className="form-label">Persona prompt</label>
          <textarea id="player-persona" rows={4} value={data.personaPrompt} onChange={e => set('personaPrompt', e.target.value)} className="form-input" />
          <p className="text-xs text-[var(--color-text-secondary)] mt-1">Voice and personality the AI uses when playing this persona.</p>
        </div>
        <div>
          <label htmlFor="player-description" className="form-label">Character description</label>
          <textarea id="player-description" rows={3} value={data.characterDescription} onChange={e => set('characterDescription', e.target.value)} className="form-input" />
          <p className="text-xs text-[var(--color-text-secondary)] mt-1">Physical description used in narration.</p>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="player-level" className="form-label">Level</label>
            <NumberInput id="player-level" min={1} max={99} integer value={data.level} onChange={v => set('level', v)} className="form-input" />
          </div>
          <div>
            <label htmlFor="player-xp" className="form-label">XP</label>
            <NumberInput id="player-xp" min={0} max={1000000} integer value={data.xp} onChange={v => set('xp', v)} className="form-input" />
          </div>
        </div>
        <div>
          <span className="form-label">Stats</span>
          <div className="grid grid-cols-3 gap-4">
            {STAT_KEYS.map(key => (
              <div key={key}>
                <label htmlFor={`player-stat-${key}`} className="text-sm text-[var(--color-text-secondary)]">{label(key)}</label>
                <NumberInput id={`player-stat-${key}`} min={1} max={20} integer value={data.stats?.[key] ?? 10} onChange={v => setStat(key, v)} className="form-input" />
              </div>
            ))}
          </div>
        </div>
        <div>
          <label htmlFor="player-avatar-file" className="form-label">Avatar image (PNG, JPEG or WebP, up to 2 MB)</label>
          <input id="player-avatar-file" type="file" accept={AVATAR_TYPES.join(',')} onChange={pickFile} className="form-input" />
          {file && <p className="text-xs text-[var(--color-text-secondary)] mt-1">{file.name}</p>}
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="btn btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="btn btn-primary">{saving ? 'Saving...' : 'Save'}</button>
        </div>
      </form>
    </LibraryModal>
  );
};

const Detail = ({ label: name, children }) => (
  <div>
    <span className="text-sm text-[var(--color-text-secondary)]">{name}</span>
    <p className="font-mono text-[var(--color-text-primary)] whitespace-pre-wrap">{children || '-'}</p>
  </div>
);

export default function PlayersPage() {
  const api = usePluginApi();
  const { id } = useParams();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [players, setPlayers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(null); // null | 'new' | player
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const at = pathname.indexOf('/players');
  const base = at === -1 ? pathname : pathname.slice(0, at + '/players'.length);
  const selected = players.find(p => p.id === id) || null;

  const reload = useCallback(async () => {
    const data = await api.request(BASE, { failure: 'Failed to load players' });
    if (data) setPlayers(data.players || []);
    setLoading(false);
  }, [api]);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    setConfirmingDelete(false);
  }, [id]);

  const select = playerId => navigate(playerId ? `${base}/${encodeURIComponent(playerId)}` : base, { replace: true });

  // Saves fields, then uploads the avatar when one was chosen; resolves to the saved player, or
  // null when anything failed (the form stays open)
  const save = async (data, file) => {
    const editing = form !== 'new';
    const { name, handle, personaPrompt, characterDescription, level, xp, stats } = data;
    const body = { name, handle, personaPrompt, characterDescription, level, xp, stats };
    let player = await (editing
      ? api.request(`${BASE}/${form.id}`, { method: 'PUT', body, failure: 'Save failed' })
      : api.request(BASE, { method: 'POST', body, failure: 'Save failed' }));
    if (!player) return null;

    const avatarError = file
      ? await readBase64(file)
        .then(dataBase64 => api.json(`${BASE}/${player.id}/avatar`, { method: 'PUT', body: { dataBase64, mimeType: file.type } }))
        .then(withAvatar => { player = withAvatar; return null; }, err => err)
      : null;

    await reload();
    if (!editing) select(player.id);
    if (avatarError) {
      toast.error(`${editing ? 'Player updated' : 'Player created'}, but the avatar upload failed: ${avatarError.message}`);
      // Keep the form open as an edit of the saved player, so retrying does not create a duplicate
      setForm(player);
      return null;
    }
    toast.success(editing ? 'Player updated' : 'Player created');
    setForm(null);
    return player;
  };

  const remove = async () => {
    const result = await api.request(`${BASE}/${selected.id}`, { method: 'DELETE', failure: 'Delete failed' });
    if (!result) return;
    toast.success('Player deleted');
    select(null);
    await reload();
  };

  if (loading) return <p className="text-[var(--color-text-secondary)]">Loading players...</p>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-[var(--color-text-primary)] flex items-center gap-3">
            <Users className="w-7 h-7 text-[var(--color-primary)]" /> Players
          </h1>
          <p className="text-[var(--color-text-secondary)]">Host and player personas used by games</p>
        </div>
        <button type="button" onClick={() => setForm('new')} className="btn btn-primary flex items-center gap-1" data-testid="player-create">
          <Plus className="w-4 h-4" /> Create Player
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="card p-0" data-testid="player-list">
          <div className="p-4 border-b border-[var(--color-border)]">
            <h2 className="font-mono text-[var(--color-primary)]">Players ({players.length})</h2>
          </div>
          {players.length === 0 ? (
            <div className="p-8 text-center text-[var(--color-text-secondary)]">
              <Users className="w-10 h-10 mx-auto mb-3 opacity-50" />
              <p>No players yet</p>
            </div>
          ) : (
            <ul className="divide-y divide-[var(--color-border)]">
              {players.map(player => (
                <li key={player.id}>
                  <button
                    type="button"
                    onClick={() => select(player.id)}
                    className={`w-full p-4 flex items-center gap-3 text-left hover:bg-[var(--color-background)] transition-colors ${selected?.id === player.id ? 'bg-[var(--color-background)]' : ''}`}
                  >
                    <Avatar player={player} size="w-12 h-12" />
                    <span className="min-w-0">
                      <span className="block font-mono text-[var(--color-text-primary)] truncate">{player.name}</span>
                      <span className="block text-xs text-[var(--color-text-secondary)]">Lv {player.level} · {player.xp} XP</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="lg:col-span-2">
          {selected ? (
            <div className="card p-0" data-testid="player-detail">
              <div className="p-4 border-b border-[var(--color-border)] flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar player={selected} size="w-16 h-16" />
                  <h2 className="text-lg font-mono text-[var(--color-primary)] truncate">{selected.name}</h2>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setForm(selected)} className="btn btn-secondary flex items-center gap-1">
                    <Pencil className="w-4 h-4" /> Edit
                  </button>
                  {confirmingDelete ? (
                    <>
                      <button type="button" onClick={remove} className="btn btn-danger">Confirm?</button>
                      <button type="button" onClick={() => setConfirmingDelete(false)} className="btn btn-secondary">Cancel</button>
                    </>
                  ) : (
                    <button type="button" onClick={() => setConfirmingDelete(true)} className="btn btn-danger flex items-center gap-1">
                      <Trash2 className="w-4 h-4" /> Delete
                    </button>
                  )}
                </div>
              </div>
              <div className="p-6 space-y-6">
                <div className="grid grid-cols-3 gap-4">
                  <Detail label="Handle">{selected.handle}</Detail>
                  <Detail label="Level">{selected.level}</Detail>
                  <Detail label="XP">{selected.xp}</Detail>
                </div>
                <Detail label="Persona prompt">{selected.personaPrompt}</Detail>
                <Detail label="Character description">{selected.characterDescription}</Detail>
                <div>
                  <h3 className="text-sm font-mono text-[var(--color-primary)] mb-3">Stats</h3>
                  <div className="grid grid-cols-3 gap-4">
                    {STAT_KEYS.map(key => <Detail key={key} label={label(key)}>{selected.stats?.[key]}</Detail>)}
                  </div>
                </div>
                <div>
                  <h3 className="text-sm font-mono text-[var(--color-primary)] mb-3">Game history</h3>
                  <div className="grid grid-cols-3 gap-4">
                    <Detail label="Games played">{selected.record?.gamesPlayed ?? 0}</Detail>
                    <Detail label="Victories">{selected.record?.victories ?? 0}</Detail>
                    <Detail label="Deaths">{selected.record?.deaths ?? 0}</Detail>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="card p-12 text-center text-[var(--color-text-secondary)]">
              <Users className="w-12 h-12 mx-auto mb-4 opacity-50" />
              <p>Select a player to view details</p>
            </div>
          )}
        </div>
      </div>

      {form && <PlayerForm player={form === 'new' ? null : form} onSave={save} onCancel={() => setForm(null)} />}
    </div>
  );
}
