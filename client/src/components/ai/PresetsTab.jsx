import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Play, Pencil, Eye } from 'lucide-react';
import toast from 'react-hot-toast';
import { getJson, sendJson, errorMessage } from './api';
import { Pill, ConfirmButton } from './ui';
import PresetEditor from './PresetEditor';
import { formatUntil } from './usageFormat';

const readinessPill = (id, preset) => {
  const r = preset.readiness;
  if (!preset.enabled) return <Pill data-testid={`preset-pill-${id}`}>Disabled</Pill>;
  if (r?.ready)
    return (
      <Pill tone="success" data-testid={`preset-pill-${id}`}>
        Ready
      </Pill>
    );
  return (
    <Pill tone="warning" data-testid={`preset-pill-${id}`}>
      {r?.reason || 'Not ready'}
    </Pill>
  );
};

const PresetsTab = () => {
  const [presets, setPresets] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [editing, setEditing] = useState(null); // { id, preset } | { id: null } for new
  const [testing, setTesting] = useState(null);
  const [cooldowns, setCooldowns] = useState({});
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const [pre, cat, cool] = await Promise.all([
      getJson('/api/ai/presets'),
      getJson('/api/ai/catalog'),
      getJson('/api/ai/cooldowns'),
    ]);
    if (!mountedRef.current) return;
    setPresets(pre.presets || {});
    setCatalog(cat.harnesses ? cat : null);
    setCooldowns(Object.fromEntries((cool.cooldowns || []).map(c => [c.presetId, c])));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const test = async id => {
    setTesting(id);
    const data = await sendJson(`/api/ai/presets/${id}/test`, 'POST');
    if (mountedRef.current) setTesting(null);
    refresh(); // a rate or usage limit during the test starts a cooldown
    if (data.success) toast.success(`${id}: ${data.message || 'OK'}`);
    else {
      // kind is the classified failure (auth, rate-limit, network, ...), see docs/AI-PROVIDERS.md.
      const message = errorMessage(data, `${id}: test failed`);
      toast.error(data.kind ? `${id} (${data.kind}): ${message}` : message);
    }
  };

  const remove = async id => {
    const data = await sendJson(`/api/ai/presets/${id}`, 'DELETE');
    if (data.success) {
      toast.success(`Deleted ${id}`);
      refresh();
    } else toast.error(errorMessage(data, 'Could not delete the preset'));
  };

  if (!presets || !catalog) {
    return (
      <div className="flex items-center gap-2 text-[var(--color-text-secondary)]">
        <RefreshCw className="w-4 h-4 animate-spin" />
        Loading presets...
      </div>
    );
  }

  const groups = catalog.harnesses
    .map(h => ({
      harness: h,
      items: Object.entries(presets).filter(([, p]) => p.harness === h.id),
    }))
    .filter(g => g.items.length);
  const backendLabel = id => catalog.backends.find(b => b.id === id)?.label || id;

  return (
    <div className="space-y-6" data-testid="ai-presets">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-[var(--color-text-secondary)]">
          A preset is a harness (what drives the model) on a backend (where it runs).
        </p>
        <button
          onClick={() => setEditing({ id: null })}
          data-testid="new-preset"
          className="btn btn-primary flex items-center gap-2 shrink-0"
        >
          <Plus className="w-4 h-4" />
          New preset
        </button>
      </div>

      {groups.length === 0 && (
        <div className="card text-sm text-[var(--color-text-secondary)]">
          No presets yet. Create one, or use the recommended setup on the Setup tab.
        </div>
      )}

      {groups.map(({ harness, items }) => (
        <div key={harness.id} className="space-y-2" data-testid={`preset-group-${harness.id}`}>
          <h3 className="text-sm font-medium text-[var(--color-text-secondary)] uppercase tracking-wide">
            {harness.label}
          </h3>
          {items.map(([id, preset]) => (
            <div
              key={id}
              data-testid={`preset-card-${id}`}
              className="card flex flex-wrap items-center gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="font-medium text-[var(--color-text-primary)] truncate">
                  {preset.name || id}
                </div>
                <div className="text-xs text-[var(--color-text-secondary)] truncate">
                  {id} · {backendLabel(preset.backend)}
                  {preset.models?.medium ? ` · ${preset.models.medium}` : ''}
                  {preset.fallbacks?.length
                    ? ` · falls back to ${preset.fallbacks.join(', ')}`
                    : ''}
                </div>
              </div>
              {preset.capabilities?.vision && (
                <Pill data-testid={`preset-vision-${id}`}>
                  <span className="inline-flex items-center gap-1" title="Accepts images">
                    <Eye className="w-3 h-3" />
                    vision
                  </span>
                </Pill>
              )}
              {cooldowns[id] && (
                <Pill tone="warning" data-testid={`preset-cooldown-${id}`}>
                  {cooldowns[id].kind}: cooling down until {formatUntil(cooldowns[id].until)}
                </Pill>
              )}
              {readinessPill(id, preset)}
              <div className="flex items-center gap-2">
                <button
                  onClick={() => test(id)}
                  disabled={testing === id}
                  className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1"
                >
                  {testing === id ? (
                    <RefreshCw className="w-3 h-3 animate-spin" />
                  ) : (
                    <Play className="w-3 h-3" />
                  )}
                  Test
                </button>
                <button
                  onClick={() => setEditing({ id, preset })}
                  className="btn btn-secondary text-xs py-1 px-3 flex items-center gap-1"
                >
                  <Pencil className="w-3 h-3" />
                  Edit
                </button>
                <ConfirmButton
                  label="Delete"
                  confirmLabel="Really delete?"
                  onConfirm={() => remove(id)}
                  testId={`preset-delete-${id}`}
                />
              </div>
            </div>
          ))}
        </div>
      ))}

      {editing && (
        <PresetEditor
          catalog={catalog}
          existingIds={Object.keys(presets)}
          presets={presets}
          id={editing.id}
          preset={editing.preset}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}
    </div>
  );
};

export default PresetsTab;
