import React, { useState } from 'react';
import { Cpu, Server, SlidersHorizontal, FileCode, KeyRound, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { CustomSelect, EmptyState, confirm } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { Section, NumberField } from './Section.jsx';

const DEFAULT_FORM = {
  baseModel: '',
  adapter: 'qlora',
  chatTemplate: 'tokenizer_default',
  loraR: 16,
  loraAlpha: 32,
  loraDropout: 0.05,
  sequenceLen: 2048,
  microBatchSize: 2,
  gradientAccumulationSteps: 4,
  numEpochs: 3,
  learningRate: 0.0002,
};

// [field, label, min, max, step]
const NUMBERS = [
  ['loraR', 'LoRA r', 1, 256, 1],
  ['loraAlpha', 'LoRA alpha', 1, 1024, 1],
  ['loraDropout', 'LoRA dropout', 0, 0.5, 0.01],
  ['sequenceLen', 'Sequence length', 128, 32768, 128],
  ['microBatchSize', 'Micro batch size', 1, 64, 1],
  ['gradientAccumulationSteps', 'Gradient accumulation', 1, 256, 1],
  ['numEpochs', 'Epochs', 1, 50, 1],
  ['learningRate', 'Learning rate', 0.000001, 0.01, 0.00001],
];

const TEMPLATES = ['tokenizer_default', 'chatml', 'llama3', 'mistral_v1', 'gemma', 'qwen_25', 'phi_3'];

const Fact = ({ label, value, ok }) => (
  <li className="flex justify-between gap-3">
    <span className="text-text-secondary">{label}</span>
    <span className={ok === false ? 'text-text-tertiary' : 'text-text-primary'}>{value}</span>
  </li>
);

const EnvironmentCard = ({ environment, refreshStatus }) => {
  const { request } = usePluginApi();
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    await request('/environment/refresh', { method: 'POST' });
    await refreshStatus();
    setBusy(false);
  };
  const { python, torch, axolotl, accelerate, ssh, ollama, local } = environment;
  return (
    <Section
      icon={Cpu}
      title="This machine"
      testId="finetune-environment-card"
      actions={
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy}
          onClick={refresh}
          data-testid="finetune-environment-refresh"
        >
          <RefreshCw className="w-4 h-4" /> {busy ? 'Checking…' : 'Check again'}
        </button>
      }
    >
      {local.fake ? (
        <p className="text-sm text-text-secondary">The test trainer is on; Python and CUDA were not probed.</p>
      ) : (
        <ul className="text-sm space-y-1" data-testid="finetune-environment-facts">
          <Fact label="Python" value={python.version || 'not found'} ok={python.found} />
          <Fact label="PyTorch" value={torch.version || 'not installed'} ok={Boolean(torch.version)} />
          <Fact
            label="CUDA"
            value={torch.cuda ? `${torch.cudaVersion || 'yes'} · ${torch.devices.join(', ')}` : 'no CUDA GPU'}
            ok={torch.cuda}
          />
          <Fact
            label="Axolotl"
            value={axolotl.cli ? `axolotl command${axolotl.version ? ` ${axolotl.version}` : ''}` : axolotl.version || 'not installed'}
            ok={axolotl.cli || Boolean(axolotl.version)}
          />
          <Fact label="Accelerate" value={accelerate.version || (accelerate.cli ? 'installed' : 'not installed')} ok={Boolean(accelerate.version || accelerate.cli)} />
        </ul>
      )}
      <ul className="text-sm space-y-1">
        <Fact label="ssh and scp" value={ssh.available ? 'available' : 'not available'} ok={ssh.available} />
        <Fact label="ollama command" value={ollama.cli ? 'installed' : 'not installed'} ok={ollama.cli} />
      </ul>
      {!local.ready && (
        <p className="text-sm text-text-secondary" data-testid="finetune-export-only">
          {local.reason}
        </p>
      )}
    </Section>
  );
};

