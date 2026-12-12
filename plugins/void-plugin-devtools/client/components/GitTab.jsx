import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { ArrowDown, ArrowUp, GitBranch, GitCommit, Minus, Plus, RefreshCw } from 'lucide-react';
import { DiffViewer, EmptyState, LoadError, Spinner, confirm } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import { fileState, stageablePaths, unstageablePaths } from '../lib/devtools.js';

const REFRESH_MS = 15_000;

function BranchLine({ status }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="devtools-git-branch">
      <GitBranch className="w-4 h-4 text-text-secondary" />
      <span className="font-mono text-text-primary break-all">
        {status.detached ? 'detached HEAD' : status.branch}
      </span>
      {status.upstream ? (
        <>
          <span className="text-text-tertiary break-all">tracking {status.upstream}</span>
          <span className="badge badge-secondary inline-flex items-center gap-1" title="Commits on this branch that the upstream does not have">
            <ArrowUp className="w-3 h-3" aria-hidden="true" /> {status.ahead ?? 0} ahead
          </span>
          <span className="badge badge-secondary inline-flex items-center gap-1" title="Commits on the upstream that this branch does not have">
            <ArrowDown className="w-3 h-3" aria-hidden="true" /> {status.behind ?? 0} behind
          </span>
        </>
      ) : (
        <span className="text-text-tertiary">no upstream</span>
      )}
      <span className="text-xs text-text-tertiary">(as of the last fetch; nothing here fetches or pushes)</span>
    </div>
  );
}

function FileRow({ file, selected, onSelect, onStage, onUnstage }) {
  return (
    <li
      className={`flex flex-wrap items-center gap-2 rounded border p-2 min-w-0 ${
        selected ? 'border-primary' : 'border-border'
      }`}
    >
      <button
        type="button"
        className="flex-1 min-w-0 text-left text-sm font-mono text-text-primary break-all hover:text-primary"
        onClick={onSelect}
        aria-pressed={selected}
        data-testid={`devtools-git-file-${file.path}`}
      >
        {file.origPath && <span className="text-text-tertiary">{file.origPath} → </span>}
        {file.path}
      </button>
      <span className="badge badge-secondary">{fileState(file)}</span>
      {file.staged && <span className="badge badge-success">staged</span>}
      {file.unstaged && (
        <button type="button" className="btn inline-flex items-center gap-1 btn-sm btn-secondary" onClick={onStage} aria-label={`Stage ${file.path}`}>
          <Plus className="w-4 h-4" aria-hidden="true" /> Stage
        </button>
      )}
      {file.staged && (
        <button type="button" className="btn inline-flex items-center gap-1 btn-sm btn-secondary" onClick={onUnstage} aria-label={`Unstage ${file.path}`}>
          <Minus className="w-4 h-4" aria-hidden="true" /> Unstage
        </button>
      )}
    </li>
  );
}

