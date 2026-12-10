import { useState, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Map as MapIcon, Pencil, RefreshCw, Save, Sparkles, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '@void/utils/api';
import MapView from '../../components/mapview/MapView';
import AreaEditorModal from '../../components/AreaEditorModal';
import LibraryLayout from '../../components/library/LibraryLayout';
import LibraryHeader from '../../components/library/LibraryHeader';
import LibraryFilters from '../../components/library/LibraryFilters';
import LibraryStats from '../../components/library/LibraryStats';
import LibraryModal from '../../components/library/LibraryModal';
import ThemeBadge from '../../components/library/ThemeBadge';
import useMudLibrary, { selectTemplates } from '../../hooks/useMudLibrary';
import useLibraryRoute from '../../hooks/useLibraryRoute';

const DIFFICULTY = {
  1: ['Easy', 'text-[var(--color-success)]'],
  2: ['Moderate', 'text-[var(--color-info)]'],
  3: ['Challenging', 'text-[var(--color-warning)]'],
  4: ['Hard', 'text-[var(--color-secondary)]'],
  5: ['Brutal', 'text-[var(--color-error)]']
};
const difficultyOf = map => DIFFICULTY[map.difficulty?.rating] || DIFFICULTY[3];

// Area-count bounds per grid size (maxima known to generate reliably)
const GRID_LIMITS = {
  small: { min: 3, max: 6, recommended: 5, maxLoops: 2, label: 'Small (40x30)' },
  medium: { min: 5, max: 15, recommended: 10, maxLoops: 4, label: 'Medium (60x40)' },
  large: { min: 8, max: 22, recommended: 15, maxLoops: 5, label: 'Large (80x60)' },
  xl: { min: 10, max: 30, recommended: 20, maxLoops: 6, label: 'XL (100x80)' }
};

// Multi-floor layouts leave fewer edges free for loops
const maxLoops = config => {
  const base = GRID_LIMITS[config.gridSize].maxLoops;
  return Math.max(1, config.floors > 1 ? Math.floor(base * 0.6) : base);
};

const defaultConfig = gridSize => ({
  gridSize,
  areaCount: GRID_LIMITS[gridSize].recommended,
  difficulty: 3,
  loops: Math.min(GRID_LIMITS[gridSize].maxLoops, 3),
  secretChance: 10,
  floors: 1,
  verticalConnectionChance: 15,
  layoutTemplate: ''
});

const Slider = ({ id, label, value, min, max, onChange, hint }) => (
  <div>
    <label className="form-label" htmlFor={id}>
      {label}: <span className="text-[var(--color-primary)]">{value}</span>
      {hint && <span className="ml-2 text-xs text-[var(--color-text-secondary)]">{hint}</span>}
    </label>
    <input id={id} type="range" min={min} max={max} value={value} onChange={e => onChange(Number(e.target.value))} className="w-full" />
  </div>
);

const MetricList = ({ entries }) => (
  <div className="card space-y-1 font-mono text-sm text-[var(--color-text-secondary)]">
    {entries.filter(([, value]) => value !== undefined && value !== null).map(([label, value]) => (
      <div key={label}>{label}: <span className="text-[var(--color-text-primary)]">{value}</span></div>
    ))}
  </div>
);

// Procedural generation: configure, preview, name and save
function GenerateMapModal({ themes, templates, initial, onClose, onSave }) {
  const [themeId, setThemeId] = useState(initial?.theme || '');
  const [seed, setSeed] = useState(initial?.seed ?? '');
  const [config, setConfig] = useState(() => defaultConfig('medium'));
  const [result, setResult] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const theme = themeId || themes[0]?.id || '';
  const limits = GRID_LIMITS[config.gridSize];
  const loopsCap = maxLoops(config);
  const maxFloors = Math.min(3, Math.floor(config.areaCount / 3));
  const template = templates.find(entry => entry.id === config.layoutTemplate);
  const update = changes => setConfig(prev => ({ ...prev, ...changes }));

  const setFloors = floors => setConfig(prev => {
    const next = { ...prev, floors };
    return { ...next, loops: Math.min(prev.loops, maxLoops(next)) };
  });

  const generate = async seedValue => {
    setBusy(true);
    const body = {
      themeId: theme,
      seed: seedValue === '' ? undefined : Number(seedValue),
      config: {
        gridSize: config.gridSize,
        roomCount: config.areaCount,
        difficulty: config.difficulty,
        loops: Math.min(config.loops, loopsCap),
        secretChance: config.secretChance,
        floors: config.floors,
        verticalConnectionChance: config.verticalConnectionChance,
        layoutTemplate: config.layoutTemplate || undefined
      }
    };
    const generated = await apiJson('/api/mud/library/maps/generate', { method: 'POST', body })
      .catch(err => {
        toast.error(`Map generation failed: ${err.message}`);
        return null;
      });
    setBusy(false);
    if (!generated) return;
    setResult(generated);
    const themeName = themes.find(entry => entry.id === generated.theme)?.name || generated.theme;
    const size = config.gridSize === 'xl' ? 'XL' : config.gridSize.charAt(0).toUpperCase() + config.gridSize.slice(1);
    setName(`${themeName} ${size} ${generated.level.metrics?.areaCount ?? Object.keys(generated.level.areas).length}A`);
  };

  const regenerate = () => {
    setSeed('');
    generate('');
  };

  const save = async () => {
    if (!name.trim()) {
      toast.error('Please enter a map name');
      return;
    }
    setBusy(true);
    const saved = await onSave({
      mapData: { ...result.gameMap, name: name.trim(), theme: result.theme, level: result.level },
      source: 'generated'
    });
    setBusy(false);
    if (saved) onClose();
  };

  if (result) {
    const metrics = result.level.metrics || {};
    return (
      <LibraryModal title="Generated Map" onClose={onClose} wide>
        <div className="space-y-4">
          <div>
            <label className="form-label" htmlFor="generated-map-name">Map name</label>
            <input id="generated-map-name" type="text" value={name} onChange={e => setName(e.target.value)} className="form-input" autoFocus />
            <p className="mt-1 text-xs text-[var(--color-text-secondary)]">Shown in the library and when creating a game</p>
          </div>
          <div className="h-[28rem]" data-testid="map-preview">
            <MapView level={result.level} cellSize={8} showDoors />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <MetricList entries={[['Theme', result.theme], ['Seed', result.seed], ['Areas', metrics.areaCount], ['Corridors', metrics.corridorCount]]} />
            <MetricList entries={[['Loops', metrics.loops], ['Dead ends', metrics.deadEnds], ['Secrets', metrics.secrets], ['Floors', result.level.floorCount]]} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={save} disabled={busy} className="btn btn-primary flex flex-1 items-center justify-center gap-1">
              <Save className="w-4 h-4" /> Save to Library
            </button>
            <button type="button" onClick={regenerate} disabled={busy} className="btn btn-secondary flex items-center gap-1">
              <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} /> Regenerate
            </button>
            <button type="button" onClick={() => setResult(null)} className="btn btn-secondary">Back</button>
          </div>
        </div>
      </LibraryModal>
    );
  }

  return (
    <LibraryModal title="Generate New Map" onClose={onClose} wide>
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className="form-label" htmlFor="generate-theme">Theme</label>
            <select id="generate-theme" value={theme} onChange={e => setThemeId(e.target.value)} className="form-input">
              {themes.map(entry => <option key={entry.id} value={entry.id}>{entry.name || entry.id}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label" htmlFor="generate-template">Layout template</label>
            <select id="generate-template" value={config.layoutTemplate} onChange={e => update({ layoutTemplate: e.target.value })} className="form-input">
              <option value="">Theme default (organic)</option>
              {templates.map(entry => <option key={entry.id} value={entry.id}>{entry.name || entry.id}</option>)}
            </select>
            {template?.description && <p className="mt-1 text-xs text-[var(--color-text-secondary)]">{template.description}</p>}
          </div>
          <div>
            <label className="form-label" htmlFor="generate-seed">Seed (optional)</label>
            <input id="generate-seed" type="number" value={seed} onChange={e => setSeed(e.target.value)} placeholder="Random" className="form-input" />
          </div>
        </div>

        <div className="card space-y-4">
          <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">Generation parameters</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="form-label" htmlFor="generate-grid">Grid size</label>
              <select id="generate-grid" value={config.gridSize} onChange={e => setConfig({ ...defaultConfig(e.target.value), layoutTemplate: config.layoutTemplate, difficulty: config.difficulty })} className="form-input">
                {Object.entries(GRID_LIMITS).map(([key, entry]) => (
                  <option key={key} value={key}>{entry.label}, {entry.min}-{entry.max} areas</option>
                ))}
              </select>
            </div>
            <div>
              <label className="form-label" htmlFor="generate-difficulty">Difficulty</label>
              <select id="generate-difficulty" value={config.difficulty} onChange={e => update({ difficulty: Number(e.target.value) })} className="form-input">
                {Object.entries(DIFFICULTY).map(([rating, [label]]) => <option key={rating} value={rating}>{label} ({rating}/5)</option>)}
              </select>
            </div>
          </div>
          <Slider id="generate-areas" label="Area count" value={config.areaCount} min={limits.min} max={limits.max}
            hint={`recommended ${limits.recommended}`} onChange={areaCount => update({ areaCount, floors: Math.min(config.floors, Math.max(1, Math.floor(areaCount / 3))) })} />
          <Slider id="generate-loops" label="Extra loops" value={Math.min(config.loops, loopsCap)} min={0} max={loopsCap}
            hint={`max ${loopsCap}`} onChange={loops => update({ loops })} />
          <Slider id="generate-secrets" label="Secret door chance (%)" value={config.secretChance} min={0} max={30}
            onChange={secretChance => update({ secretChance })} />
          {maxFloors >= 2 ? (
            <Slider id="generate-floors" label="Floors" value={Math.min(config.floors, maxFloors)} min={1} max={maxFloors} onChange={setFloors} />
          ) : (
            <p className="text-xs text-[var(--color-text-secondary)]">Multiple floors need at least 6 areas (current: {config.areaCount})</p>
          )}
          {config.floors > 1 && (
            <Slider id="generate-stairs" label="Staircase chance (%)" value={config.verticalConnectionChance} min={5} max={30}
              onChange={verticalConnectionChance => update({ verticalConnectionChance })} />
          )}
        </div>

        <button type="button" onClick={() => generate(seed)} disabled={busy || !theme} className="btn btn-primary flex w-full items-center justify-center gap-1" data-testid="map-generate-submit">
          <Sparkles className="w-4 h-4" /> {busy ? 'Generating...' : 'Generate'}
        </button>
      </div>
    </LibraryModal>
  );
}

function MapCard({ map, onOpen, onDelete }) {
  const [confirming, setConfirming] = useState(false);
  const [label, tone] = difficultyOf(map);
  const stats = map.stats || {};
  return (
    <div className="card flex flex-col gap-3" data-testid={`map-card-${map.id}`}>
      <button type="button" onClick={onOpen} className="h-48 overflow-hidden rounded border border-[var(--color-border)]" aria-label={`Open ${map.name}`}>
        {map.level && <MapView level={map.level} cellSize={4} compact initialShowAllFloors />}
      </button>
      <div className="space-y-1">
        <div className="font-bold text-[var(--color-text-primary)]">{map.name}</div>
        <div className="flex items-center justify-between text-xs">
          <ThemeBadge theme={map.theme} />
          <span className={tone}>{label}</span>
        </div>
        <div className="flex flex-wrap gap-x-3 text-xs text-[var(--color-text-secondary)]">
          <span>{stats.areaCount ?? map.level?.metrics?.areaCount ?? 0} areas</span>
          <span>{stats.encounterCount || 0} encounters</span>
          <span>{stats.itemCount || 0} items</span>
          <span>used {map.timesUsed || 0}x</span>
        </div>
        {map.tags?.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {map.tags.slice(0, 3).map(tag => <span key={tag} className="badge badge-info">{tag}</span>)}
          </div>
        )}
      </div>
      <div className="mt-auto flex gap-2">
        {confirming ? (
          <>
            <button type="button" onClick={onDelete} className="btn btn-danger flex-1 text-xs">Confirm?</button>
            <button type="button" onClick={() => setConfirming(false)} className="btn btn-secondary text-xs">Cancel</button>
          </>
        ) : (
          <>
            <button type="button" onClick={onOpen} className="btn btn-secondary flex-1 text-xs">View</button>
            <button type="button" onClick={() => setConfirming(true)} className="btn btn-danger text-xs">Delete</button>
          </>
        )}
      </div>
    </div>
  );
}

const metaDraft = map => ({
  name: map.name,
  description: map.description || '',
  tags: map.tags || [],
  notes: map.notes || '',
  difficulty: { rating: map.difficulty?.rating || 3, autoCalculated: false }
});

// Fullscreen view of one saved map: layout editing, metadata editing and area editing
function MapDetail({ map, roomId, onClose, onOpenArea, onCloseArea, onUpdate, onRegenerate }) {
  const [draftLevel, setDraftLevel] = useState(null);
  const [meta, setMeta] = useState(null);
  const [tagInput, setTagInput] = useState('');
  const level = draftLevel || map.level;
  const area = roomId && map.level?.areas && Object.hasOwn(map.level.areas, roomId) ? map.level.areas[roomId] : null;
  const tags = meta ? meta.tags : map.tags || [];

  const saveLayout = async () => {
    if (await onUpdate({ level: draftLevel })) setDraftLevel(null);
  };

  const saveMeta = async () => {
    if (await onUpdate(meta)) setMeta(null);
  };

  const addTag = () => {
    const tag = tagInput.trim();
    if (tag && !meta.tags.includes(tag)) setMeta({ ...meta, tags: [...meta.tags, tag] });
    setTagInput('');
  };

  const saveArea = (areaId, edited) => onUpdate({ level: { ...map.level, areas: { ...map.level.areas, [areaId]: edited } } });

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-[var(--color-background)]" role="dialog" aria-label={map.name} data-testid="map-detail">
      <div className="space-y-2 border-b border-[var(--color-border)] px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            {meta ? (
              <input aria-label="Map name" type="text" value={meta.name} onChange={e => setMeta({ ...meta, name: e.target.value })} className="form-input max-w-md" />
            ) : (
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">{map.name}</h2>
            )}
            <div className="mt-1 font-mono text-xs text-[var(--color-text-secondary)]">
              {map.theme} | {map.stats?.areaCount ?? map.level?.metrics?.areaCount ?? 0} areas | {map.source || 'generated'}{map.seed !== undefined && map.seed !== null ? ` | seed ${map.seed}` : ''}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]">
            <X className="w-6 h-6" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[var(--color-text-secondary)]">Tags:</span>
          {tags.map(tag => (
            <span key={tag} className="badge badge-info flex items-center gap-1">
              {tag}
              {meta && (
                <button type="button" aria-label={`Remove tag ${tag}`} onClick={() => setMeta({ ...meta, tags: meta.tags.filter(t => t !== tag) })}>
                  <X className="w-3 h-3" />
                </button>
              )}
            </span>
          ))}
          {tags.length === 0 && !meta && <span className="text-[var(--color-text-secondary)]">none</span>}
          {meta && (
            <input
              aria-label="New tag"
              type="text"
              value={tagInput}
              onChange={e => setTagInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTag();
                }
              }}
              placeholder="Add tag + Enter"
              className="form-input w-40 py-0.5 text-xs"
            />
          )}
        </div>

        {meta ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <textarea aria-label="Description" rows={2} value={meta.description} onChange={e => setMeta({ ...meta, description: e.target.value })} placeholder="Description" className="form-input text-xs sm:col-span-2" />
            <select aria-label="Difficulty" value={meta.difficulty.rating} onChange={e => setMeta({ ...meta, difficulty: { rating: Number(e.target.value), autoCalculated: false } })} className="form-input text-xs">
              {Object.entries(DIFFICULTY).map(([rating, [label]]) => <option key={rating} value={rating}>{label}</option>)}
            </select>
            <textarea aria-label="Notes" rows={2} value={meta.notes} onChange={e => setMeta({ ...meta, notes: e.target.value })} placeholder="Notes" className="form-input text-xs sm:col-span-3" />
          </div>
        ) : (
          <p className="text-xs text-[var(--color-text-secondary)]">{map.description || 'No description'}</p>
        )}
      </div>

      <div className="relative min-h-0 flex-1">
        <MapView
          level={level}
          cellSize={10}
          showDoors
          editable
          initialShowAllFloors
          onLevelChange={setDraftLevel}
          onAreaOpen={draftLevel ? null : onOpenArea}
        />
        {draftLevel && (
          <div className="absolute bottom-20 left-1/2 z-20 flex -translate-x-1/2 items-center gap-3 rounded border border-[var(--color-warning)] bg-[var(--color-surface-solid)] px-4 py-2 text-sm text-[var(--color-warning)]">
            <span>Unsaved layout changes</span>
            <button type="button" onClick={saveLayout} className="btn btn-warning">Save Layout</button>
            <button type="button" onClick={() => setDraftLevel(null)} className="btn btn-secondary">Discard</button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2 border-t border-[var(--color-border)] p-4">
        {meta ? (
          <>
            <button type="button" onClick={saveMeta} className="btn btn-primary flex flex-1 items-center justify-center gap-1"><Save className="w-4 h-4" /> Save Changes</button>
            <button type="button" onClick={() => setMeta(null)} className="btn btn-secondary">Cancel</button>
          </>
        ) : (
          <>
            <button type="button" onClick={onRegenerate} className="btn btn-secondary flex items-center gap-1" title="Open the generator with this map's theme and seed">
              <RefreshCw className="w-4 h-4" /> Regenerate from Seed
            </button>
            <button type="button" onClick={() => setMeta(metaDraft(map))} className="btn btn-secondary flex items-center gap-1"><Pencil className="w-4 h-4" /> Edit</button>
            <button type="button" onClick={onClose} className="btn btn-secondary flex-1">Close</button>
          </>
        )}
      </div>

      {area && <AreaEditorModal key={area.id} area={area} theme={map.theme} onSave={saveArea} onClose={onCloseArea} />}
    </div>
  );
}

