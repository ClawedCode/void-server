import React, { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Ban, History, Play, ShieldCheck } from 'lucide-react';
import { CustomSelect, EmptyState, Spinner } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import { openEventStream } from '@void/utils/sse';
import { SESSION_BADGES } from '../lib/devtools.js';

const TIMEOUTS = [5, 10, 30, 60].map(m => ({ value: m, label: `${m} minutes` }));
const MAX_PROMPT = 20000;

// The output of one session: the stored text, then live chunks while it runs
function useSessionStream(id) {
  const { url } = usePluginApi();
  const [view, setView] = useState(null);

  useEffect(() => {
    if (!id) return undefined;
    setView(null);
    let ended = false;
    const close = openEventStream(url(`/agent/sessions/${id}/stream`), {
      onMessage: data => {
        const event = JSON.parse(data);
        if (event.type === 'snapshot') setView({ session: event.session, output: event.session.output || '' });
        if (event.type === 'output') setView(v => v && { ...v, output: v.output + event.text });
        if (event.type === 'end') {
          ended = true;
          setView(v => v && { ...v, session: { ...v.session, ...event.session } });
        }
      },
      onError: err => {
        if (!ended) toast.error(`Lost the session stream: ${err.message}`);
      },
    });
    return close;
  }, [id, url]);

  return view;
}

function SessionView({ view, onCancel }) {
  const preRef = useRef(null);
  const running = view.session.status === 'running';
  useEffect(() => {
    if (running && preRef.current) preRef.current.scrollTop = preRef.current.scrollHeight;
  }, [view.output, running]);
  const { session } = view;
  return (
    <div className="card space-y-2 min-w-0" data-testid="devtools-agent-session">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`badge ${SESSION_BADGES[session.status] || 'badge-secondary'}`} data-testid="devtools-agent-status">
          {session.status}
        </span>
        <span className="text-sm text-text-primary">{session.presetName}</span>
        <span className="text-xs text-text-tertiary">{session.harnessLabel}</span>
        {session.exitCode !== null && session.exitCode !== undefined && (
          <span className="text-xs font-mono text-text-secondary">exit {session.exitCode}</span>
        )}
        <span className="flex-1" />
        {running && (
          <button type="button" className="btn inline-flex items-center gap-1 btn-sm btn-danger" onClick={() => onCancel(session.id)} data-testid="devtools-agent-cancel">
            <Ban className="w-4 h-4" aria-hidden="true" /> Cancel
          </button>
        )}
      </div>
      <p className="text-xs text-text-secondary whitespace-pre-wrap break-words">{session.prompt}</p>
      {session.error && <p className="text-sm text-error break-words">{session.error}</p>}
      <pre
        ref={preRef}
        className="max-h-[50vh] overflow-auto rounded border border-border bg-background p-2 text-xs font-mono whitespace-pre-wrap break-words text-text-primary"
        aria-live="polite"
        data-testid="devtools-agent-output"
      >
        {view.output || (running ? 'Waiting for output…' : 'No output.')}
      </pre>
      {session.outputTruncated && <p className="text-xs text-warning">Output past the stored limit was dropped.</p>}
    </div>
  );
}

