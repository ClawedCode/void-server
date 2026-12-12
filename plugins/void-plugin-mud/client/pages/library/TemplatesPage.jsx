import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { LayoutTemplate, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { usePluginApi } from '@void/contexts/PluginContext';
import MapView from '../../components/mapview/MapView';
import NumberInput from '../../components/NumberInput';
import { GRID_SIZES, layoutToLevel } from '../../components/mapview/templateLayout';
import LibraryLayout from '../../components/library/LibraryLayout';
import LibraryHeader from '../../components/library/LibraryHeader';
import LibraryModal from '../../components/library/LibraryModal';
import ThemeBadge from '../../components/library/ThemeBadge';
import useMudLibrary, { selectTemplates } from '../../hooks/useMudLibrary';
import useLibraryRoute from '../../hooks/useLibraryRoute';

// Parametric templates are previewed by generating a map with them
const generatePreview = (api, template, params) => api.json('/library/maps/generate', {
  method: 'POST',
  body: {
    themeId: !template.theme || template.theme === 'any' ? 'terminal' : template.theme,
    config: { roomCount: params.areaCount, gridSize: params.gridSize, layoutTemplate: template.id }
  }
});

const Metric = ({ label, value }) => (
  <div className="rounded border border-[var(--color-border)] p-3">
    <div className="text-xs text-[var(--color-text-secondary)]">{label}</div>
    <div className="text-xl text-[var(--color-primary)]">{value ?? '-'}</div>
  </div>
);

const NumberField = ({ label, ...rest }) => (
  <label className="block text-xs text-[var(--color-text-secondary)]">
    {label}
    <NumberInput className="form-input mt-1" {...rest} />
  </label>
);

// Anchor counts/radii and fill percentage of a parametric template.
// Which anchors are editable comes from the saved template, so editing a count never hides its row.
function ParameterEditor({ template, draft, setDraft }) {
  if (draft.baseLayout) {
    return <p className="text-xs text-[var(--color-text-secondary)]">Visual template: edit its layout in the Template Builder.</p>;
  }
  if (!draft.anchors) {
    return <p className="text-xs text-[var(--color-text-secondary)]">No editable parameters for this template type.</p>;
  }
  const setAnchor = (index, changes) =>
    setDraft({ ...draft, anchors: draft.anchors.map((anchor, i) => (i === index ? { ...anchor, ...changes } : anchor)) });
  return (
    <div className="space-y-3 text-sm">
      <label className="block text-xs text-[var(--color-text-secondary)]">
        Fill percentage (organic areas): {Math.round((draft.fillPercentage || 0) * 100)}%
        <input type="range" min="0" max="1" step="0.1" value={draft.fillPercentage || 0}
          onChange={e => setDraft({ ...draft, fillPercentage: Number(e.target.value) })} className="w-full" />
      </label>
      {draft.anchors.map((anchor, index) => !template.anchors?.[index]?.count ? null : (
        <div key={anchor.id || index} className="border-t border-[var(--color-border)] pt-2">
          <div className="mb-2 font-mono text-[var(--color-text-primary)]">{anchor.id} ({anchor.role})</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <NumberField label="Count" min={1} max={12} integer value={anchor.count} onChange={value => setAnchor(index, { count: value })} />
            {anchor.radius !== undefined && (
              <NumberField label="Radius (fraction)" min={0.1} max={0.5} step="0.05" value={anchor.radius} onChange={value => setAnchor(index, { radius: value })} />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function TemplatesPage() {
  const api = usePluginApi();
  const navigate = useNavigate();
  const { base, selectedId, open, close } = useLibraryRoute('templates');
  const templates = useMudLibrary('templates', selectTemplates);

  const [params, setParams] = useState({ areaCount: 15, gridSize: 'medium' });
  const [applied, setApplied] = useState(params);
  const [generated, setGenerated] = useState(null); // { templateId, level, seed }
  const [previewing, setPreviewing] = useState(false);
  const [draft, setDraft] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const current = templates.items.find(t => t.id === selectedId) || (selectedId ? null : templates.items[0]) || null;
  const layoutLevel = useMemo(() => (current?.baseLayout ? layoutToLevel(current.baseLayout) : null), [current]);

  useEffect(() => {
    if (!current || current.baseLayout) return undefined;
    let live = true;
    setPreviewing(true);
    generatePreview(api, current, applied)
      .then(result => live && setGenerated({ templateId: current.id, level: result.level, seed: result.seed }))
      .catch(err => live && toast.error(`Preview failed: ${err.message}`))
      .finally(() => live && setPreviewing(false));
    return () => {
      live = false;
    };
  }, [api, current, applied]);

  const preview = layoutLevel
    ? { level: layoutLevel, seed: null }
    : generated?.templateId === current?.id ? generated : null;

  const select = id => {
    setDraft(null);
    setConfirmDelete(false);
    open(id);
  };

  const saveDraft = async () => {
    if (await templates.update(current.id, draft)) setDraft(null);
  };

  const remove = async () => {
    const removed = await templates.remove(current.id);
    setConfirmDelete(false);
    if (!removed) return;
    const next = templates.items.find(t => t.id !== current.id);
    if (next) open(next.id);
    else close();
  };

  return (
    <LibraryLayout loading={templates.loading}>
      <LibraryHeader
        icon={LayoutTemplate}
        title="Templates"
        subtitle="Map layout templates: parametric anchors or visual layouts drawn in the builder"
        createLabel="New Visual Template"
        onCreate={() => navigate(`${base}/builder`)}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="card space-y-4">
          <div className="space-y-2" data-testid="template-list">
            {templates.items.length === 0 && <p className="text-sm text-[var(--color-text-secondary)]">No templates yet</p>}
            {templates.items.map(template => (
              <button
                type="button"
                key={template.id}
                onClick={() => select(template.id)}
                data-testid={`template-item-${template.id}`}
                className={`w-full rounded border p-3 text-left transition-colors ${
                  current?.id === template.id
                    ? 'border-[var(--color-primary)] text-[var(--color-primary)]'
                    : 'border-[var(--color-border)] text-[var(--color-text-primary)] hover:border-[var(--color-primary)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold">{template.name || template.id}</span>
                  <ThemeBadge theme={template.theme} />
                </div>
                {template.description && <div className="mt-1 text-xs text-[var(--color-text-secondary)]">{template.description}</div>}
              </button>
            ))}
          </div>

          <div className="space-y-3 border-t border-[var(--color-border)] pt-4">
            <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">Preview parameters</h3>
            <label className="block text-xs text-[var(--color-text-secondary)]">
              Area count: {params.areaCount}
              <input type="range" min="8" max="25" value={params.areaCount} onChange={e => setParams({ ...params, areaCount: Number(e.target.value) })} className="w-full" />
            </label>
            <label className="block text-xs text-[var(--color-text-secondary)]">
              Grid size
              <select value={params.gridSize} onChange={e => setParams({ ...params, gridSize: e.target.value })} className="form-input mt-1">
                {Object.entries(GRID_SIZES).map(([value, dims]) => <option key={value} value={value}>{value} ({dims.w}x{dims.h})</option>)}
              </select>
            </label>
            <button type="button" onClick={() => setApplied({ ...params })} disabled={previewing || !current || !!current.baseLayout} className="btn btn-secondary flex w-full items-center justify-center gap-1">
              <RefreshCw className={`w-4 h-4 ${previewing ? 'animate-spin' : ''}`} /> {previewing ? 'Generating...' : 'Regenerate Preview'}
            </button>
          </div>
        </div>

        <div className="card space-y-4 lg:col-span-2">
          {current ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-[var(--color-text-primary)]">
                  {draft ? 'Editing' : 'Preview'}: {current.name || current.id}
                </h2>
                {draft ? (
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setDraft(null)} className="btn btn-secondary">Cancel</button>
                    <button type="button" onClick={saveDraft} className="btn btn-primary">Save Changes</button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {current.baseLayout && (
                      <button type="button" onClick={() => navigate(`${base}/builder/${encodeURIComponent(current.id)}`)} className="btn btn-primary">Edit in Builder</button>
                    )}
                    {!current.baseLayout && (
                      <button type="button" onClick={() => setDraft(structuredClone(current))} className="btn btn-secondary">Edit Parameters</button>
                    )}
                    <button type="button" onClick={() => setConfirmDelete(true)} className="btn btn-danger">Delete</button>
                  </div>
                )}
              </div>

              {draft && (
                <div className="rounded border border-[var(--color-border)] p-4">
                  <ParameterEditor template={current} draft={draft} setDraft={setDraft} />
                </div>
              )}

              {preview ? (
                <>
                  <div className="h-[28rem]" data-testid="template-preview">
                    <MapView key={current.id} level={preview.level} cellSize={8} showDoors hideStats hideLegend />
                  </div>
                  <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
                    <Metric label="Areas" value={preview.level.metrics?.areaCount} />
                    <Metric label="Corridors" value={preview.level.metrics?.corridorCount} />
                    <Metric label="Floors" value={preview.level.floorCount} />
                  </div>
                  <div className="space-y-1 font-mono text-xs text-[var(--color-text-secondary)]">
                    <div>Template: <span className="text-[var(--color-text-primary)]">{current.name || current.id}</span></div>
                    <div>Theme: <span className="text-[var(--color-text-primary)]">{current.theme || 'any'}</span></div>
                    {preview.seed !== null && <div>Seed: <span className="text-[var(--color-text-primary)]">{preview.seed}</span></div>}
                  </div>
                </>
              ) : (
                <p className="py-12 text-center text-[var(--color-text-secondary)]">{previewing ? 'Generating preview...' : 'No preview available'}</p>
              )}
            </>
          ) : (
            <p className="py-12 text-center text-[var(--color-text-secondary)]">
              {selectedId ? `Template ${selectedId} not found` : 'Select a template to preview'}
            </p>
          )}
        </div>
      </div>

      {confirmDelete && current && (
        <LibraryModal title="Delete Template?" onClose={() => setConfirmDelete(false)}>
          <p className="mb-4 text-[var(--color-text-secondary)]">
            Delete <strong className="text-[var(--color-text-primary)]">{current.name || current.id}</strong>? This cannot be undone.
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setConfirmDelete(false)} className="btn btn-secondary">Cancel</button>
            <button type="button" onClick={remove} className="btn btn-danger">Delete Template</button>
          </div>
        </LibraryModal>
      )}
    </LibraryLayout>
  );
}
