import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { apiJson } from '../../utils/api';
import { ensureOwnerKey } from '../../utils/owner';
import { WebSocketProvider } from '../../contexts/WebSocketContext';
import OwnerGate from '../../components/OwnerGate';
import { createRunner } from '../../walkthrough/runner';
import { createTransport } from '../../walkthrough/transport';
import BootOverlay from './BootOverlay';
import { useWalkthroughSession, totalSteps } from './useWalkthroughSession';

const TERMINAL = ['completed', 'failed', 'stopped'];
const PAUSED_RETRY_MS = 1000;
const PAUSED_RETRY_MAX = 600;

const GRID = {
  1: 'grid-cols-1 grid-rows-1',
  2: 'grid-cols-2 grid-rows-1',
  3: 'grid-cols-3 grid-rows-1',
  4: 'grid-cols-2 grid-rows-2',
};

const frameSrc = (route, n) => `${route}${route.includes('?') ? '&' : '?'}walkthrough=1&frame=${n}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Position that follows a finished step, or null when the step was the last one.
const nextPosition = (scenario, phase, step) => {
  if (step + 1 < scenario.phases[phase].steps.length) return { phase, step: step + 1 };
  if (phase + 1 < scenario.phases.length) return { phase: phase + 1, step: 0 };
  return null;
};

const StreamView = ({ sessionId }) => {
  const { session, scenario, error, update } = useWalkthroughSession(sessionId);
  const frameRefs = useRef({});
  const transportRef = useRef(null);
  const runnerRef = useRef(null);
  const lifeRef = useRef('idle'); // idle | booting | running | done
  const bootRef = useRef(Promise.resolve());
  const queueRef = useRef(Promise.resolve());
  const posRef = useRef({ phase: 0, step: 0 });
  const failureRef = useRef(null);
  const [overlay, setOverlay] = useState(false);
  const [runKey, setRunKey] = useState(0);
  const [pos, setPos] = useState(null);
  const [problem, setProblem] = useState(null);

  const sessionUrl = `/api/walkthroughs/sessions/${sessionId}`;
  const frames = scenario?.target.frames;

  // The transport must exist before the iframes finish loading so their ready messages are not missed.
  useEffect(() => {
    if (!frames) return undefined;
    const transport = createTransport({
      win: window,
      frameCount: frames,
      getFrame: n => frameRefs.current[n],
    });
    transportRef.current = transport;
    return () => {
      transport.close();
      transportRef.current = null;
    };
  }, [frames, runKey]);

  useEffect(
    () => () => {
      runnerRef.current?.stop();
    },
    []
  );

  // Progress posts are chained so they reach the server in order. Resolves to an Error or null.
  const postProgress = useCallback(
    body => {
      queueRef.current = queueRef.current.then(() =>
        apiJson(`${sessionUrl}/progress`, { method: 'POST', body }).then(
          data => {
            update(data.session);
            return null;
          },
          err => err
        )
      );
      return queueRef.current;
    },
    [sessionUrl, update]
  );

  // The terminal post is retried while the session is paused so the end of the run is never lost.
  const postFinal = useCallback(
    async body => {
      for (let attempt = 0; attempt < PAUSED_RETRY_MAX; attempt++) {
        const err = await postProgress(body);
        if (!err || !/paused/.test(err.message)) return;
        await sleep(PAUSED_RETRY_MS);
      }
    },
    [postProgress]
  );

  const finish = useCallback(
    (result, thrown) => {
      lifeRef.current = 'done';
      const here = posRef.current;
      const lastPhase = scenario.phases.length - 1;
      if (result === 'completed') {
        postFinal({ phase: lastPhase, step: scenario.phases[lastPhase].steps.length, status: 'completed' });
      } else if (result === 'stopped') {
        postFinal({ ...here, status: 'stopped' });
      } else {
        const message = thrown?.message || failureRef.current || 'Walkthrough failed';
        postFinal({ ...here, status: 'failed', error: message });
      }
    },
    [scenario, postFinal]
  );

  const launch = useCallback(
    (fromPhase, fromStep) => {
      lifeRef.current = 'running';
      failureRef.current = null;
      const transport = transportRef.current;
      const runner = createRunner({
        scenario,
        send: transport.send,
        waitForEvent: transport.waitForEvent,
        getState: transport.getState,
        sleep,
        onProgress: ({ phase, step, status, error: stepError }) => {
          if (status === 'running') {
            posRef.current = { phase, step };
            setPos({ phase, step });
          } else if (status === 'done') {
            const next = nextPosition(scenario, phase, step);
            if (next) postProgress(next);
          } else if (status === 'failed') {
            failureRef.current = stepError;
          }
        },
      });
      runnerRef.current = runner;
      runner.run(fromPhase, fromStep).then(
        result => finish(result),
        thrown => finish('failed', thrown)
      );
    },
    [scenario, postProgress, finish]
  );

  // Session status drives the lifecycle: created -> boot overlay -> start -> run; admin pause/stop/reset follow.
  useEffect(() => {
    if (!session || !scenario || !transportRef.current) return;
    const life = lifeRef.current;
    const status = session.status;

    if (status === 'created' && (life === 'idle' || life === 'done')) {
      if (life === 'done') {
        setRunKey(k => k + 1);
        setPos(null);
        posRef.current = { phase: 0, step: 0 };
      }
      lifeRef.current = 'booting';
      setOverlay(true);
      bootRef.current = ensureOwnerKey()
        .then(() => apiJson(`${sessionUrl}/boot`, { method: 'POST' }))
        .then(data => update(data.session))
        .catch(err => setProblem(err.message));
    } else if (status === 'booting' && life === 'idle') {
      lifeRef.current = 'booting';
      setOverlay(true);
    } else if (status === 'running') {
      if (life === 'idle' || life === 'booting') {
        posRef.current = { phase: session.currentPhase, step: session.currentStep };
        setPos(posRef.current);
        launch(session.currentPhase, session.currentStep);
      } else if (life === 'running') {
        runnerRef.current?.resume();
      }
    } else if (status === 'paused') {
      if (life === 'running') runnerRef.current?.pause();
    } else if (TERMINAL.includes(status)) {
      if (life === 'running') runnerRef.current?.stop();
      lifeRef.current = 'done';
      setOverlay(false);
    }
  }, [session, scenario, sessionUrl, update, launch]);

  const onBootDone = useCallback(async () => {
    setOverlay(false);
    await bootRef.current;
    const data = await apiJson(`${sessionUrl}/start`, { method: 'POST' }).catch(err => ({ error: err.message }));
    if (data.error) setProblem(data.error);
    else update(data.session);
  }, [sessionUrl, update]);

  if (error) return <div className="fixed inset-0 flex items-center justify-center text-[var(--color-error)]">{error}</div>;
  if (!session || !scenario) {
    return <div className="fixed inset-0 bg-[var(--color-background)]" />;
  }

  const total = totalSteps(scenario);
  const percent =
    session.status === 'completed' ? 100 : total ? Math.min(100, Math.round((session.completedSteps / total) * 100)) : 0;
  const here = pos || { phase: session.currentPhase, step: session.currentStep };
  const phase = scenario.phases[here.phase];
  const step = phase?.steps[here.step];
  const caption = [phase?.name, step?.description].filter(Boolean).join(' - ');
  const shownError = problem || session.error;

  return (
    <div
      data-testid="stream-root"
      data-status={session.status}
      className="fixed inset-0 flex flex-col bg-[var(--color-background)] text-[var(--color-text-primary)] overflow-hidden"
    >
      <div className={`flex-1 min-h-0 grid gap-2 p-2 ${GRID[scenario.target.frames] || GRID[1]}`}>
        {Array.from({ length: scenario.target.frames }, (_, i) => i + 1).map(n => (
          <iframe
            key={`${n}-${runKey}`}
            ref={el => {
              frameRefs.current[n] = el;
            }}
            title={`walkthrough frame ${n}`}
            src={frameSrc(scenario.target.route, n)}
            className="w-full h-full rounded border border-[var(--color-border)] bg-[var(--color-background)]"
          />
        ))}
      </div>

      <div data-testid="stream-hud" className="shrink-0 px-6 py-3 border-t border-[var(--color-border)] bg-[var(--color-surface-solid)]">
        <div className="flex items-baseline justify-between gap-4">
          <div className="text-xl font-semibold truncate" data-testid="stream-caption">
            {caption || scenario.name}
          </div>
          <div className="text-sm font-mono text-[var(--color-primary)] shrink-0">
            {session.status.toUpperCase()}
          </div>
        </div>
        <div className="mt-2 h-2 rounded bg-[var(--color-border)] overflow-hidden">
          <div className="h-full bg-[var(--color-primary)] transition-all duration-500" style={{ width: `${percent}%` }} />
        </div>
        {shownError && (
          <div data-testid="stream-error" className="mt-2 text-sm text-[var(--color-error)] break-words">
            {shownError}
          </div>
        )}
      </div>

      {overlay && <BootOverlay lines={scenario.boot?.lines} onDone={onBootDone} />}
    </div>
  );
};

const WalkthroughStreamPage = () => {
  const { sessionId } = useParams();
  return (
    <WebSocketProvider>
      <Toaster position="bottom-right" />
      <OwnerGate />
      <StreamView sessionId={sessionId} />
    </WebSocketProvider>
  );
};

export default WalkthroughStreamPage;