const RunnerCard = ({ status, refreshStatus }) => {
  const { request } = usePluginApi();
  const [ssh, setSsh] = useState(status.settings.ssh);
  const [url, setUrl] = useState(status.settings.http.url);
  const [token, setToken] = useState('');
  const hostOptions = [{ value: '', label: 'None' }, ...status.sshHosts.map(h => ({ value: h, label: h }))];

  const save = async () => {
    const data = await request('/settings', { method: 'PUT', body: { ssh, http: { url } } });
    if (!data) return;
    toast.success('Runner settings saved');
    refreshStatus();
  };

  const saveToken = async () => {
    if (await request('/runner-token', { method: 'PUT', body: { token } })) {
      toast.success('Runner token saved');
      setToken('');
      refreshStatus();
    }
  };

  const deleteToken = async () => {
    const yes = await confirm({ title: 'Delete the runner token?', confirmLabel: 'Delete token', danger: true });
    if (yes && (await request('/runner-token', { method: 'DELETE' }))) {
      toast.success('Runner token deleted');
      refreshStatus();
    }
  };

  return (
    <Section icon={Server} title="Remote runners" testId="finetune-runner-card">
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <span className="form-label">ssh host (a Host alias from ~/.ssh/config)</span>
          <CustomSelect
            options={hostOptions}
            value={ssh.host}
            onChange={host => setSsh(prev => ({ ...prev, host }))}
            label="ssh host"
            disabled={!status.environment.ssh.available}
            testId="finetune-ssh-host"
          />
        </div>
        <label className="block">
          <span className="form-label">Remote directory (relative to the remote home)</span>
          <input
            className="form-input w-full font-mono"
            value={ssh.remoteDir}
            onChange={e => setSsh(prev => ({ ...prev, remoteDir: e.target.value.trim() }))}
            data-testid="finetune-ssh-dir"
          />
        </label>
        <label className="block md:col-span-2">
          <span className="form-label">HTTP runner URL (https, or http to localhost)</span>
          <input
            className="form-input w-full font-mono"
            placeholder="https://runner.example/api"
            value={url}
            onChange={e => setUrl(e.target.value.trim())}
            data-testid="finetune-http-url"
          />
        </label>
      </div>
      <button type="button" className="btn btn-primary" onClick={save} data-testid="finetune-runner-save">
        Save runners
      </button>
      <div className="space-y-2">
        <p className="text-sm text-text-secondary flex items-center gap-2">
          <KeyRound className="w-4 h-4" /> HTTP runner token: <strong>{status.tokenSet ? 'set' : 'not set'}</strong>{' '}
          (stored encrypted as void-plugin-finetune/RUNNER_TOKEN, never shown)
        </p>
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="password"
            className="form-input flex-1 font-mono"
            autoComplete="new-password"
            placeholder={status.tokenSet ? 'New token (replaces the stored one)' : 'Bearer token'}
            value={token}
            onChange={e => setToken(e.target.value.trim())}
            data-testid="finetune-token-input"
          />
          <button type="button" className="btn btn-primary" disabled={!token} onClick={saveToken} data-testid="finetune-token-save">
            Save token
          </button>
          {status.tokenSet && (
            <button type="button" className="btn btn-danger" onClick={deleteToken} data-testid="finetune-token-delete">
              Delete
            </button>
          )}
        </div>
      </div>
    </Section>
  );
};

const targetOptions = status => {
  const { environment, settings, tokenSet } = status;
  return [
    {
      value: 'local',
      label: 'This machine',
      description: environment.local.ready ? 'Axolotl on the local GPU' : 'Unavailable here',
      disabled: !environment.local.ready,
    },
    {
      value: 'ssh',
      label: 'ssh host',
      description: settings.ssh.host ? settings.ssh.host : 'Choose a host under Remote runners',
      disabled: !environment.ssh.available || !settings.ssh.host,
    },
    {
      value: 'http',
      label: 'HTTP runner',
      description: settings.http.url || 'Set a URL and token under Remote runners',
      disabled: !settings.http.url || !tokenSet,
    },
  ];
};

