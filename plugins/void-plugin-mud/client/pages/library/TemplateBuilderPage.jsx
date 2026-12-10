import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { LayoutTemplate, Play, Square, Skull, Gem, LogOut, Save, X } from 'lucide-react';
import toast from 'react-hot-toast';
import MapView from '../../components/mapview/MapView';
import { GRID_SIZES, emptyLevel, layoutToLevel, levelToLayout, closestGridSize } from '../../components/mapview/templateLayout';
import LibraryLayout from '../../components/library/LibraryLayout';
import useMudLibrary, { selectTemplates } from '../../hooks/useMudLibrary';
import useLibraryRoute from '../../hooks/useLibraryRoute';

const AREA_BUTTONS = [
  { type: 'start', label: 'Start Area', icon: Play, tone: 'text-[var(--color-success)]' },
  { type: 'normal', label: 'Normal Area', icon: Square, tone: 'text-[var(--color-secondary)]' },
  { type: 'boss', label: 'Boss Area', icon: Skull, tone: 'text-[var(--color-error)]' },
  { type: 'treasure', label: 'Treasure Area', icon: Gem, tone: 'text-[var(--color-warning)]' },
  { type: 'exit', label: 'Exit Area', icon: LogOut, tone: 'text-[var(--color-info)]' }
];

const SIZE_REFERENCE = [
  ['Small', '48 sq or less (6x6)'],
  ['Medium', '49-80 sq (about 8x8)'],
  ['Large', '81-120 sq (about 10x10)'],
  ['XL', 'over 120 sq (12x12+)']
];

const DEFAULT_VARIATIONS = { allowExtraAreas: false, maxExtraAreas: 3, allowExtraConnections: false, maxExtraConnections: 2 };

// Template ids must be safe ids: lowercase, underscores for anything else
const toTemplateId = name => name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);

const nextAreaId = areas => {
  const used = Object.keys(areas).map(key => Number(key.match(/^A(\d+)$/)?.[1] || 0));
  return `A${Math.max(0, ...used) + 1}`;
};

// Place a new 6x6 area beside the last one, wrapping at the grid edges
const placeArea = level => {
  const existing = Object.values(level.areas);
  if (existing.length === 0) {
    return { x: Math.floor(level.gridSize.w / 2) - 3, y: Math.floor(level.gridSize.h / 2) - 3 };
  }
  const last = existing[existing.length - 1].rect;
  let x = last.x + 8;
  let y = last.y;
  if (x + 6 > level.gridSize.w - 5) {
    x = 5;
    y = last.y + 8;
  }
  if (y + 6 > level.gridSize.h - 5) y = 5;
  return { x, y };
};

const withMetrics = level => ({
  ...level,
  metrics: { ...level.metrics, areaCount: Object.keys(level.areas).length, corridorCount: Object.keys(level.corridors).length }
});

const Section = ({ title, children }) => (
  <section className="space-y-3 border-b border-[var(--color-border)] pb-4 last:border-b-0">
    <h2 className="text-sm font-semibold text-[var(--color-text-primary)]">{title}</h2>
    {children}
  </section>
);

const NumberInput = ({ id, label, value, min, max, onChange }) => (
  <div>
    <label className="form-label" htmlFor={id}>{label}</label>
    <input id={id} type="number" min={min} max={max} value={value}
      onChange={e => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))} className="form-input" />
  </div>
);

