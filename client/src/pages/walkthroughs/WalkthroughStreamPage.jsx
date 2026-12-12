import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { apiJson } from '../../utils/api';
import { ensureOwnerKey } from '../../utils/owner';
import { WebSocketProvider } from '../../contexts/WebSocketContext';
import OwnerGate from '../../components/OwnerGate';
import { createRunner, sleep } from '../../walkthrough/runner';
import { createTransport } from '../../walkthrough/transport';
import { runDomAction } from '../../walkthrough/dom-actions';
import { createProgressReporter } from '../../walkthrough/progress-reporter';
import BootOverlay from './BootOverlay';
import { useWalkthroughSession, totalSteps } from './useWalkthroughSession';

const TERMINAL = ['completed', 'failed', 'stopped'];

const GRID = {
  1: 'grid-cols-1 grid-rows-1',
  2: 'grid-cols-2 grid-rows-1',
  3: 'grid-cols-3 grid-rows-1',
  4: 'grid-cols-2 grid-rows-2',
};

const frameSrc = (route, n) => `${route}${route.includes('?') ? '&' : '?'}walkthrough=1&frame=${n}`;

const StreamView = ({ sessionId }) => {
  const { session, scenario, error, update } = useWalkthroughSession(sessionId);
  const frameRefs = useRef({});
  const transportRef = useRef(null);
  const runnerRef = useRef(null);
  const lifeRef = useRef('idle'); // idle | booting | running | done
  const bootRef = useRef(Promise.resolve());
  const [overlay, setOverlay] = useState(false);
  const [runKey, setRunKey] = useState(0);
  const [pos, setPos] = useState(null);
  const [problem, setProblem] = useState(null);
  const [betweenRuns, setBetweenRuns] = useState(false);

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

  const postProgress = useCallback(
    body =>
      apiJson(`${sessionUrl}/progress`, { method: 'POST', body }).then(data => {
        update(data.session);
      }),
    [sessionUrl, update]
  );

  // Built-in DOM steps act on the frame's own document; contentDocument is null for anything not same-origin.
  const runDom = useCallback(
    (frame, step, signal) =>
      runDomAction({
        step,
        signal,
        sleep,
        origin: window.location.origin,
        getDocument: () => frameRefs.current[frame]?.contentDocument,
      }),
    []
  );

  const launch = useCallback(
    (fromPhase, fromStep, { loop, loopPauseSec }) => {
      lifeRef.current = 'running';
      const transport = transportRef.current;
      const reporter = createProgressReporter({
        scenario,
        post: postProgress,
        onError: err => setProblem(`Progress not recorded: ${err.message}`),
      });
      reporter.reset({ phase: fromPhase, step: fromStep });
      const runner = createRunner({
        scenario,
        send: transport.send,
        waitForEvent: transport.waitForEvent,
        getState: transport.getState,
        clearEvents: transport.clearEvents,
        dom: runDom,
        sleep,
        loop: Boolean(loop),
        loopPauseMs: (loopPauseSec || 0) * 1000,
        // Loop mode: report the finished run (the server counts it and rewinds), then start again.
        onRunComplete: () => {
          setBetweenRuns(true);
          const reported = reporter.finish('completed');
          reporter.reset();
          return reported;
        },
        onProgress: event => {
          if (event.status === 'running') {
            setBetweenRuns(false);
            setPos({ phase: event.phase, step: event.step });
          }
          reporter.onProgress(event);
        },
      });
      runnerRef.current = runner;
      runner.run(fromPhase, fromStep).then(
        result => {
          lifeRef.current = 'done';
          return reporter.finish(result);
        },
        thrown => {
          lifeRef.current = 'done';
          return reporter.finish('failed', thrown);
        }
      );
    },
    [scenario, postProgress, runDom]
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
        setPos({ phase: session.currentPhase, step: session.currentStep });
        launch(session.currentPhase, session.currentStep, session);
      } else if (life === 'running') {
        runnerRef.current?.resume();
      }
    } else if (status === 'paused') {
      if (life === 'running') runnerRef.current?.pause();
    } else if (TERMINAL.includes(status)) {
      if (life === 'running') {
        runnerRef.current?.stop();
        transportRef.current?.close();
      }
      lifeRef.current = 'done';
      setOverlay(false);
      setBetweenRuns(false);
    }
  }, [session, scenario, sessionUrl, update, launch]);

  const onBootDone = useCallback(async () => {
    setOverlay(false);
    await bootRef.current;
    const data = await apiJson(`${sessionUrl}/start`, { method: 'POST' }).catch(err => ({
      error: err.message,
    }));
    if (data.error) setProblem(data.error);
    else update(data.session);
  }, [sessionUrl, update]);

  if (error)
    return (
      <div className="fixed inset-0 flex items-center justify-center text-[var(--color-error)]">
        {error}
      </div>
    );
  if (!session || !scenario) {
    return <div className="fixed inset-0 bg-[var(--color-background)]" />;
  }

  const total = totalSteps(scenario);
  const percent =
    session.status === 'completed'
      ? 100
      : total
        ? Math.min(100, Math.round((session.completedSteps / total) * 100))
        : 0;
  const here = pos || { phase: session.currentPhase, step: session.currentStep };
  const phase = scenario.phases[here.phase];
  const step = phase?.steps[here.step];
  const caption = betweenRuns
    ? `Run complete. Next run in ${session.loopPauseSec || 0} s`
    : [phase?.name, step?.description].filter(Boolean).join(' - ');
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

      <div
        data-testid="stream-hud"
        className="shrink-0 px-6 py-3 border-t border-[var(--color-border)] bg-[var(--color-surface-solid)]"
      >
        <div className="flex items-baseline justify-between gap-4">
          <div className="text-xl font-semibold truncate" data-testid="stream-caption">
            {caption || scenario.name}
          </div>
          <div className="text-sm font-mono text-[var(--color-primary)] shrink-0">
            {session.loop && <span data-testid="stream-run">RUN {session.run || 1} · </span>}
            {session.status.toUpperCase()}
          </div>
        </div>
        <div className="mt-2 h-2 rounded bg-[var(--color-border)] overflow-hidden">
          <div
            className="h-full bg-[var(--color-primary)] transition-all duration-500"
            style={{ width: `${percent}%` }}
          />
        </div>
        {shownError && (
          <div
            data-testid="stream-error"
            className="mt-2 text-sm text-[var(--color-error)] break-words"
          >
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
