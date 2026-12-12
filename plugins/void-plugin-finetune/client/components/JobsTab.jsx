import React, { useState } from 'react';
import { ListTodo, ScrollText, Box, Ban, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import { EmptyState, confirm } from '@void/components/ui';
import { ACTIVE_STATES, jobBadge, progressView, displayCommand } from '../lib/view.js';
import { usePluginApi } from '@void/contexts/PluginContext';
import { Section } from './Section.jsx';

const ProgressBar = ({ progress, testId }) => {
  const { percent, label } = progressView(progress);
  if (!label) return null;
  return (
    <div className="space-y-1" data-testid={testId}>
      {percent !== null && (
        <div
          className="h-2 rounded-full bg-surface-raised overflow-hidden"
          role="progressbar"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className="h-full bg-primary" style={{ width: `${percent}%` }} />
        </div>
      )}
      <p className="text-xs text-text-secondary">{label}</p>
    </div>
  );
};

const OllamaForm = ({ job, onRegistered, ollamaCli }) => {
  const { request } = usePluginApi();
  const [name, setName] = useState('');
  const [from, setFrom] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  const register = async e => {
    e.preventDefault();
    setBusy(true);
    const data = await request(`/jobs/${job.id}/ollama`, { method: 'POST', body: { name, from } });
    setBusy(false);
    if (!data) return;
    setResult(data.result);
    if (data.result.created) {
      toast.success(`Created ${name} in Ollama`);
      onRegistered();
    } else {
      toast(data.result.reason);
    }
  };

  return (
    <form onSubmit={register} className="space-y-2" data-testid="finetune-ollama-form">
      <p className="text-sm text-text-secondary">
        Register the adapter with Ollama: a Modelfile with <span className="font-mono">FROM</span> your base model as
        an Ollama model and <span className="font-mono">ADAPTER</span> this job&apos;s output. Ollama supports adapters
        for Llama, Mistral and Gemma bases.
        {!ollamaCli && ' The ollama command is not installed here, so you will get the command to run yourself.'}
      </p>
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          className="form-input flex-1 font-mono"
          placeholder="New model name, e.g. my-assistant:v1"
          value={name}
          onChange={e => setName(e.target.value.trim())}
          data-testid="finetune-ollama-name"
        />
        <input
          className="form-input flex-1 font-mono"
          placeholder="Ollama base, e.g. llama3.2:1b"
          value={from}
          onChange={e => setFrom(e.target.value.trim())}
          data-testid="finetune-ollama-from"
        />
        <button type="submit" className="btn btn-primary" disabled={busy || !name || !from} data-testid="finetune-ollama-submit">
          Register
        </button>
      </div>
      {result && !result.created && (
        <div className="p-3 rounded-lg bg-surface-raised text-sm space-y-1" data-testid="finetune-ollama-manual">
          <p>{result.reason} Run this yourself (Modelfile written):</p>
          <pre className="font-mono text-xs overflow-x-auto text-text-primary">
            {result.host ? `OLLAMA_HOST=${result.host} ` : ''}
            {displayCommand(result.command)}
          </pre>
        </div>
      )}
    </form>
  );
};

const JobDetail = ({ id, refreshList, ollamaCli }) => {
  const { request } = usePluginApi();
  const [job, setJob] = useState(null);

  const { refetch: refresh } = useVisibleRefetch(
    () =>
      request(`/jobs/${id}`).then(data => {
        if (data) setJob(data.job);
      }),
    { intervalMs: 3000, deps: [id] }
  );

  if (!job) return null;
  const active = ACTIVE_STATES.includes(job.state);

  const cancel = async () => {
    const yes = await confirm({
      title: 'Cancel this job?',
      body: 'The training process is stopped; a partial adapter may be left in the output directory.',
      confirmLabel: 'Cancel job',
      danger: true,
    });
    if (yes && (await request(`/jobs/${id}/cancel`, { method: 'POST' }))) {
      toast.success('Cancel requested');
      refresh();
      refreshList();
    }
  };

  const remove = async () => {
    const yes = await confirm({
      title: 'Delete this job?',
      body: 'Its config, log and any adapter in its output directory are deleted.',
      confirmLabel: 'Delete job',
      danger: true,
    });
    if (yes && (await request(`/jobs/${id}`, { method: 'DELETE' }))) {
      toast.success('Job deleted');
      refreshList(null);
    }
  };

  return (
    <Section
      icon={ScrollText}
      title={`Job ${job.id}`}
      testId="finetune-job-detail"
      actions={
        <div className="flex gap-2">
          {active && (
            <button type="button" className="btn btn-danger btn-sm" onClick={cancel} data-testid="finetune-job-cancel">
              <Ban className="w-4 h-4" /> Cancel
            </button>
          )}
          {!active && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={remove} data-testid="finetune-job-delete">
              <Trash2 className="w-4 h-4" /> Delete
            </button>
          )}
        </div>
      }
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className={jobBadge(job.state).className} data-testid="finetune-job-state">
          {jobBadge(job.state).label}
        </span>
        <span className="text-text-secondary">
          {job.datasetName} · {job.form.baseModel} · {job.target}
          {job.remote && ` (${job.remote.host})`}
        </span>
      </div>
      <ProgressBar progress={job.progress} testId="finetune-job-progress" />
      {job.error && <p className="text-sm text-error">{job.error}</p>}
      {job.adapterPath && (
        <p className="text-sm" data-testid="finetune-job-adapter">
          <span className="text-text-secondary">Adapter: </span>
          <span className="font-mono text-text-primary break-all">{job.adapterPath}</span>
        </p>
      )}
      {job.ollama && (
        <p className="text-sm text-success">
          Registered with Ollama as <span className="font-mono">{job.ollama.name}</span>
        </p>
      )}
      {job.state === 'succeeded' && job.target === 'local' && job.adapterPath && (
        <OllamaForm job={job} onRegistered={refresh} ollamaCli={ollamaCli} />
      )}
      <pre
        className="p-3 rounded-lg bg-surface-raised text-xs font-mono overflow-x-auto max-h-96 text-text-primary"
        data-testid="finetune-job-log"
      >
        {job.tail.length ? job.tail.join('\n') : 'No output yet.'}
      </pre>
    </Section>
  );
};