function Builder({ template, themeIds, onSave, onClose }) {
  const [name, setName] = useState(template?.name || '');
  const [description, setDescription] = useState(template?.description || '');
  const [theme, setTheme] = useState(template?.theme || 'any');
  const [variations, setVariations] = useState(template?.variations || DEFAULT_VARIATIONS);
  const [gridSize, setGridSize] = useState(() => (template ? closestGridSize(layoutToLevel(template.baseLayout)) : 'medium'));
  const [level, setLevel] = useState(() =>
    (template ? layoutToLevel(template.baseLayout, GRID_SIZES[gridSize]) : emptyLevel()));
  const [selectedArea, setSelectedArea] = useState(null);
  const [saving, setSaving] = useState(false);

  const area = selectedArea ? level.areas[selectedArea] : null;
  const areaCount = Object.keys(level.areas).length;

  const changeGrid = size => {
    setGridSize(size);
    setLevel(prev => ({ ...prev, gridSize: GRID_SIZES[size] }));
  };

  const addArea = type => {
    const id = nextAreaId(level.areas);
    const { x, y } = placeArea(level);
    setLevel(withMetrics({
      ...level,
      areas: { ...level.areas, [id]: { id, rect: { x, y, w: 6, h: 6 }, type, doors: [], floor: 0, metadata: {} } }
    }));
    setSelectedArea(id);
  };

  const updateArea = changes => setLevel(prev => ({
    ...prev,
    areas: { ...prev.areas, [selectedArea]: { ...prev.areas[selectedArea], ...changes } }
  }));

  const deleteArea = () => {
    const areas = { ...level.areas };
    delete areas[selectedArea];
    const corridors = Object.fromEntries(Object.entries(level.corridors)
      .filter(([, c]) => c.fromArea !== selectedArea && c.toArea !== selectedArea));
    setLevel(withMetrics({ ...level, areas, corridors }));
    setSelectedArea(null);
  };

  const save = async () => {
    const id = template?.id || toTemplateId(name);
    if (!id) {
      toast.error('Please enter a template name');
      return;
    }
    setSaving(true);
    await onSave({
      id,
      name: name.trim(),
      description: description.trim() || 'Custom visual template',
      theme,
      baseLayout: levelToLayout(level),
      variations
    });
    setSaving(false);
  };

  return (
    <div className="flex flex-col gap-4 lg:flex-row" data-testid="template-builder">
      <aside className="card space-y-4 lg:w-80 lg:flex-shrink-0">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--color-text-primary)]">
              <LayoutTemplate className="w-6 h-6 text-[var(--color-primary)]" /> Template Builder
            </h1>
            <p className="text-xs text-[var(--color-text-secondary)]">{template ? `Editing ${template.id}` : 'Create a visual map template'}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close builder" className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]">
            <X className="w-5 h-5" />
          </button>
        </div>

        <Section title="Add Areas">
          <div className="grid grid-cols-1 gap-2">
            {AREA_BUTTONS.map(({ type, label, icon: Icon, tone }) => (
              <button type="button" key={type} onClick={() => addArea(type)} className="btn btn-secondary flex items-center gap-2">
                <Icon className={`w-4 h-4 ${tone}`} /> {label}
              </button>
            ))}
          </div>
        </Section>

        <Section title="Template Info">
          <div>
            <label className="form-label" htmlFor="template-name">Name</label>
            <input id="template-name" type="text" value={name} onChange={e => setName(e.target.value)} placeholder="Hero Journey" className="form-input" />
            {!template && name.trim() && <p className="mt-1 font-mono text-xs text-[var(--color-text-secondary)]">id: {toTemplateId(name) || '-'}</p>}
          </div>
          <div>
            <label className="form-label" htmlFor="template-description">Description</label>
            <textarea id="template-description" rows={2} value={description} onChange={e => setDescription(e.target.value)} placeholder="Brief description..." className="form-input" />
          </div>
          <div>
            <label className="form-label" htmlFor="template-theme">Theme</label>
            <select id="template-theme" value={theme} onChange={e => setTheme(e.target.value)} className="form-input">
              {['any', ...themeIds.filter(t => t !== 'any')].map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label" htmlFor="template-grid">Grid size</label>
            <select id="template-grid" value={gridSize} onChange={e => changeGrid(e.target.value)} className="form-input">
              {Object.entries(GRID_SIZES).map(([key, dims]) => <option key={key} value={key}>{key} ({dims.w}x{dims.h})</option>)}
            </select>
          </div>
        </Section>

        <Section title="Variations">
          <label className="flex items-center gap-2 text-sm text-[var(--color-text-primary)]">
            <input type="checkbox" checked={variations.allowExtraAreas} onChange={e => setVariations({ ...variations, allowExtraAreas: e.target.checked })} />
            Extra areas
          </label>
          {variations.allowExtraAreas && (
            <NumberInput id="variation-areas" label="Max extra areas" min={0} max={10} value={variations.maxExtraAreas}
              onChange={value => setVariations({ ...variations, maxExtraAreas: value })} />
          )}
          <label className="flex items-center gap-2 text-sm text-[var(--color-text-primary)]">
            <input type="checkbox" checked={variations.allowExtraConnections} onChange={e => setVariations({ ...variations, allowExtraConnections: e.target.checked })} />
            Extra connections
          </label>
          {variations.allowExtraConnections && (
            <NumberInput id="variation-connections" label="Max extra connections" min={0} max={10} value={variations.maxExtraConnections}
              onChange={value => setVariations({ ...variations, maxExtraConnections: value })} />
          )}
        </Section>

        <Section title="Area Properties">
          {area ? (
            <div className="space-y-3" data-testid="template-area-properties">
              <div className="font-mono text-sm text-[var(--color-primary)]">{area.id}</div>
              <div>
                <label className="form-label" htmlFor="area-type">Type</label>
                <select id="area-type" value={area.type} onChange={e => updateArea({ type: e.target.value })} className="form-input">
                  {AREA_BUTTONS.map(({ type }) => <option key={type} value={type}>{type}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <NumberInput id="area-width" label="Width" min={3} max={20} value={area.rect.w} onChange={w => updateArea({ rect: { ...area.rect, w } })} />
                <NumberInput id="area-height" label="Height" min={3} max={20} value={area.rect.h} onChange={h => updateArea({ rect: { ...area.rect, h } })} />
              </div>
              <NumberInput id="area-floor" label="Floor" min={-2} max={2} value={area.floor || 0} onChange={floor => updateArea({ floor })} />
              <button type="button" onClick={deleteArea} className="btn btn-danger w-full">Delete Area</button>
            </div>
          ) : (
            <ul className="list-disc space-y-1 pl-4 text-xs text-[var(--color-text-secondary)]">
              <li>Add an area, or select one in Edit Layout mode</li>
              <li>Corridor Mode: click two areas to connect them</li>
              <li>Drag areas to reposition them</li>
            </ul>
          )}
        </Section>

        <Section title="Area Size Reference">
          <table className="w-full text-xs">
            <tbody>
              {SIZE_REFERENCE.map(([label, size]) => (
                <tr key={label}>
                  <td className="py-0.5 pr-2 text-[var(--color-primary)]">{label}</td>
                  <td className="text-[var(--color-text-secondary)]">{size}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-[var(--color-text-secondary)]">Location affinity matches locations to areas by their width x height.</p>
        </Section>

        <button type="button" onClick={save} disabled={saving || !name.trim() || areaCount === 0} className="btn btn-primary flex w-full items-center justify-center gap-1">
          <Save className="w-4 h-4" /> Save Template
        </button>
      </aside>

      <div className="card flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-[var(--color-text-primary)]">Layout</h2>
          <div className="font-mono text-xs text-[var(--color-text-secondary)]">
            Areas: {areaCount} | Corridors: {Object.keys(level.corridors).length}
          </div>
        </div>
        <div className="h-[70vh] min-h-[400px]">
          <MapView
            level={level}
            cellSize={8}
            showDoors
            editable
            onLevelChange={setLevel}
            onAreaSelect={setSelectedArea}
            selectedAreaId={selectedArea}
            hideStats
            hideLegend
          />
        </div>
      </div>
    </div>
  );
}

export default function TemplateBuilderPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { base } = useLibraryRoute('templates');
  const templates = useMudLibrary('templates', selectTemplates);
  const themes = useMudLibrary('themes');

  if (templates.loading) return <LibraryLayout loading />;

  const existing = id ? templates.items.find(t => t.id === id) : null;
  const backToTemplates = () => navigate(id ? `${base}/${encodeURIComponent(id)}` : base);

  if (id && !existing?.baseLayout) {
    return (
      <div className="card space-y-3">
        <p className="text-[var(--color-text-primary)]">
          {existing ? `Template ${id} is parametric; edit its parameters on the Templates page.` : `Template ${id} not found.`}
        </p>
        <button type="button" onClick={backToTemplates} className="btn btn-secondary">Back to Templates</button>
      </div>
    );
  }

  const save = async template => {
    const saved = existing ? await templates.update(template.id, template) : await templates.create(template);
    if (saved) navigate(`${base}/${encodeURIComponent(template.id)}`);
  };

  return (
    <Builder
      key={id || 'new'}
      template={existing}
      themeIds={themes.items.map(theme => theme.id)}
      onSave={save}
      onClose={backToTemplates}
    />
  );
}
