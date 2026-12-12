import React, { useCallback, useEffect, useState } from 'react';
import { Database, Filter, ListChecks, Download, Trash2, ShieldAlert, Files } from 'lucide-react';
import toast from 'react-hot-toast';
import { usePluginApi } from '@void/contexts/PluginContext';
import { CustomSelect, MultiSelect, ToggleSwitch, StatsCard, EmptyState, confirm } from '@void/components/ui';
import { formatBytes } from '@void/utils/format';
import { REASON_LABELS, droppedSummary } from '../lib/view.js';
import { Section, NumberField } from './Section.jsx';

// Sizes read in B, KB or MB with one decimal
const BYTES_FORMAT = { units: ['B', 'KB', 'MB'], fixed: 1 };

const FORMAT_OPTIONS = [
  { value: 'chat', label: 'Chat (messages)', description: 'Axolotl type: chat_template' },
  { value: 'alpaca', label: 'Alpaca (instruction/input/output)', description: 'Axolotl type: alpaca' },
  { value: 'sharegpt', label: 'ShareGPT (conversations)', description: 'Axolotl type: chat_template with field mappings' },
];

const UNIT_OPTIONS = [
  { value: 'conversation', label: 'One item per conversation' },
  { value: 'exchange', label: 'One item per question and answer' },
];

const STATUS_BADGE = { kept: 'badge badge-success', excluded: 'badge badge-secondary', dropped: 'badge badge-danger' };

const DEFAULT_OPTIONS = {
  format: 'chat',
  systemPrompt: '',
  chats: { enabled: true, ids: [], spaces: [], from: '', to: '', unit: 'conversation' },
  memories: { enabled: true, categories: [], scopes: [], includeUntrusted: false },
  filters: { minChars: 20, maxChars: 32000, dedupe: true },
  split: { validation: 10, seed: 42 },
};

// The page's options as the API's spec (validation as a fraction, empty dates left out)
const toSpec = (options, exclude) => ({
  format: options.format,
  systemPrompt: options.systemPrompt,
  chats: { ...options.chats, from: options.chats.from || null, to: options.chats.to || null },
  memories: options.memories,
  filters: options.filters,
  split: { validation: options.split.validation / 100, seed: options.split.seed },
  exclude: [...exclude],
});

const countOptions = counts =>
  Object.entries(counts || {}).map(([value, count]) => ({ value, label: `${value} (${count})` }));

const download = async (api, id, file, name) => {
  const res = await api.fetch(`/datasets/${id}/files/${file}`);
  if (!res.ok) {
    toast.error(`Download failed (${res.status})`);
    return;
  }
  const href = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = href;
  link.download = `${name}-${file}`;
  link.click();
  URL.revokeObjectURL(href);
};