export default function TrainingTab({ status, datasets, refreshStatus, onLaunched }) {
  const { request } = usePluginApi();
  const options = targetOptions(status);
  const [picked, setDatasetId] = useState('');
  const datasetId = picked || datasets[0]?.id || '';
  const [target, setTarget] = useState(options.find(o => !o.disabled)?.value || 'local');
  const [form, setForm] = useState(DEFAULT_FORM);
  const [yaml, setYaml] = useState('');
  const [busy, setBusy] = useState(false);
  const dataset = datasets.find(d => d.id === datasetId);
  const targetReady = !options.find(o => o.value === target)?.disabled;
  const set = (field, value) => setForm(prev => ({ ...prev, [field]: value }));

  const showYaml = async () => {
    const data = await request('/config/preview', { method: 'POST', body: { datasetId, target, form } });
    if (data) setYaml(data.yaml);
  };

  const launch = async () => {
    setBusy(true);
    const data = await request('/jobs', { method: 'POST', body: { datasetId, target, form } });
    setBusy(false);
    if (!data) return;
    toast.success(`Job ${data.job.id} queued`);
    onLaunched();
  };

  return (
    <div className="space-y-6" data-testid="finetune-training-tab">
      <EnvironmentCard environment={status.environment} refreshStatus={refreshStatus} />
      <RunnerCard status={status} refreshStatus={refreshStatus} />
      <Section icon={SlidersHorizontal} title="Training run" testId="finetune-training-card">
        {datasets.length === 0 ? (
          <EmptyState compact icon={FileCode} title="No datasets" hint="Export a dataset on the Datasets tab first." />
        ) : (
          <>
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <span className="form-label">Dataset</span>
                <CustomSelect
                  options={datasets.map(d => ({ value: d.id, label: d.name, description: `${d.format} · ${d.counts.train} train · ${d.counts.val} validation` }))}
                  value={datasetId}
                  onChange={setDatasetId}
                  label="Dataset"
                  testId="finetune-dataset-select"
                />
              </div>
              <div>
                <span className="form-label">Run on</span>
                <CustomSelect options={options} value={target} onChange={setTarget} label="Target" testId="finetune-target-select" />
              </div>
              <label className="block md:col-span-2">
                <span className="form-label">Base model (Hugging Face id)</span>
                <input
                  className="form-input w-full font-mono"
                  placeholder="NousResearch/Llama-3.2-1B"
                  value={form.baseModel}
                  onChange={e => set('baseModel', e.target.value.trim())}
                  data-testid="finetune-base-model"
                />
              </label>
              <div>
                <span className="form-label">Adapter</span>
                <CustomSelect
                  options={[
                    { value: 'qlora', label: 'QLoRA (4-bit base)' },
                    { value: 'lora', label: 'LoRA' },
                  ]}
                  value={form.adapter}
                  onChange={v => set('adapter', v)}
                  label="Adapter"
                  testId="finetune-adapter-select"
                />
              </div>
              {dataset?.format !== 'alpaca' && (
                <div>
                  <span className="form-label">Chat template</span>
                  <CustomSelect
                    options={TEMPLATES.map(t => ({ value: t, label: t }))}
                    value={form.chatTemplate}
                    onChange={v => set('chatTemplate', v)}
                    label="Chat template"
                    testId="finetune-template-select"
                  />
                </div>
              )}
              {NUMBERS.map(([field, label, min, max, step]) => (
                <NumberField
                  key={field}
                  label={`${label} (${min}–${max})`}
                  value={form[field]}
                  min={min}
                  max={max}
                  step={step}
                  onChange={v => set(field, v)}
                  testId={`finetune-field-${field}`}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={!datasetId || !form.baseModel}
                onClick={showYaml}
                data-testid="finetune-show-yaml"
              >
                <FileCode className="w-4 h-4" /> Show YAML
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !datasetId || !form.baseModel || !targetReady}
                onClick={launch}
                data-testid="finetune-launch"
              >
                Launch training
              </button>
            </div>
            {!targetReady && (
              <p className="text-sm text-text-tertiary">
                This target is not available. You can still show the YAML and train with the exported files yourself.
              </p>
            )}
            {yaml && (
              <pre
                className="p-3 rounded-lg bg-surface-raised text-xs font-mono overflow-x-auto text-text-primary"
                data-testid="finetune-yaml"
              >
                {yaml}
              </pre>
            )}
          </>
        )}
      </Section>
    </div>
  );
}