function DiffPanel({ file }) {
  const { request } = usePluginApi();
  const [staged, setStaged] = useState(!file.unstaged);
  const [diff, setDiff] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    setDiff(null);
    const query = new URLSearchParams({ path: file.path, staged: staged ? '1' : '0' });
    request(`/git/diff?${query}`, { signal: controller.signal, failure: 'Could not load the diff' }).then(
      body => body && setDiff(body.diff)
    );
    return () => controller.abort();
  }, [request, file.path, staged]);

  return (
    <div className="card space-y-2 min-w-0" data-testid="devtools-git-diff">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-text-primary break-all flex-1 min-w-0">{file.path}</h3>
        {file.staged && file.unstaged && (
          <div className="flex gap-1" role="group" aria-label="Which changes">
            <button
              type="button"
              className={`btn btn-sm ${staged ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setStaged(true)}
            >
              Staged
            </button>
            <button
              type="button"
              className={`btn btn-sm ${staged ? 'btn-secondary' : 'btn-primary'}`}
              onClick={() => setStaged(false)}
            >
              Unstaged
            </button>
          </div>
        )}
      </div>
      {!diff ? (
        <Spinner label="Loading diff" />
      ) : (
        <>
          <div className="max-h-[60vh] overflow-auto rounded border border-border bg-background">
            <DiffViewer lines={diff.lines} label={`Changes in ${file.path}`} testId="devtools-diff-viewer" />
          </div>
          {diff.truncated && <p className="text-xs text-warning">The diff is too large and was cut short.</p>}
        </>
      )}
    </div>
  );
}

export default function GitTab() {
  const { json, request } = usePluginApi();
  const [selected, setSelected] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const { data, error, loading, refetch } = useVisibleRefetch(
    signal => json('/git/status', { signal }),
    { intervalMs: REFRESH_MS }
  );

  const act = async (route, paths, failure) => {
    setBusy(true);
    const ok = await request(route, { method: 'POST', body: { paths }, failure });
    setBusy(false);
    refetch();
    return ok;
  };

  if (error && !data) return <LoadError title="Could not read git status" error={error} onRetry={refetch} />;
  if (loading && !data) return <Spinner center label="Loading git status" />;

  const { status } = data;
  const files = status.files;
  const stagedCount = files.filter(f => f.staged).length;
  const selectedFile = files.find(f => f.path === selected);

  const commit = async () => {
    const firstLine = message.trim().split('\n')[0];
    const ok = await confirm({
      title: `Commit ${stagedCount} staged file${stagedCount === 1 ? '' : 's'}?`,
      body: (
        <div className="text-sm space-y-2">
          <p>
            On <span className="font-mono">{status.branch || 'detached HEAD'}</span>, as the configured git
            identity. The repository&apos;s hooks run; nothing is pushed.
          </p>
          <p className="font-mono break-all text-text-primary">{firstLine}</p>
        </div>
      ),
      confirmLabel: 'Commit',
    });
    if (!ok) return;
    setBusy(true);
    const result = await request('/git/commit', { method: 'POST', body: { message }, failure: 'Commit failed' });
    setBusy(false);
    if (result) {
      toast.success(`Committed ${result.sha.slice(0, 7)}`);
      setMessage('');
      setSelected(null);
    }
    refetch();
  };

  return (
    <div className="space-y-4 min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex-1 min-w-0">
          <BranchLine status={status} />
        </div>
        <button type="button" className="btn inline-flex items-center gap-1 btn-sm btn-secondary" onClick={refetch}>
          <RefreshCw className="w-4 h-4" aria-hidden="true" /> Refresh
        </button>
      </div>

      {files.length ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn inline-flex items-center gap-1 btn-sm btn-secondary"
              disabled={busy || !stageablePaths(files).length}
              onClick={() => act('/git/stage', stageablePaths(files), 'Stage failed')}
            >
              <Plus className="w-4 h-4" aria-hidden="true" /> Stage all
            </button>
            <button
              type="button"
              className="btn inline-flex items-center gap-1 btn-sm btn-secondary"
              disabled={busy || !unstageablePaths(files).length}
              onClick={() => act('/git/unstage', unstageablePaths(files), 'Unstage failed')}
            >
              <Minus className="w-4 h-4" aria-hidden="true" /> Unstage all
            </button>
          </div>
          <ul className="space-y-1">
            {files.map(file => (
              <FileRow
                key={file.path}
                file={file}
                selected={file.path === selected}
                onSelect={() => setSelected(file.path === selected ? null : file.path)}
                onStage={() => act('/git/stage', [file.path], 'Stage failed')}
                onUnstage={() => act('/git/unstage', [file.path], 'Unstage failed')}
              />
            ))}
          </ul>
        </div>
      ) : (
        <EmptyState compact title="Working tree clean" hint="There is nothing to stage or commit." />
      )}

      {selectedFile && <DiffPanel key={selectedFile.path} file={selectedFile} />}

      <div className="card space-y-2">
        <label className="form-label" htmlFor="devtools-commit-message">
          Commit message
        </label>
        <textarea
          id="devtools-commit-message"
          className="form-input w-full font-mono text-sm"
          rows={4}
          maxLength={10000}
          value={message}
          onChange={e => setMessage(e.target.value)}
          placeholder="Summary line, a blank line, then details"
          data-testid="devtools-commit-message"
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn inline-flex items-center gap-1 btn-primary"
            disabled={busy || !stagedCount || !message.trim()}
            onClick={commit}
            data-testid="devtools-commit"
          >
            <GitCommit className="w-4 h-4" aria-hidden="true" /> Commit {stagedCount} staged
          </button>
          <span className="text-xs text-text-tertiary">
            No amend, no push, no branch switching; hooks always run.
          </span>
        </div>
      </div>
    </div>
  );
}