const SourcesCard = ({ sources, options, update }) => {
  const { chats, memories } = options;
  const chatOptions = sources.chats.map(c => ({
    value: c.id,
    label: c.title || c.id,
    description: `${c.messageCount} messages${c.space ? ` · ${c.space}` : ''}`,
  }));
  return (
    <Section icon={Database} title="Sources" testId="finetune-sources-card">
      <div className="space-y-3">
        <ToggleSwitch
          enabled={chats.enabled}
          onChange={v => update('chats', { enabled: v })}
          label={`Chats (${sources.chats.length})`}
          testId="finetune-chats-toggle"
        />
        {chats.enabled && (
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <span className="form-label">Chats (none picked = all)</span>
              <MultiSelect
                options={chatOptions}
                value={chats.ids}
                onChange={ids => update('chats', { ids })}
                placeholder="All chats"
                label="Chats"
                testId="finetune-chat-select"
              />
            </div>
            <div>
              <span className="form-label">Spaces (none picked = all)</span>
              <MultiSelect
                options={sources.spaces.map(s => ({ value: s, label: s }))}
                value={chats.spaces}
                onChange={spaces => update('chats', { spaces })}
                placeholder="All spaces"
                label="Spaces"
                disabled={!sources.spaces.length}
                testId="finetune-space-select"
              />
            </div>
            <label className="block">
              <span className="form-label">Messages from</span>
              <input
                type="date"
                className="form-input w-full"
                value={chats.from}
                onChange={e => update('chats', { from: e.target.value })}
                data-testid="finetune-chats-from"
              />
            </label>
            <label className="block">
              <span className="form-label">Messages to</span>
              <input
                type="date"
                className="form-input w-full"
                value={chats.to}
                onChange={e => update('chats', { to: e.target.value })}
                data-testid="finetune-chats-to"
              />
            </label>
            <div className="md:col-span-2">
              <span className="form-label">Items</span>
              <CustomSelect
                options={UNIT_OPTIONS}
                value={chats.unit}
                onChange={unit => update('chats', { unit })}
                label="Items per chat"
                testId="finetune-unit-select"
              />
            </div>
          </div>
        )}
      </div>

      <div className="space-y-3">
        <ToggleSwitch
          enabled={memories.enabled}
          onChange={v => update('memories', { enabled: v })}
          label={`Memories (${sources.memories.total})`}
          disabled={!sources.memories.available}
          testId="finetune-memories-toggle"
        />
        {!sources.memories.available && (
          <p className="text-sm text-text-tertiary">Memories could not be read right now.</p>
        )}
        {memories.enabled && sources.memories.available && (
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <span className="form-label">Categories (none picked = all)</span>
              <MultiSelect
                options={countOptions(sources.memories.categories)}
                value={memories.categories}
                onChange={categories => update('memories', { categories })}
                placeholder="All categories"
                label="Categories"
                testId="finetune-category-select"
              />
            </div>
            <div>
              <span className="form-label">Scopes (none picked = all)</span>
              <MultiSelect
                options={countOptions(sources.memories.scopes)}
                value={memories.scopes}
                onChange={scopes => update('memories', { scopes })}
                placeholder="All scopes"
                label="Scopes"
                testId="finetune-scope-select"
              />
            </div>
            <div className="md:col-span-2 space-y-1">
              <ToggleSwitch
                enabled={memories.includeUntrusted}
                onChange={v => update('memories', { includeUntrusted: v })}
                label={`Include untrusted memories (${sources.memories.untrusted})`}
                testId="finetune-untrusted-toggle"
              />
              <p className="text-xs text-text-tertiary">
                Memories from federation peers and the marketplace were written by someone else. They stay out unless
                you turn this on.
              </p>
            </div>
          </div>
        )}
      </div>
    </Section>
  );
};

const CurationCard = ({ options, update, setOptions }) => (
  <Section icon={Filter} title="Format and curation" testId="finetune-curation-card">
    <div className="grid gap-3 md:grid-cols-2">
      <div className="md:col-span-2">
        <span className="form-label">Format</span>
        <CustomSelect
          options={FORMAT_OPTIONS}
          value={options.format}
          onChange={format => setOptions(prev => ({ ...prev, format }))}
          label="Dataset format"
          testId="finetune-format-select"
        />
      </div>
      <label className="block md:col-span-2">
        <span className="form-label">System prompt (optional; chat and ShareGPT only)</span>
        <textarea
          className="form-input w-full"
          rows={2}
          maxLength={4000}
          value={options.systemPrompt}
          onChange={e => setOptions(prev => ({ ...prev, systemPrompt: e.target.value }))}
          data-testid="finetune-system-prompt"
        />
      </label>
      <NumberField
        label="Minimum characters"
        value={options.filters.minChars}
        min={1}
        onChange={v => update('filters', { minChars: v })}
        testId="finetune-min-chars"
      />
      <NumberField
        label="Maximum characters"
        value={options.filters.maxChars}
        min={1}
        onChange={v => update('filters', { maxChars: v })}
        testId="finetune-max-chars"
      />
      <NumberField
        label="Validation split (%)"
        value={options.split.validation}
        min={0}
        max={50}
        onChange={v => update('split', { validation: v })}
        testId="finetune-validation"
      />
      <NumberField
        label="Split seed"
        value={options.split.seed}
        min={0}
        onChange={v => update('split', { seed: v })}
        testId="finetune-seed"
      />
      <ToggleSwitch
        enabled={options.filters.dedupe}
        onChange={v => update('filters', { dedupe: v })}
        label="Drop duplicates"
        testId="finetune-dedupe-toggle"
      />
    </div>
  </Section>
);

