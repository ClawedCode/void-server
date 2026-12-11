import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  Clapperboard,
  Plus,
  Copy,
  Trash2,
  Play,
  Save,
  X,
  MonitorPlay,
  SlidersHorizontal,
  Repeat,
} from 'lucide-react';
import { apiJson } from '../../utils/api';
import { useWebSocket } from '../../contexts/WebSocketContext';

const NEW_SCENARIO = {
  id: 'my-walkthrough',
  name: 'My walkthrough',
  description: '',
  target: { route: '/', frames: 1 },
  boot: { lines: ['> VOID WALKTHROUGH', '> Loading scenario...', '> READY'] },
  phases: [
    {
      name: 'Phase 1',
      description: '',
      steps: [{ description: 'Wait for the page', wait: { event: 'ready' }, timeout: 5000 }],
    },
  ],
};

const STATUS_BADGE = {
  created: 'badge-secondary',
  booting: 'badge-info',
  running: 'badge-success',
  paused: 'badge-warning',
  completed: 'badge-green',
  failed: 'badge-danger',
  stopped: 'badge-secondary',
};

const WalkthroughsPage = () => {
  const navigate = useNavigate();
  const { socket } = useWebSocket();
  const [scenarios, setScenarios] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [editor, setEditor] = useState(null); // { existingId, source, text }
  const [saveError, setSaveError] = useState(null);
  const [duplicating, setDuplicating] = useState(null); // { id, newId }
  const [loop, setLoop] = useState(false);
  const [loopPauseSec, setLoopPauseSec] = useState(10);

  const loadScenarios = useCallback(
    () =>
      apiJson('/api/walkthroughs/scenarios')
        .then(data => setScenarios(data.scenarios))
        .catch(err => toast.error(err.message)),
    []
  );
  const loadSessions = useCallback(
    () =>
      apiJson('/api/walkthroughs/sessions')
        .then(data => setSessions(data.sessions))
        .catch(err => toast.error(err.message)),
    []
  );

  useEffect(() => {
    loadScenarios();
    loadSessions();
  }, [loadScenarios, loadSessions]);

  useEffect(() => {
    if (!socket) return undefined;
    const onSession = payload => {
      if (!payload?.id) return;
      setSessions(prev => {
        if (payload.deleted) return prev.filter(s => s.id !== payload.id);
        return prev.some(s => s.id === payload.id)
          ? prev.map(s => (s.id === payload.id ? payload : s))
          : [payload, ...prev];
      });
    };
    socket.on('walkthrough:session', onSession);
    return () => socket.off('walkthrough:session', onSession);
  }, [socket]);

  const openEditor = scenario => {
    const { source, ...rest } = scenario;
    setSaveError(null);
    setEditor({ existingId: scenario.id, source, text: JSON.stringify(rest, null, 2) });
  };

  const openNew = () => {
    setSaveError(null);
    setEditor({ existingId: null, source: 'user', text: JSON.stringify(NEW_SCENARIO, null, 2) });
  };

  const save = async () => {
    let parsed;
    try {
      parsed = JSON.parse(editor.text);
    } catch (err) {
      setSaveError(`Invalid JSON: ${err.message}`);
      return;
    }
    const url = editor.existingId
      ? `/api/walkthroughs/scenarios/${editor.existingId}`
      : '/api/walkthroughs/scenarios';
    const result = await apiJson(url, {
      method: editor.existingId ? 'PUT' : 'POST',
      body: parsed,
    }).catch(err => ({ error: err.message }));
    if (result.error) {
      setSaveError(result.error);
      return;
    }
    toast.success('Scenario saved');
    setEditor(null);
    loadScenarios();
  };

  const remove = async scenario => {
    const result = await apiJson(`/api/walkthroughs/scenarios/${scenario.id}`, {
      method: 'DELETE',
    }).catch(err => ({ error: err.message }));
    if (result.error) return toast.error(result.error);
    toast.success('Scenario deleted');
    loadScenarios();
  };

  const duplicate = async () => {
    const result = await apiJson(`/api/walkthroughs/scenarios/${duplicating.id}/duplicate`, {
      method: 'POST',
      body: { newId: duplicating.newId },
    }).catch(err => ({ error: err.message }));
    if (result.error) return toast.error(result.error);
    toast.success('Scenario duplicated');
    setDuplicating(null);
    loadScenarios();
  };

  const startSession = async scenario => {
    const result = await apiJson('/api/walkthroughs/sessions', {
      method: 'POST',
      body: { scenarioId: scenario.id, ...(loop ? { loop: true, loopPauseSec } : {}) },
    }).catch(err => ({ error: err.message }));
    if (result.error) return toast.error(result.error);
    navigate(`/walkthroughs/${result.session.id}/admin`);
  };

  const removeSession = async session => {
    const result = await apiJson(`/api/walkthroughs/sessions/${session.id}`, {
      method: 'DELETE',
    }).catch(err => ({ error: err.message }));
    if (result.error) toast.error(result.error);
  };

  const readOnly = editor?.source !== undefined && editor.source !== 'user';

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Clapperboard className="w-7 h-7 text-[var(--color-primary)]" />
          <h1 className="text-2xl font-bold text-[var(--color-text-primary)]">Walkthroughs</h1>
        </div>
        <button className="btn btn-primary flex items-center gap-2" onClick={openNew}>
          <Plus className="w-4 h-4" /> New scenario
        </button>
      </div>

      <section>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <h2 className="text-lg font-semibold text-[var(--color-text-primary)]">Scenarios</h2>
          <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--color-text-secondary)] whitespace-nowrap">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                data-testid="loop-toggle"
                checked={loop}
                onChange={e => setLoop(e.target.checked)}
              />
              <Repeat className="w-4 h-4" /> Loop until stopped
            </label>
            {loop && (
              <label className="flex items-center gap-2">
                Pause
                <input
                  type="number"
                  data-testid="loop-pause"
                  className="form-input w-20"
                  min={0}
                  max={600}
                  value={loopPauseSec}
                  onChange={e =>
                    setLoopPauseSec(
                      Math.max(0, Math.min(600, Math.round(Number(e.target.value) || 0)))
                    )
                  }
                />
                s between runs
              </label>
            )}
          </div>
        </div>
        {scenarios.length === 0 ? (
          <p className="text-[var(--color-text-secondary)]">No scenarios yet.</p>
        ) : (
          <div className="grid gap-3">
            {scenarios.map(scenario => (
              <div key={scenario.id} className="card flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[var(--color-text-primary)]">
                      {scenario.name}
                    </span>
                    <span className="badge badge-secondary">
                      {scenario.source === 'user' ? 'user' : scenario.source}
                    </span>
                  </div>
                  <div className="text-sm text-[var(--color-text-secondary)] truncate">
                    {scenario.id} · {scenario.target.route} · {scenario.target.frames} frame
                    {scenario.target.frames > 1 ? 's' : ''} · {scenario.phases.length} phase
                    {scenario.phases.length > 1 ? 's' : ''}
                  </div>
                  {scenario.description && (
                    <div className="text-sm text-[var(--color-text-secondary)] truncate">
                      {scenario.description}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    className="btn btn-primary flex items-center gap-1"
                    onClick={() => startSession(scenario)}
                  >
                    <Play className="w-4 h-4" /> Start
                  </button>
                  <button className="btn btn-secondary" onClick={() => openEditor(scenario)}>
                    {scenario.source === 'user' ? 'Edit' : 'View'}
                  </button>
                  <button
                    className="btn btn-secondary"
                    title="Duplicate"
                    onClick={() =>
                      setDuplicating({ id: scenario.id, newId: `${scenario.id}-copy` })
                    }
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                  {scenario.source === 'user' && (
                    <button
                      className="btn btn-danger"
                      title="Delete"
                      onClick={() => remove(scenario)}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold text-[var(--color-text-primary)] mb-3">Sessions</h2>
        {sessions.length === 0 ? (
          <p className="text-[var(--color-text-secondary)]">No sessions yet.</p>
        ) : (
          <div className="grid gap-2">
            {sessions.map(session => (
              <div key={session.id} className="card flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm text-[var(--color-text-primary)]">
                      {session.id}
                    </span>
                    <span className={`badge ${STATUS_BADGE[session.status] || 'badge-secondary'}`}>
                      {session.status}
                    </span>
                  </div>
                  <div className="text-sm text-[var(--color-text-secondary)]">
                    {session.scenarioId} · {session.completedSteps} steps done
                    {session.loop ? ` · loop, run ${session.run || 1}` : ''}
                    {session.error ? ` · ${session.error}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Link
                    className="btn btn-secondary flex items-center gap-1"
                    to={`/walkthroughs/${session.id}/admin`}
                  >
                    <SlidersHorizontal className="w-4 h-4" /> Admin
                  </Link>
                  <a
                    className="btn btn-secondary flex items-center gap-1"
                    href={`/walkthroughs/${session.id}/stream`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <MonitorPlay className="w-4 h-4" /> Stream
                  </a>
                  <button
                    className="btn btn-danger"
                    title="Delete session"
                    onClick={() => removeSession(session)}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {duplicating && (
        <div className="fixed inset-0 bg-[var(--color-background-translucent)] z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--color-surface-solid)] border border-[var(--color-border)] rounded-lg p-5 w-full max-w-md space-y-3">
            <h3 className="font-semibold text-[var(--color-text-primary)]">
              Duplicate {duplicating.id}
            </h3>
            <input
              className="form-input w-full"
              value={duplicating.newId}
              onChange={e => setDuplicating({ ...duplicating, newId: e.target.value })}
              placeholder="new-scenario-id"
            />
            <div className="flex justify-end gap-2">
              <button className="btn btn-secondary" onClick={() => setDuplicating(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={duplicate}>
                Duplicate
              </button>
            </div>
          </div>
        </div>
      )}

      {editor && (
        <div className="fixed inset-0 bg-[var(--color-background-translucent)] z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--color-surface-solid)] border border-[var(--color-border)] rounded-lg p-5 w-full max-w-3xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-[var(--color-text-primary)]">
                {editor.existingId
                  ? `${readOnly ? 'View' : 'Edit'} ${editor.existingId}`
                  : 'New scenario'}
              </h3>
              <button
                className="text-[var(--color-text-secondary)]"
                onClick={() => setEditor(null)}
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {readOnly && (
              <p className="text-sm text-[var(--color-text-secondary)]">
                Provided by {editor.source}; read-only. Duplicate it to make an editable copy.
              </p>
            )}
            <textarea
              data-testid="scenario-json"
              className="form-input w-full h-96 font-mono text-sm"
              spellCheck={false}
              readOnly={readOnly}
              value={editor.text}
              onChange={e => setEditor({ ...editor, text: e.target.value })}
            />
            {saveError && (
              <div
                data-testid="scenario-error"
                className="text-sm text-[var(--color-error)] break-words"
              >
                {saveError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button className="btn btn-secondary" onClick={() => setEditor(null)}>
                Close
              </button>
              {!readOnly && (
                <button className="btn btn-primary flex items-center gap-2" onClick={save}>
                  <Save className="w-4 h-4" /> Save
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default WalkthroughsPage;
