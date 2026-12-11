import { useMemo, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  GripVertical,
  LayoutGrid,
  RotateCcw,
  Save,
  X,
} from 'lucide-react';
import { CORE_WIDGETS } from '../config/dashboardWidgets';
import {
  WIDGET_SIZES,
  buildRegistry,
  mergeLayout,
  moveItem,
  toSavedLayout,
  updateItem,
  visibleItems,
} from '../lib/dashboardLayout';
import { useVisibleRefetch } from '../hooks/useVisibleRefetch';
import { apiJson } from '../utils/api';
import { Spinner, confirm } from '../components/ui';
import WidgetBody from '../components/dashboard/WidgetBody';

// The dashboard: core and plugin widgets from one registry, laid out by the owner's saved layout
// (GET/PUT/DELETE /api/dashboard/layout). "Edit layout" shows every widget, hidden ones included, to
// reorder (drag and drop, or the arrow buttons), resize and hide; Save stores it on the server.

const LAYOUT_URL = '/api/dashboard/layout';

// Literal classes so Tailwind keeps them; one column below lg
const SIZE_CLASS = { sm: 'lg:col-span-1', md: 'lg:col-span-2', lg: 'lg:col-span-3' };
const SIZE_LABEL = { sm: 'Small', md: 'Medium', lg: 'Large' };