const ItemRow = ({ item, excluded, onToggle }) => {
  const [open, setOpen] = useState(false);
  const canToggle = item.status !== 'dropped';
  return (
    <li className="py-2 space-y-2" data-testid={`finetune-item-${item.id}`}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={canToggle && !excluded}
          disabled={!canToggle}
          onChange={() => onToggle(item.id)}
          aria-label={`Include ${item.label}`}
          data-testid={`finetune-item-toggle-${item.id}`}
        />
        <span className={STATUS_BADGE[item.status]}>
          {item.status === 'dropped' ? REASON_LABELS[item.reason] || item.reason : item.status}
        </span>
        {item.untrusted && <span className="badge badge-warning">untrusted</span>}
        {item.split && <span className="badge badge-info">{item.split}</span>}
        <span className="text-text-primary truncate max-w-xs">{item.label}</span>
        <span className="font-mono text-text-tertiary">{item.id}</span>
        <span className="text-text-tertiary">
          {item.chars} chars · ~{item.tokens} tokens
        </span>
        {item.kinds && <span className="text-xs text-error">{item.kinds.join(', ')}</span>}
        {item.turns && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setOpen(o => !o)}
            data-testid={`finetune-item-view-${item.id}`}
          >
            {open ? 'Hide' : 'View'}
          </button>
        )}
      </div>
      {open && item.turns && (
        <div className="p-3 rounded-lg bg-surface-raised text-sm space-y-2">
          {item.turns.map((turn, i) => (
            <p key={i} className="whitespace-pre-wrap break-words">
              <span className="font-semibold text-text-secondary">{turn.role}: </span>
              <span className="text-text-primary">{turn.content}</span>
            </p>
          ))}
        </div>
      )}
    </li>
  );
};

const PreviewCard = ({ preview, exclude, onToggle }) => {
  const { stats } = preview;
  const drops = droppedSummary(stats);
  return (
    <Section icon={ListChecks} title="Preview" testId="finetune-preview-card">
      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        <StatsCard label="Kept" value={stats.kept} tone="success" testId="finetune-stat-kept" />
        <StatsCard
          label="Train / validation"
          value={`${stats.train} / ${stats.val}`}
          tone="primary"
          testId="finetune-stat-split"
        />
        <StatsCard
          label="Tokens (estimate)"
          value={stats.tokens.toLocaleString()}
          hint="About 4 characters per token"
          tone="info"
          testId="finetune-stat-tokens"
        />
        <StatsCard
          label="Secrets dropped"
          value={stats.dropped.secret || 0}
          icon={ShieldAlert}
          tone={stats.dropped.secret ? 'error' : 'success'}
          testId="finetune-stat-secrets"
        />
      </div>
      {drops.length > 0 && (
        <ul className="text-sm text-text-secondary flex flex-wrap gap-x-4 gap-y-1" data-testid="finetune-drop-summary">
          {drops.map(d => (
            <li key={d.key}>
              {d.label}: <strong className="text-text-primary">{d.count}</strong>
            </li>
          ))}
          {Object.entries(stats.secretKinds || {}).map(([kind, n]) => (
            <li key={kind} className="text-error">
              {kind}: {n}
            </li>
          ))}
        </ul>
      )}
      {preview.items.length === 0 ? (
        <EmptyState compact icon={Files} title="No items" hint="Pick at least one source with content." />
      ) : (
        <ul className="divide-y divide-border" data-testid="finetune-item-list">
          {preview.items.map(item => (
            <ItemRow key={item.id} item={item} excluded={exclude.has(item.id)} onToggle={onToggle} />
          ))}
        </ul>
      )}
      {preview.truncated && <p className="text-xs text-text-tertiary">Showing the first 2000 items.</p>}
    </Section>
  );
};

