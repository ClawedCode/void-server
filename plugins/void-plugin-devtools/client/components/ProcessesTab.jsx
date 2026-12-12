import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { RefreshCw, Search, Skull, XCircle } from 'lucide-react';
import { EmptyState, LoadError, Spinner, confirm } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import { ROLE_LABELS, filterProcesses } from '../lib/devtools.js';

const REFRESH_MS = 10_000;
const MAX_SHOWN = 200;

const CommandLine = ({ text }) => (
  <pre className="mt-2 max-h-40 overflow-auto rounded border border-border bg-background p-2 text-xs font-mono whitespace-pre-wrap break-all text-text-primary">
    {text}
  </pre>
);

function ProcessRow({ proc, stubborn, onKill }) {
  return (
    <li
      className="rounded-lg border border-border p-3 space-y-1 min-w-0"
      data-testid={`devtools-process-${proc.pid}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-text-primary break-all">{proc.name}</span>
        <span className="text-xs font-mono text-text-secondary">pid {proc.pid}</span>
        {proc.role && <span className="badge badge-info">{ROLE_LABELS[proc.role]}</span>}
        <span className="text-xs text-text-tertiary">
          cpu {proc.cpu}% · mem {proc.mem}% · {proc.elapsed}
        </span>
        <span className="flex-1" />
        {proc.protected ? (
          <span className="text-xs text-text-tertiary" title={proc.protectedReason}>
            protected
          </span>
        ) : (
          <div className="flex gap-2">
            <button
              type="button"
              className="btn inline-flex items-center gap-1 btn-sm btn-secondary"
              onClick={() => onKill(proc, 'SIGTERM')}
              data-testid={`devtools-kill-${proc.pid}`}
            >
              <XCircle className="w-4 h-4" aria-hidden="true" /> Stop
            </button>
            {stubborn && (
              <button
                type="button"
                className="btn inline-flex items-center gap-1 btn-sm btn-danger"
                onClick={() => onKill(proc, 'SIGKILL')}
                data-testid={`devtools-force-kill-${proc.pid}`}
              >
                <Skull className="w-4 h-4" aria-hidden="true" /> Force kill
              </button>
            )}
          </div>
        )}
      </div>
      <p className="text-xs font-mono text-text-secondary break-all">
        {proc.command}
        {proc.commandTruncated && '…'}
      </p>
    </li>
  );
}

export default function ProcessesTab() {
  const { json, request } = usePluginApi();
  const [query, setQuery] = useState('');
  const [stubborn, setStubborn] = useState(() => new Set());
  const { data, error, loading, refetch } = useVisibleRefetch(
    signal => json('/processes', { signal }),
    { intervalMs: REFRESH_MS }
  );

  const kill = async (proc, signal) => {
    const force = signal === 'SIGKILL';
    const ok = await confirm({
      title: force ? `Force kill ${proc.name} (pid ${proc.pid})?` : `Stop ${proc.name} (pid ${proc.pid})?`,
      body: (
        <div className="text-sm space-y-1">
          <p>
            {force
              ? 'Sends SIGKILL: the process ends at once, without cleaning up.'
              : 'Sends SIGTERM, asking the process to exit.'}
          </p>
          <CommandLine text={proc.command} />
        </div>
      ),
      confirmLabel: force ? 'Send SIGKILL' : 'Send SIGTERM',
      danger: true,
    });
    if (!ok) return;
    const result = await request(`/processes/${proc.pid}/kill`, {
      method: 'POST',
      body: { signal, expectedCommand: proc.command },
      failure: 'Kill failed',
    });
    if (!result) return;
    setStubborn(prev => {
      const next = new Set(prev);
      if (result.alive) next.add(proc.pid);
      else next.delete(proc.pid);
      return next;
    });
    if (result.alive) toast(`${proc.name} is still running; you can force kill it`);
    else toast.success(`${proc.name} (pid ${proc.pid}) ended`);
    refetch();
  };

  if (error && !data) return <LoadError title="Could not list processes" error={error} onRetry={refetch} />;
  if (loading && !data) return <Spinner center label="Loading processes" />;

  const matching = filterProcesses(data.processes, query);
  const shown = matching.slice(0, MAX_SHOWN);
  return (
    <div className="space-y-3">
      {data.self.root && (
        <div className="banner-warning rounded-lg p-3 text-sm" role="status">
          void-server runs as root, so killing processes is disabled.
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative flex-1 min-w-[12rem]">
          <span className="sr-only">Filter processes</span>
          <Search className="w-4 h-4 absolute left-2 top-1/2 -translate-y-1/2 text-text-tertiary" />
          <input
            className="form-input w-full pl-8"
            placeholder="Filter by name, pid or command"
            value={query}
            onChange={e => setQuery(e.target.value)}
            data-testid="devtools-process-filter"
          />
        </label>
        <button type="button" className="btn inline-flex items-center gap-1 btn-sm btn-secondary" onClick={refetch}>
          <RefreshCw className="w-4 h-4" aria-hidden="true" /> Refresh
        </button>
      </div>
      <p className="text-xs text-text-tertiary">
        {matching.length} of {data.processes.length} processes owned by the server&apos;s user
        {matching.length > shown.length && ` (showing ${shown.length}; filter to narrow)`}. The server, its PM2 daemon
        and the process that started it are protected.
      </p>
      {shown.length ? (
        <ul className="space-y-2">
          {shown.map(proc => (
            <ProcessRow key={proc.pid} proc={proc} stubborn={stubborn.has(proc.pid)} onKill={kill} />
          ))}
        </ul>
      ) : (
        <EmptyState compact title="No matching processes" />
      )}
    </div>
  );
}
