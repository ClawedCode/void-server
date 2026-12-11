// The controller behind hooks/useVisibleRefetch.js. Plain JS (no React, no DOM at import time), so it
// is unit-tested under Node.
//
// - Fetches only while the tab is visible. Hidden tabs make no requests; when the tab is shown again
//   it fetches once at once (if it polls, or if a refetch was asked for meanwhile).
// - Never overlaps calls: a tick or visibility change while a call is in flight is skipped; refetch()
//   during a call runs once more after it (so a change announced mid-call is not missed).
// - fetchFn(signal) gets an AbortSignal; stop() aborts the call in flight and ignores its result.
// - Consecutive errors stretch the interval (x2 each, at most maxBackoff times intervalMs); a success
//   resets it. The last good data is kept alongside the error.
// - Ticks are chained setTimeouts started after each call settles, so a slow server is never stacked.

const isAbort = error => error?.name === 'AbortError';

export const createVisibleRefetch = ({
  fetchFn,
  intervalMs = null,
  maxBackoff = 8,
  onChange = () => {},
  document: doc = globalThis.document,
}) => {
  let state = { data: undefined, error: null, loading: false };
  let timer = null;
  let inflight = null;
  let controller = null;
  let queued = false;
  let missed = false;
  let failures = 0;
  let stopped = false;

  const hidden = () => doc?.visibilityState === 'hidden';
  const update = patch => {
    state = { ...state, ...patch };
    onChange(state);
  };
  const cancelTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const schedule = () => {
    if (stopped || !intervalMs) return;
    if (hidden()) {
      missed = true;
      return;
    }
    const delay = intervalMs * Math.min(2 ** failures, maxBackoff);
    timer = setTimeout(tick, delay);
  };

  const run = () => {
    if (stopped) return Promise.resolve();
    if (hidden()) {
      missed = true;
      return Promise.resolve();
    }
    missed = false;
    cancelTimer();
    controller = new AbortController();
    const { signal } = controller;
    update({ loading: true });
    // The executor turns a synchronous throw from fetchFn into a rejection
    inflight = new Promise(resolve => resolve(fetchFn(signal)))
      .then(
        data => {
          failures = 0;
          return { data, error: null };
        },
        error => {
          failures += 1;
          return { error };
        }
      )
      .then(result => {
        if (stopped || signal.aborted || isAbort(result.error)) return;
        inflight = null;
        update({ ...result, loading: false });
        if (queued) {
          queued = false;
          return run();
        }
        schedule();
      });
    return inflight;
  };

  function tick() {
    timer = null;
    if (!inflight) run();
  }

  const onVisibility = () => {
    if (hidden()) {
      cancelTimer();
      if (intervalMs) missed = true;
      return;
    }
    if (!missed || inflight) return;
    missed = false;
    run();
  };

  return {
    start() {
      doc?.addEventListener('visibilitychange', onVisibility);
      run();
    },
    stop() {
      stopped = true;
      cancelTimer();
      controller?.abort();
      doc?.removeEventListener('visibilitychange', onVisibility);
    },
    // Fetch now (or once more after the call in flight). Resolves when that fetch has settled.
    refetch() {
      if (!inflight) return run();
      queued = true;
      return inflight;
    },
    getState: () => state,
  };
};
