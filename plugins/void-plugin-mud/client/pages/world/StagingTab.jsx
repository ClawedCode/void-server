import { useCallback, useEffect, useState } from 'react';
import { Layers, Upload, Trash2, Send } from 'lucide-react';
import toast from 'react-hot-toast';
import { EmptyState, StatsCard, Spinner, confirm } from '@void/components/ui';
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import NumberInput from '../../components/NumberInput';
import ValidatorReport from './ValidatorReport';
import useMudLibrary from '../../hooks/useMudLibrary';
import { usePluginApi } from '@void/contexts/PluginContext';
import { buildBatch, diffSections, SIZES, STATUS_BADGE } from '../../lib/worldLab';

const POLL_MS = 2500;
const DEFAULT_FORM = { theme: '', size: 'small', roomCount: 8, count: 3, seed: '', replaceMapId: '' };

const describe = ({ theme, size, roomCount, seed }) => `${theme} · ${size} · ${roomCount} rooms · seed ${seed}`;

// Batch form: N worlds of one theme/size/room count, seeds counting up; optionally replacing a library map
function BatchForm({ themes, maps, busy, onQueue }) {
  const [form, setForm] = useState(DEFAULT_FORM);
  const set = (key, value) => setForm(prev => ({ ...prev, [key]: value }));
  const theme = form.theme || themes[0]?.id || '';
  const themeMaps = maps.filter(map => map.theme === theme);

  const submit = e => {
    e.preventDefault();
    const seed = form.seed.trim() === '' ? null : Number(form.seed);
    if (seed !== null && !Number.isSafeInteger(seed)) {
      toast.error('Seed must be a whole number');
      return;
    }
    onQueue(buildBatch({ theme, size: form.size, roomCount: form.roomCount, count: form.count, firstSeed: seed, replaceMapId: form.replaceMapId }));
  };

  return (
    <form onSubmit={submit} className="card space-y-3" data-testid="staging-batch-form">
      <h2 className="text-lg font-bold text-text-primary">Queue a batch</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
        <div className="col-span-2 md:col-span-1">
          <label htmlFor="staging-theme" className="form-label">Theme</label>
          <select id="staging-theme" value={theme} onChange={e => setForm(prev => ({ ...prev, theme: e.target.value, replaceMapId: '' }))} className="form-input" data-testid="staging-theme-select">
            {themes.map(entry => <option key={entry.id} value={entry.id}>{entry.name || entry.id}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="staging-size" className="form-label">Size</label>
          <select id="staging-size" value={form.size} onChange={e => set('size', e.target.value)} className="form-input" data-testid="staging-size-select">
            {SIZES.map(size => <option key={size} value={size}>{size}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="staging-rooms" className="form-label">Rooms</label>
          <NumberInput id="staging-rooms" value={form.roomCount} min={3} max={30} integer onChange={value => set('roomCount', value)} className="form-input" data-testid="staging-rooms-input" />
        </div>
        <div>
          <label htmlFor="staging-count" className="form-label">Worlds</label>
          <NumberInput id="staging-count" value={form.count} min={1} max={10} integer onChange={value => set('count', value)} className="form-input" data-testid="staging-count-input" />
        </div>
        <div>
          <label htmlFor="staging-seed" className="form-label">First seed</label>
          <input id="staging-seed" type="number" step="1" placeholder="random" value={form.seed} onChange={e => set('seed', e.target.value)} className="form-input" data-testid="staging-seed-input" />
        </div>
        <div className="col-span-2 md:col-span-1">
          <label htmlFor="staging-replace" className="form-label">Promote as</label>
          <select id="staging-replace" value={form.replaceMapId} onChange={e => set('replaceMapId', e.target.value)} className="form-input" data-testid="staging-replace-select">
            <option value="">New map</option>
            {themeMaps.map(map => <option key={map.id} value={map.id}>Replace {map.name}</option>)}
          </select>
        </div>
      </div>
      <button type="submit" disabled={busy || !theme} className="btn btn-primary flex items-center gap-2" data-testid="staging-queue-button">
        <Send className="w-4 h-4" /> {busy ? 'Queueing...' : `Queue ${form.count} world${form.count === 1 ? '' : 's'}`}
      </button>
    </form>
  );
}

function DiffView({ diff }) {
  const sections = diffSections(diff);
  if (!sections.length) return <p className="text-sm text-text-secondary">No changes against the library.</p>;
  const lines = (items, sign, tone) => items.map(line => (
    <li key={`${sign}${line}`} className={`font-mono text-xs ${tone}`}>{sign} {line}</li>
  ));
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="staging-diff">
      {sections.map(section => (
        <div key={section.key} className="rounded border border-border p-2">
          <h4 className="text-sm font-medium text-text-primary mb-1">{section.label}</h4>
          <ul className="space-y-0.5 max-h-48 overflow-auto">
            {lines(section.added, '+', 'text-success')}
            {lines(section.removed, '−', 'text-error')}
            {lines(section.changed, '~', 'text-warning')}
          </ul>
        </div>
      ))}
    </div>
  );
}

function EntryDetail({ detail, onPromote, onDiscard }) {
  const { entry, report, diff } = detail;
  const summary = entry.summary;
  return (
    <div className="card space-y-4" data-testid="staging-detail">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={`badge ${STATUS_BADGE[entry.status]}`} data-testid="staging-detail-status">{entry.status}</span>
            <span className="font-mono text-sm text-text-primary truncate">{entry.id}</span>
          </div>
          <p className="text-sm text-text-secondary">
            {describe(entry.request)} · {entry.request.replaceMapId ? `replaces ${entry.request.replaceMapId}` : `new map ${entry.mapId}`}
          </p>
        </div>
        <div className="flex gap-2">
          {entry.status === 'ready' && (
            <button type="button" onClick={onPromote} className="btn btn-primary btn-sm flex items-center gap-1" data-testid="staging-promote-button">
              <Upload className="w-4 h-4" /> Promote
            </button>
          )}
          {entry.status !== 'running' && (
            <button type="button" onClick={onDiscard} className="btn btn-danger btn-sm flex items-center gap-1" data-testid="staging-discard-button">
              <Trash2 className="w-4 h-4" /> Discard
            </button>
          )}
        </div>
      </div>
      {entry.error && <div className="banner-danger rounded p-3 text-sm" role="alert">{entry.error}</div>}
      {['queued', 'running'].includes(entry.status) && <Spinner showLabel label={entry.status === 'queued' ? 'Waiting in the queue' : 'Generating'} />}
      {summary && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <StatsCard label="Rooms" value={summary.rooms} />
          <StatsCard label="Items placed" value={summary.items} />
          <StatsCard label="NPCs placed" value={summary.encounters} />
          <StatsCard label="Errors" value={summary.errors} tone={summary.errors ? 'error' : 'success'} />
          <StatsCard label="Warnings" value={summary.warnings} tone={summary.warnings ? 'warning' : 'success'} />
        </div>
      )}
      {diff && (
        <section className="space-y-2">
          <h3 className="font-bold text-text-primary">
            Changes against the library <span className="text-sm font-normal text-text-tertiary">(+{diff.counts.added} −{diff.counts.removed} ~{diff.counts.changed})</span>
          </h3>
          <DiffView diff={diff} />
        </section>
      )}
      {report && (
        <section className="space-y-2">
          <h3 className="font-bold text-text-primary">Validator report</h3>
          <ValidatorReport report={report} testId="staging-report" />
        </section>
      )}
    </div>
  );
}

export default function StagingTab() {
  const { request } = usePluginApi();
  const [state, setState] = useState(null);
  const themes = useMudLibrary('themes').items;
  // Game instances are per-game copies; only library maps can be replaced
  const maps = useMudLibrary('maps').items.filter(map => !map.tags?.includes('game-instance'));
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState(null);

  const load = useCallback(() => request('/staging', { quiet: true }).then(data => data && setState(data)), [request]);

  useEffect(() => {
    load();
  }, [load]);

  // Poll while anything is queued or generating
  const pending = (state?.queue?.pending || 0) > 0;
  useVisibleRefetch(load, { intervalMs: POLL_MS, enabled: pending });

  const selectedStatus = state?.entries.find(entry => entry.id === selected)?.status;
  useEffect(() => {
    if (!selected) return undefined;
    let live = true;
    request(`/staging/${selected}`).then(data => {
      if (live) setDetail(data);
    });
    return () => {
      live = false;
    };
  }, [request, selected, selectedStatus]);

  const queue = async requests => {
    setBusy(true);
    const data = await request('/staging/batch', { method: 'POST', body: { requests } });
    setBusy(false);
    if (!data) return;
    toast.success(`Queued ${data.entries.length} world${data.entries.length === 1 ? '' : 's'}`);
    load();
  };

  const promote = async () => {
    const { entry } = detail;
    const errors = entry.summary?.errors || 0;
    const target = entry.request.replaceMapId
      ? `It replaces ${entry.request.replaceMapId}; the old file is kept in the staging backup.`
      : `It adds map ${entry.mapId}, with its new items and NPCs, to the library.`;
    const ok = await confirm(errors
      ? { title: 'Promote a world with validator errors?', body: `${errors} validator error${errors === 1 ? '' : 's'}. ${target}`, confirmLabel: 'Promote anyway', danger: true, requireText: 'promote' }
      : { title: 'Promote to the library?', body: target, confirmLabel: 'Promote' });
    if (!ok) return;
    const data = await request(`/staging/${entry.id}/promote`, { method: 'POST', body: { acceptErrors: errors > 0 } });
    if (!data) return;
    toast.success(`Promoted to the library as ${data.entry.mapId}`);
    load();
  };

  const discard = async () => {
    const { entry } = detail;
    const body = entry.status === 'promoted'
      ? 'Its files are deleted, including the backup of what its promotion replaced. The promoted map stays in the library.'
      : 'Its files are deleted; the library is not touched.';
    const ok = await confirm({ title: 'Discard this staged world?', body, confirmLabel: 'Discard', danger: true });
    if (!ok) return;
    if (!(await request(`/staging/${entry.id}`, { method: 'DELETE' }))) return;
    toast.success('Discarded');
    setSelected(null);
    setDetail(null);
    load();
  };

  if (!state) return <Spinner center label="Loading staging" />;
  const workerDown = state.worker && state.worker.state !== 'running';

  return (
    <div className="space-y-4" data-testid="staging-tab">
      {state.fakeAi && (
        <div className="banner-info rounded p-3 text-sm" data-testid="staging-fake-ai">
          <span className="badge badge-info mr-2">Test AI</span>
          VOID_MUD_FAKE_AI is on: batches use a fixed test dressing, not your AI provider.
        </div>
      )}
      {workerDown && (
        <div className="banner-warning rounded p-3 text-sm" role="status" data-testid="staging-worker-banner">
          The generation worker is {state.worker.state}. Queued worlds wait until it runs (Settings › Features › Plugin workers).
        </div>
      )}
      <BatchForm themes={themes} maps={maps} busy={busy} onQueue={queue} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="card space-y-2 lg:col-span-1">
          <h2 className="font-bold text-text-primary flex items-center justify-between">
            Staged worlds
            <span className="text-xs font-normal text-text-tertiary" data-testid="staging-queue-status">
              {state.queue.pending} pending of {state.queue.max}
            </span>
          </h2>
          {state.entries.length === 0 && <EmptyState compact icon={Layers} title="Nothing staged" hint="Queue a batch to generate worlds for review." />}
          <ul className="space-y-1" data-testid="staging-list">
            {state.entries.map(entry => (
              <li key={entry.id}>
                <button
                  type="button"
                  onClick={() => setSelected(entry.id)}
                  className={`w-full text-left rounded border p-2 transition-colors ${entry.id === selected ? 'border-primary bg-surface-raised' : 'border-border hover:border-primary/50'}`}
                  data-testid={`staging-item-${entry.id}`}
                >
                  <div className="flex items-center gap-2">
                    <span className={`badge ${STATUS_BADGE[entry.status]}`}>{entry.status}</span>
                    <span className="text-sm text-text-primary truncate">{describe(entry.request)}</span>
                  </div>
                  {entry.summary && (
                    <div className="text-xs text-text-tertiary mt-1">
                      {entry.summary.rooms} rooms · {entry.summary.errors} errors · {entry.summary.warnings} warnings
                    </div>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="lg:col-span-2">
          {detail && detail.entry.id === selected
            ? <EntryDetail detail={detail} onPromote={promote} onDiscard={discard} />
            : <div className="card"><EmptyState compact icon={Layers} title="Select a staged world" hint="Review its changes and validator report, then promote or discard it." /></div>}
        </div>
      </div>
    </div>
  );
}