const DatasetList = ({ datasets, refreshDatasets }) => {
  const api = usePluginApi();
  const remove = async dataset => {
    const yes = await confirm({
      title: `Delete ${dataset.name}?`,
      body: 'Its train and validation files and manifest are removed. Jobs that used it keep their configs.',
      confirmLabel: 'Delete dataset',
      danger: true,
    });
    if (!yes) return;
    if (await api.request(`/datasets/${dataset.id}`, { method: 'DELETE' })) {
      toast.success('Dataset deleted');
      refreshDatasets();
    }
  };
  return (
    <Section icon={Download} title="Exported datasets" testId="finetune-dataset-list">
      {datasets.length === 0 ? (
        <EmptyState compact icon={Files} title="No datasets yet" hint="Preview, curate and export one above." />
      ) : (
        <ul className="divide-y divide-border">
          {datasets.map(d => (
            <li key={d.id} className="py-3 space-y-2" data-testid={`finetune-dataset-${d.id}`}>
              <div className="flex flex-wrap items-center gap-2">
                <strong className="text-text-primary">{d.name}</strong>
                <span className="font-mono text-xs text-text-tertiary">{d.id}</span>
                <span className="badge badge-info">
                  {d.format} → type: {d.axolotlType}
                </span>
                {d.rewrite?.enabled && <span className="badge badge-secondary">AI rewrite</span>}
              </div>
              <p className="text-sm text-text-secondary">
                {d.counts.train} train · {d.counts.val} validation · ~{d.tokens.estimate.toLocaleString()} tokens ·{' '}
                {d.counts.dropped.secret || 0} dropped for secrets · {new Date(d.createdAt).toLocaleString()}
              </p>
              <div className="flex flex-wrap gap-2">
                {['train.jsonl', 'val.jsonl', 'manifest.json'].map(file => (
                  <button
                    key={file}
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => download(api, d.id, file, d.name)}
                    data-testid={`finetune-download-${d.id}-${file}`}
                  >
                    <Download className="w-4 h-4" /> {file}
                    {d.files[file] && ` (${formatBytes(d.files[file].bytes, BYTES_FORMAT)})`}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => remove(d)}
                  data-testid={`finetune-delete-${d.id}`}
                >
                  <Trash2 className="w-4 h-4" /> Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
};

export default function DatasetsTab({ datasets, refreshDatasets }) {
  const { request } = usePluginApi();
  const [sources, setSources] = useState(null);
  const [options, setOptions] = useState(DEFAULT_OPTIONS);
  const [exclude, setExclude] = useState(() => new Set());
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [rewrite, setRewrite] = useState(false);

  useEffect(() => {
    request('/sources').then(data => {
      if (data) setSources(data);
    });
  }, [request]);

  const update = (group, patch) => setOptions(prev => ({ ...prev, [group]: { ...prev[group], ...patch } }));

  const runPreview = useCallback(
    async nextExclude => {
      setBusy(true);
      const data = await request('/preview', { method: 'POST', body: toSpec(options, nextExclude) });
      setBusy(false);
      if (data) setPreview(data);
    },
    [request, options]
  );

  const toggleItem = id => {
    const next = new Set(exclude);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExclude(next);
    runPreview(next);
  };

  const exportDataset = async () => {
    setBusy(true);
    const data = await request('/datasets', {
      method: 'POST',
      body: { ...toSpec(options, exclude), name: name.trim() || undefined, rewrite },
    });
    setBusy(false);
    if (!data) return;
    toast.success(`Exported ${data.dataset.counts.train + data.dataset.counts.val} items as ${data.dataset.name}`);
    refreshDatasets();
  };

  if (!sources) return null;

  return (
    <div className="space-y-6" data-testid="finetune-datasets-tab">
      <SourcesCard sources={sources} options={options} update={update} />
      <CurationCard options={options} update={update} setOptions={setOptions} />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => runPreview(exclude)}
          data-testid="finetune-preview-button"
        >
          {busy ? 'Working…' : 'Preview'}
        </button>
      </div>
      {preview && <PreviewCard preview={preview} exclude={exclude} onToggle={toggleItem} />}
      {preview && (
        <Section icon={Download} title="Export" testId="finetune-export-card">
          <p className="text-sm text-text-secondary">
            Every item is checked for secrets again on export. Files go to the plugin data directory with a manifest of
            counts, sources, filters and checksums.
          </p>
          <label className="block">
            <span className="form-label">Name</span>
            <input
              className="form-input w-full"
              maxLength={80}
              placeholder="Dataset"
              value={name}
              onChange={e => setName(e.target.value)}
              data-testid="finetune-export-name"
            />
          </label>
          <div className="space-y-1">
            <ToggleSwitch
              enabled={rewrite}
              onChange={setRewrite}
              label="Rewrite memory items with AI"
              testId="finetune-rewrite-toggle"
            />
            <p className="text-xs text-text-tertiary">
              Off: memories become a fixed question and the memory as the answer. On: your AI provider writes a
              natural question and answer for each memory (one call each, at most 500), checked for secrets again.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !preview.stats.kept}
            onClick={exportDataset}
            data-testid="finetune-export-button"
          >
            Export {preview.stats.kept} items
          </button>
        </Section>
      )}
      <DatasetList datasets={datasets} refreshDatasets={refreshDatasets} />
    </div>
  );
}