export default function JobsTab({ ollamaCli }) {
  const { request } = usePluginApi();
  const [jobs, setJobs] = useState(null);
  const [selected, setSelected] = useState(null);

  const { refetch: refresh } = useVisibleRefetch(
    () =>
      request('/jobs').then(data => {
        if (data) setJobs(data.jobs);
      }),
    { intervalMs: 3000 }
  );

  const current = selected || jobs?.[0]?.id || null;

  const refreshList = next => {
    if (next === null) setSelected(null);
    refresh();
  };

  if (!jobs) return null;

  return (
    <div className="space-y-6" data-testid="finetune-jobs-tab">
      <Section icon={ListTodo} title="Jobs" testId="finetune-job-list">
        {jobs.length === 0 ? (
          <EmptyState compact icon={Box} title="No jobs yet" hint="Launch one from the Training tab." />
        ) : (
          <ul className="divide-y divide-border">
            {jobs.map(job => (
              <li key={job.id}>
                <button
                  type="button"
                  className={`w-full text-left py-2 px-2 rounded space-y-1 ${current === job.id ? 'bg-surface-raised' : ''}`}
                  onClick={() => setSelected(job.id)}
                  data-testid={`finetune-job-${job.id}`}
                >
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className={jobBadge(job.state).className}>{jobBadge(job.state).label}</span>
                    <span className="font-mono text-text-primary">{job.id}</span>
                    <span className="text-text-secondary">
                      {job.datasetName} · {job.form.baseModel} · {job.target}
                    </span>
                  </div>
                  <ProgressBar progress={job.progress} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {current && <JobDetail key={current} id={current} refreshList={refreshList} ollamaCli={ollamaCli} />}
    </div>
  );
}