export default function AgentTab() {
  const { request, json } = usePluginApi();
  const [presets, setPresets] = useState(null);
  const [preset, setPreset] = useState(null);
  const [prompt, setPrompt] = useState('');
  const [timeoutMinutes, setTimeoutMinutes] = useState(10);
  const [viewing, setViewing] = useState(null);
  const view = useSessionStream(viewing);
  const history = useVisibleRefetch(signal => json('/agent/sessions', { signal }), { intervalMs: 15_000 });
  const running = history.data?.running;
  const viewStatus = view?.session.status;

  useEffect(() => {
    const controller = new AbortController();
    request('/agent/presets', { signal: controller.signal, failure: 'Could not load presets' }).then(body => {
      if (!body) return;
      setPresets(body.presets);
      setPreset(current => current ?? body.presets.find(p => p.offered)?.id ?? null);
    });
    return () => controller.abort();
  }, [request]);

  // The history picks up a session that just ended
  const { refetch } = history;
  useEffect(() => {
    if (viewStatus && viewStatus !== 'running') refetch();
  }, [viewStatus, refetch]);

  const run = async () => {
    const body = await request('/agent/sessions', {
      method: 'POST',
      body: { preset, prompt, timeoutMinutes },
      failure: 'Could not start the agent',
    });
    if (!body) return;
    setViewing(body.session.id);
    refetch();
  };

  const cancel = async id => {
    if (await request(`/agent/sessions/${id}/cancel`, { method: 'POST', failure: 'Cancel failed' })) toast('Cancelling…');
  };

  if (!presets) return <Spinner center label="Loading presets" />;
  const offered = presets.filter(p => p.offered);
  const notOffered = presets.filter(p => !p.offered);

  return (
    <div className="space-y-4 min-w-0">
      <div className="banner-info rounded-lg p-3 text-sm flex gap-2" role="note">
        <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
        <span>
          A preset&apos;s CLI runs in the checkout with the same restrictions as in chat: Claude Code and OpenCode
          with their tools off, Codex in its read-only sandbox, Antigravity in plan mode. No permission-bypass
          flag is ever passed, so an agent here can read and answer but not change files. One session runs at a
          time.
        </span>
      </div>

      <div className="card space-y-3">
        {offered.length ? (
          <>
            <div className="flex flex-wrap gap-3">
              <div className="flex-1 min-w-[12rem]">
                <span className="form-label">Preset</span>
                <CustomSelect
                  label="Preset"
                  options={offered.map(p => ({ value: p.id, label: p.name, description: p.harnessLabel }))}
                  value={preset}
                  onChange={setPreset}
                />
              </div>
              <div className="w-full sm:w-40">
                <span className="form-label">Timeout</span>
                <CustomSelect label="Timeout" options={TIMEOUTS} value={timeoutMinutes} onChange={setTimeoutMinutes} />
              </div>
            </div>
            <label className="block">
              <span className="form-label">Prompt</span>
              <textarea
                className="form-input w-full font-mono text-sm"
                rows={5}
                maxLength={MAX_PROMPT}
                value={prompt}
                onChange={e => setPrompt(e.target.value)}
                placeholder="Ask about the code in this checkout"
                data-testid="devtools-agent-prompt"
              />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn inline-flex items-center gap-1 btn-primary"
                disabled={!preset || !prompt.trim() || Boolean(running)}
                onClick={run}
                data-testid="devtools-agent-run"
              >
                <Play className="w-4 h-4" aria-hidden="true" /> Run
              </button>
              {running && (
                <span className="text-xs text-text-tertiary">A session is running; cancel it or wait for it to end.</span>
              )}
            </div>
          </>
        ) : (
          <EmptyState
            compact
            title="No CLI preset to run"
            hint="Add a preset with a CLI harness (Claude Code, Codex, OpenCode or Antigravity) in Settings › AI."
          />
        )}
        {notOffered.length > 0 && (
          <details className="text-sm" data-testid="devtools-agent-not-offered">
            <summary className="cursor-pointer text-text-secondary">
              {notOffered.length} preset{notOffered.length === 1 ? '' : 's'} not offered here
            </summary>
            <ul className="mt-2 space-y-1">
              {notOffered.map(p => (
                <li key={p.id} className="text-text-secondary break-words">
                  <span className="text-text-primary">{p.name}</span> ({p.harnessLabel}): {p.reason}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {view && <SessionView view={view} onCancel={cancel} />}

      <div className="space-y-2">
        <h3 className="flex items-center gap-2 font-semibold text-text-primary">
          <History className="w-4 h-4" aria-hidden="true" /> History
        </h3>
        {history.data?.sessions?.length ? (
          <ul className="space-y-1">
            {history.data.sessions.map(s => (
              <li key={s.id}>
                <button
                  type="button"
                  className={`w-full text-left rounded border p-2 min-w-0 ${s.id === viewing ? 'border-primary' : 'border-border'}`}
                  onClick={() => setViewing(s.id)}
                  data-testid={`devtools-agent-history-${s.id}`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`badge ${SESSION_BADGES[s.status] || 'badge-secondary'}`}>{s.status}</span>
                    <span className="text-xs text-text-secondary">{s.presetName}</span>
                    <span className="text-xs text-text-tertiary">{new Date(s.startedAt).toLocaleString()}</span>
                  </div>
                  <p className="text-sm text-text-primary truncate">{s.prompt}</p>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-text-tertiary">No sessions yet.</p>
        )}
      </div>
    </div>
  );
}
