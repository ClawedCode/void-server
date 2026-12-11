// Browser error reporting. Uncaught errors and unhandled promise rejections anywhere in the page,
// plugin pages included, are posted to POST /api/client-errors so the owner sees them under
// Logs → Browser. No DOM access at import time (unit tests import this under Node).
//
// - Path only: the report carries location.pathname, never the query string or fragment, and the
//   script URL loses its query string too. The server strips and scrubs again.
// - Dedupe and throttle: an identical error (message, script, line, column) is sent once per
//   dedupe window, and at most perMinute reports leave per minute; the rest are dropped.
// - Transport: fetch with keepalive (it survives page unload) and the owner credential in the
//   Authorization header, like every other /api call. The API is owner-only, so without a stored
//   credential nothing is sent. navigator.sendBeacon is only a fallback for when fetch is missing or
//   throws: a beacon cannot carry the header, so the server refuses it (401) unless that changes.
// - Never a loop, never a throw: errors raised while a report is being built or sent are ignored, a
//   failed send is swallowed, errors that mention the report endpoint are skipped, and the handlers
//   catch everything so the page never sees an exception from the reporter.
export const REPORT_PATH = '/api/client-errors';
export const LIMITS = { message: 1000, stack: 8000, source: 500, userAgent: 300 };

const MINUTE = 60_000;
const MARK = Symbol.for('void.errorReporter');
// The installed reporter's handler, for errors that never reach the window's listeners
const HANDLE = Symbol.for('void.errorReporter.handle');

const clip = (text, max) => (typeof text === 'string' && text ? text.slice(0, max) : null);
const position = value => (Number.isInteger(value) && value >= 0 ? value : null);
const withoutQuery = url => (typeof url === 'string' ? url.split(/[?#]/)[0] : null);

// Admits a report key at most once per dedupeMs, and at most perMinute keys per minute.
// Remembers up to maxKeys keys (oldest forgotten first).
export const createReportGate = ({
  now = () => Date.now(),
  dedupeMs = 10 * MINUTE,
  perMinute = 10,
  maxKeys = 200,
} = {}) => {
  const seen = new Map();
  let sentAt = [];
  return {
    admit(key) {
      const t = now();
      const last = seen.get(key);
      if (last !== undefined && t - last < dedupeMs) return false;
      sentAt = sentAt.filter(at => t - at < MINUTE);
      if (sentAt.length >= perMinute) return false;
      sentAt.push(t);
      seen.delete(key);
      seen.set(key, t);
      if (seen.size > maxKeys) seen.delete(seen.keys().next().value);
      return true;
    },
  };
};

// "Name: message" and the stack of an Error-like value; String() for anything else.
const describe = value => {
  if (value && typeof value === 'object' && typeof value.message === 'string') {
    return {
      text: value.name ? `${value.name}: ${value.message}` : value.message,
      stack: typeof value.stack === 'string' ? value.stack : null,
    };
  }
  return { text: String(value), stack: null };
};

// Report body from an error event ({ message, error, source, line, col }) or a rejection ({ reason }).
export const buildReport = (input, { location, navigator, now = () => Date.now() } = {}) => {
  const isRejection = 'reason' in input;
  const described = describe(isRejection ? input.reason : input.error);
  const message = isRejection
    ? `Unhandled rejection: ${described.text}`
    : input.message || described.text;
  const stack =
    typeof input.error?.stack === 'string'
      ? input.error.stack
      : isRejection
        ? described.stack
        : null;
  return {
    message: clip(message, LIMITS.message) || 'Unknown error',
    stack: clip(stack, LIMITS.stack),
    source: clip(withoutQuery(input.source), LIMITS.source),
    line: position(input.line),
    col: position(input.col),
    url: typeof location?.pathname === 'string' ? location.pathname : '/',
    userAgent: clip(navigator?.userAgent, LIMITS.userAgent),
    time: new Date(now()).toISOString(),
  };
};

export const errorKey = report =>
  `${report.message}|${report.source ?? ''}|${report.line ?? ''}|${report.col ?? ''}`;

// Failures of the report request itself are never reported.
const aboutReporter = report =>
  [report.message, report.stack].some(text => text?.includes(REPORT_PATH));

// Listens on target (the window) for 'error' and 'unhandledrejection'. Returns an uninstall function.
// fetchImpl should be the browser's own fetch, captured before any interceptor wraps it, so a refused
// report cannot raise the owner sign-in prompt.
export const installErrorReporter = ({
  target = globalThis.window,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  sendBeacon = globalThis.navigator?.sendBeacon?.bind(globalThis.navigator),
  getCredential = () => null,
  location = globalThis.location,
  navigator = globalThis.navigator,
  now = () => Date.now(),
  gate = createReportGate({ now }),
} = {}) => {
  if (!target?.addEventListener || target[MARK]) return () => {};

  const post = body => {
    const credential = getCredential();
    if (!credential) return;
    fetchImpl(REPORT_PATH, {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credential}` },
      body,
    }).catch(() => {});
  };

  const beacon = body => sendBeacon?.(REPORT_PATH, new Blob([body], { type: 'application/json' }));

  const send = report => {
    const body = JSON.stringify(report);
    if (!fetchImpl) return beacon(body);
    try {
      post(body);
    } catch {
      // fetch itself threw (e.g. the keepalive quota): the beacon is the last resort
      beacon(body);
    }
  };

  let busy = false;
  const handle = input => {
    if (busy) return;
    busy = true;
    try {
      const report = buildReport(input, { location, navigator, now });
      if (!aboutReporter(report) && gate.admit(errorKey(report))) send(report);
    } catch {
      // The reporter must never throw into the page.
    } finally {
      busy = false;
    }
  };

  const onError = event =>
    handle({
      message: event.message,
      error: event.error,
      source: event.filename,
      line: event.lineno,
      col: event.colno,
    });
  const onRejection = event => handle({ reason: event.reason });

  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  target[MARK] = true;
  target[HANDLE] = handle;
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
    delete target[MARK];
    delete target[HANDLE];
  };
};

// Reports an error that was caught rather than thrown to the window (an ErrorBoundary's componentDidCatch)
// through the installed reporter, with the same dedupe, throttle and redaction. No-op when none is installed.
export const reportError = (error, { target = globalThis.window } = {}) => {
  target?.[HANDLE]?.({ error, message: error?.message || String(error) });
};