const EditBar = ({ item, index, count, onMove, onUpdate }) => {
  const { key, size, hidden, widget } = item;
  return (
    <div
      className="flex flex-wrap items-center gap-2 mb-2 p-2 rounded-lg border border-border bg-surface-secondary"
      data-testid={`dashboard-edit-bar-${key}`}
    >
      <GripVertical className="w-4 h-4 text-text-tertiary cursor-grab" aria-hidden="true" />
      <span className="text-sm font-medium text-text-primary flex-1 min-w-0 truncate">
        {widget.title}
        {widget.source === 'plugin' && (
          <span className="ml-2 text-xs text-text-tertiary">
            {widget.plugin.navTitle || widget.plugin.name}
          </span>
        )}
      </span>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        onClick={() => onMove(index, index - 1)}
        disabled={index === 0}
        aria-label={`Move ${widget.title} up`}
        data-testid={`dashboard-move-up-${key}`}
      >
        <ArrowUp className="w-3 h-3" aria-hidden="true" />
      </button>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        onClick={() => onMove(index, index + 1)}
        disabled={index === count - 1}
        aria-label={`Move ${widget.title} down`}
        data-testid={`dashboard-move-down-${key}`}
      >
        <ArrowDown className="w-3 h-3" aria-hidden="true" />
      </button>
      <div role="group" aria-label={`${widget.title} size`} className="flex gap-1">
        {WIDGET_SIZES.map(s => (
          <button
            key={s}
            type="button"
            className={`btn btn-sm ${s === size ? 'btn-primary' : 'btn-secondary'}`}
            aria-pressed={s === size}
            aria-label={`${SIZE_LABEL[s]} ${widget.title}`}
            onClick={() => onUpdate(key, { size: s })}
            data-testid={`dashboard-size-${s}-${key}`}
          >
            {s.toUpperCase()}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="btn btn-secondary btn-sm inline-flex items-center gap-1"
        aria-pressed={hidden}
        onClick={() => onUpdate(key, { hidden: !hidden })}
        data-testid={`dashboard-toggle-hidden-${key}`}
      >
        {hidden ? (
          <Eye className="w-3 h-3" aria-hidden="true" />
        ) : (
          <EyeOff className="w-3 h-3" aria-hidden="true" />
        )}
        {hidden ? 'Show' : 'Hide'}
      </button>
    </div>
  );
};

const Dashboard = () => {
  const { plugins = [] } = useOutletContext() || {};
  const saved = useVisibleRefetch(signal => apiJson(LAYOUT_URL, { signal }));
  // Set after a save or reset, so the page shows it without fetching again
  const [layoutOverride, setLayoutOverride] = useState();
  const layout = layoutOverride !== undefined ? layoutOverride : saved.data?.layout;
  const [draft, setDraft] = useState(null); // the items being edited, or null
  const [dragKey, setDragKey] = useState(null);
  const [overKey, setOverKey] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const [busy, setBusy] = useState(false);

  const registry = useMemo(() => buildRegistry(CORE_WIDGETS, plugins), [plugins]);
  const items = useMemo(() => mergeLayout(layout, registry), [layout, registry]);
  const editing = draft !== null;
  const shown = editing ? draft : visibleItems(items);

  const move = (from, to) => {
    const next = moveItem(draft, from, to);
    if (next === draft) return;
    setDraft(next);
    setAnnouncement(`${draft[from].widget.title} moved to position ${to + 1} of ${draft.length}`);
  };
  const update = (key, patch) => setDraft(current => updateItem(current, key, patch));

  const finish = (nextLayout, message) => {
    setLayoutOverride(nextLayout);
    setDraft(null);
    toast.success(message);
  };

  const save = async () => {
    setBusy(true);
    const result = await apiJson(LAYOUT_URL, {
      method: 'PUT',
      body: toSavedLayout(draft, layout),
    }).catch(err => {
      toast.error(`Layout not saved: ${err.message}`);
      return null;
    });
    setBusy(false);
    if (result) finish(result.layout, 'Dashboard layout saved');
  };

  const reset = async () => {
    const ok = await confirm({
      title: 'Reset the dashboard layout?',
      body: 'Every widget shows again, in the default order and sizes.',
      confirmLabel: 'Reset',
    });
    if (!ok) return;
    setBusy(true);
    const result = await apiJson(LAYOUT_URL, { method: 'DELETE' }).catch(err => {
      toast.error(`Layout not reset: ${err.message}`);
      return null;
    });
    setBusy(false);
    if (result) finish(null, 'Dashboard layout reset');
  };

  // Native drag and drop: the dragged widget lands where the one it is dropped on was
  const dragProps = (item, index) =>
    editing
      ? {
          draggable: true,
          onDragStart: event => {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', item.key);
            setDragKey(item.key);
          },
          onDragOver: event => {
            if (!dragKey) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            if (overKey !== item.key) setOverKey(item.key);
          },
          onDrop: event => {
            event.preventDefault();
            const from = draft.findIndex(i => i.key === dragKey);
            if (from >= 0) move(from, index);
            setDragKey(null);
            setOverKey(null);
          },
          onDragEnd: () => {
            setDragKey(null);
            setOverKey(null);
          },
        }
      : {};

  const ready = saved.data !== undefined || saved.error || layoutOverride !== undefined;
  if (!ready) return <Spinner center label="Loading dashboard" />;

  return (
    <div className="space-y-4" data-testid="dashboard-page">
      <div className="flex flex-wrap justify-end gap-2">
        {editing ? (
          <>
            <button
              type="button"
              className="btn btn-secondary inline-flex items-center gap-2"
              onClick={reset}
              disabled={busy}
              data-testid="dashboard-reset-layout"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              Reset to default
            </button>
            <button
              type="button"
              className="btn btn-secondary inline-flex items-center gap-2"
              onClick={() => setDraft(null)}
              disabled={busy}
              data-testid="dashboard-cancel-layout"
            >
              <X className="w-4 h-4" aria-hidden="true" />
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary inline-flex items-center gap-2"
              onClick={save}
              disabled={busy}
              data-testid="dashboard-save-layout"
            >
              <Save className="w-4 h-4" aria-hidden="true" />
              Save layout
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn-secondary btn-sm inline-flex items-center gap-2"
            onClick={() => setDraft(items)}
            data-testid="dashboard-edit-layout"
          >
            <LayoutGrid className="w-4 h-4" aria-hidden="true" />
            Edit layout
          </button>
        )}
      </div>

      {editing && (
        <p className="text-sm text-text-secondary">
          Drag widgets to reorder them, or use the arrow buttons. Hidden widgets stay listed here
          while editing.
        </p>
      )}
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6" data-testid="dashboard-widgets">
        {shown.map((item, index) => (
          <div
            key={item.key}
            className={`${SIZE_CLASS[item.size]} min-w-0 ${
              editing && overKey === item.key && dragKey !== item.key
                ? 'outline-2 outline-dashed outline-primary rounded-lg'
                : ''
            } ${editing && dragKey === item.key ? 'opacity-50' : ''}`}
            data-testid={`dashboard-widget-${item.key}`}
            data-size={item.size}
            data-hidden={item.hidden ? 'true' : undefined}
            {...dragProps(item, index)}
          >
            {editing && (
              <EditBar
                item={item}
                index={index}
                count={shown.length}
                onMove={move}
                onUpdate={update}
              />
            )}
            {editing && item.hidden ? (
              <div className="card text-sm text-text-tertiary">
                Hidden: {item.widget.description || item.widget.title}
              </div>
            ) : (
              <div
                className={editing ? 'pointer-events-none select-none' : undefined}
                inert={editing || undefined}
              >
                <WidgetBody widget={item.widget} />
              </div>
            )}
          </div>
        ))}
      </div>
      {!shown.length && (
        <p className="text-sm text-text-secondary text-center" data-testid="dashboard-empty">
          Every widget is hidden. Choose Edit layout to show some again.
        </p>
      )}
    </div>
  );
};

export default Dashboard;
