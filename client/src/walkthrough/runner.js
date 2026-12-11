import { evaluateCondition } from './conditions.js';
import { isDomAction } from './dom-actions.js';

const POLL_MS = 500;
const DEFAULT_TIMEOUT_MS = 15000;

const describeWait = wait => {
  if (wait.event) return `event ${wait.event}`;
  const op =
    'equals' in wait
      ? `equals ${JSON.stringify(wait.equals)}`
      : 'in' in wait
        ? `in ${JSON.stringify(wait.in)}`
        : 'exists';
  return `state ${wait.state} ${op}`;
};

// Resolves after `ms`, or as soon as `signal` aborts; either way its timer is cleared.
export const sleep = (ms, signal) =>
  new Promise(resolve => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });

// `dom(frame, step, signal)` runs built-in DOM steps and resolves to an error message or null.
// With `loop`, each completed run awaits `onRunComplete()`, waits `loopPauseMs`, then starts over until stopped.
export const createRunner = ({
  scenario,
  send,
  waitForEvent,
  getState,
  sleep: wait,
  onProgress = () => {},
  dom,
  clearEvents = () => {},
  loop = false,
  loopPauseMs = 0,
  onRunComplete = async () => {},
}) => {
  let stopped = false;
  let paused = false;
  let gate = null;
  let openGate = null;
  const controller = new AbortController();
  const signal = controller.signal;
  const stoppedSignal = new Promise(resolve =>
    signal.addEventListener('abort', resolve, { once: true })
  );
  // Resolves with the promise's value, or undefined as soon as the runner stops.
  const unlessStopped = promise => Promise.race([promise, stoppedSignal]);
  const nap = ms => wait(ms, signal);

  const pause = () => {
    if (paused) return;
    paused = true;
    gate = new Promise(resolve => {
      openGate = resolve;
    });
  };
  const resume = () => {
    paused = false;
    if (openGate) openGate();
    gate = null;
    openGate = null;
  };
  const stop = () => {
    stopped = true;
    controller.abort();
    resume();
  };

  const runAction = async (frame, step) => {
    if (isDomAction(step.action)) {
      if (!dom) return 'DOM actions are not available';
      // Events emitted from now on are buffered for this step's wait, as with page actions.
      clearEvents(frame);
      return dom(frame, step, signal);
    }
    const res = await send(frame, {
      type: 'walkthrough:command',
      action: step.action,
      args: step.args || {},
    });
    if (!res || res.ok === false) return (res && res.error) || `Action failed: ${step.action}`;
    return null;
  };

  // Resolves to an error message, or null when the step succeeded.
  const runStep = async step => {
    const frame = step.frame || 1;
    if (step.delay) await nap(step.delay);
    if (stopped) return null;
    if (step.action) {
      const error = await runAction(frame, step);
      if (error || stopped) return error;
    }
    const condition = step.wait;
    if (!condition) return null;
    const timeout = step.timeout || DEFAULT_TIMEOUT_MS;
    const timedOut = `Timed out waiting: ${describeWait(condition)}`;
    if (condition.event) {
      const got = await waitForEvent(frame, condition.event, timeout);
      return got ? null : timedOut;
    }
    let elapsed = 0;
    while (!stopped) {
      if (evaluateCondition(condition, await getState(frame))) return null;
      if (elapsed >= timeout) return timedOut;
      await nap(POLL_MS);
      elapsed += POLL_MS;
    }
    return null;
  };

  const runOnce = async (fromPhase, fromStep) => {
    const phases = scenario.phases || [];
    for (let p = fromPhase; p < phases.length; p++) {
      const steps = phases[p].steps || [];
      for (let s = p === fromPhase ? fromStep : 0; s < steps.length; s++) {
        if (gate) await gate;
        if (stopped) return 'stopped';
        onProgress({ phase: p, step: s, status: 'running' });
        const error = await unlessStopped(runStep(steps[s]));
        if (stopped) return 'stopped';
        if (error) {
          onProgress({ phase: p, step: s, status: 'failed', error });
          return 'failed';
        }
        onProgress({ phase: p, step: s, status: 'done' });
      }
    }
    return 'completed';
  };

  const run = async (fromPhase = 0, fromStep = 0) => {
    let result = await runOnce(fromPhase, fromStep);
    while (loop && result === 'completed') {
      await unlessStopped(onRunComplete());
      if (stopped) return 'stopped';
      if (loopPauseMs) await nap(loopPauseMs);
      if (gate) await gate;
      if (stopped) return 'stopped';
      result = await runOnce(0, 0);
    }
    return result;
  };

  return { run, pause, resume, stop };
};