export default function MapsPage() {
  const { roomId } = useParams();
  const navigate = useNavigate();
  const { base, selectedId, open, close } = useLibraryRoute('maps');
  const library = useMudLibrary('maps');
  const themes = useMudLibrary('themes');
  const templates = useMudLibrary('templates', selectTemplates);

  const [searchTerm, setSearchTerm] = useState('');
  const [themeFilter, setThemeFilter] = useState('all');
  const [difficultyFilter, setDifficultyFilter] = useState('all');
  const [generator, setGenerator] = useState(null); // null | { theme?, seed? }

  const mapThemes = useMemo(() => [...new Set(library.items.map(map => map.theme).filter(Boolean))].sort(), [library.items]);
  const visible = library.items.filter(map =>
    (themeFilter === 'all' || map.theme === themeFilter) &&
    (difficultyFilter === 'all' || difficultyOf(map)[0] === difficultyFilter) &&
    (!searchTerm.trim() || String(map.name || '').toLowerCase().includes(searchTerm.trim().toLowerCase())));

  const selected = selectedId ? library.items.find(map => map.id === selectedId) : null;

  const deleteMap = async id => {
    const deleted = await library.remove(id);
    if (deleted && id === selectedId) close();
  };

  return (
    <LibraryLayout loading={library.loading}>
      <LibraryHeader
        icon={MapIcon}
        title="Maps"
        subtitle="Generated dungeon layouts saved for reuse when creating games"
        createLabel="Generate Map"
        onCreate={() => setGenerator({})}
      />
      <LibraryFilters
        searchTerm={searchTerm}
        setSearchTerm={setSearchTerm}
        searchPlaceholder="Map name..."
        themeFilter={themeFilter}
        setThemeFilter={setThemeFilter}
        themes={mapThemes}
        typeFilter={difficultyFilter}
        setTypeFilter={setDifficultyFilter}
        types={Object.values(DIFFICULTY).map(([label]) => label)}
        typeLabel="Difficulty"
        typeAllLabel="All Difficulties"
      />
      {visible.length === 0 ? (
        <div className="card text-center text-[var(--color-text-secondary)]">No maps found</div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="map-list">
          {visible.map(map => (
            <MapCard key={map.id} map={map} onOpen={() => open(map.id)} onDelete={() => deleteMap(map.id)} />
          ))}
        </div>
      )}
      <LibraryStats data={library.items} label="Maps" />

      {selected && (
        <MapDetail
          key={selected.id}
          map={selected}
          roomId={roomId}
          onClose={close}
          onOpenArea={areaId => navigate(`${base}/${encodeURIComponent(selected.id)}/${encodeURIComponent(areaId)}`, { replace: true })}
          onCloseArea={() => open(selected.id)}
          onUpdate={changes => library.update(selected.id, changes)}
          onRegenerate={() => setGenerator({ theme: selected.theme, seed: selected.seed })}
        />
      )}

      {generator && (
        <GenerateMapModal
          themes={themes.items}
          templates={templates.items}
          initial={generator}
          onClose={() => setGenerator(null)}
          onSave={library.create}
        />
      )}
    </LibraryLayout>
  );
}
