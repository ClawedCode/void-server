// Host side of the walkthrough protocol: talks to same-origin iframes via postMessage.
// `win` and `getFrame(n) -> { contentWindow } | null` are injectable for tests.
const DEFAULTS = {
  origin: undefined,
  sendTimeoutMs: 30000,
  readyTimeoutMs: 30000,
  queryTimeoutMs: 3000,
};

export const createTransport = ({ win, getFrame, frameCount, ...opts }) => {
  const cfg = { ...DEFAULTS, ...opts };
  const origin = cfg.origin || win.location.origin;
  const frames = Array.from({ length: frameCount }, (_, i) => i + 1);
  const ready = new Set();
  const readyWaiters = new Map(); // frame -> [resolve]
  const events = new Map(frames.map(n => [n, []])); // frame -> [{ name, data }]
  const eventWaiters = new Map(frames.map(n => [n, []])); // frame -> [{ name, resolve }]
  const pending = new Map(); // id -> { frame, resolve }
  let counter = 0;
  let closed = false;

  const frameOf = source =>
    frames.find(n => {
      const f = getFrame(n);
      return f && f.contentWindow === source;
    });

  const onMessage = event => {
    if (event.origin !== origin) return;
    const frame = frameOf(event.source);
    const msg = event.data;
    if (!frame || !msg || typeof msg !== 'object') return;
    if (msg.type === 'walkthrough:ready') {
      ready.add(frame);
      for (const resolve of readyWaiters.get(frame) || []) resolve(true);
      readyWaiters.delete(frame);
    } else if (msg.type === 'walkthrough:response' || msg.type === 'walkthrough:state') {
      const entry = pending.get(msg.id);
      if (!entry || entry.frame !== frame) return;
      pending.delete(msg.id);
      entry.resolve(msg);
    } else if (msg.type === 'walkthrough:event' && typeof msg.name === 'string') {
      const list = eventWaiters.get(frame);
      const waiting = list.findIndex(w => w.name === msg.name);
      if (waiting >= 0) list.splice(waiting, 1)[0].resolve(true);
      else events.get(frame).push({ name: msg.name, data: msg.data });
    }
  };
  win.addEventListener('message', onMessage);

  const waitReady = frame => {
    if (ready.has(frame)) return Promise.resolve(true);
    return new Promise(resolve => {
      const t = setTimeout(() => resolve(false), cfg.readyTimeoutMs);
      const list = readyWaiters.get(frame) || [];
      list.push(v => {
        clearTimeout(t);
        resolve(v);
      });
      readyWaiters.set(frame, list);
    });
  };

  // Posts a message and resolves with the matching reply, or { ok: false, error } on timeout.
  const request = async (frame, msg, timeoutMs, what) => {
    if (closed) return { ok: false, error: 'Transport closed' };
    if (!(await waitReady(frame)))
      return { ok: false, error: `Frame ${frame} did not become ready` };
    const target = getFrame(frame)?.contentWindow;
    if (!target) return { ok: false, error: `Frame ${frame} is not available` };
    const id = `wt-${++counter}`;
    return new Promise(resolve => {
      const t = setTimeout(() => {
        pending.delete(id);
        resolve({ ok: false, error: `Frame ${frame} did not respond to ${what}` });
      }, timeoutMs);
      pending.set(id, {
        frame,
        resolve: reply => {
          clearTimeout(t);
          resolve(reply);
        },
      });
      target.postMessage({ ...msg, id }, origin);
    });
  };

  // Events emitted from now on are buffered, so ones fired during the next action are not lost.
  const clearEvents = frame => {
    events.get(frame)?.splice(0);
  };

  return {
    clearEvents,
    send: (frame, msg) => {
      clearEvents(frame);
      return request(frame, msg, cfg.sendTimeoutMs, msg.action);
    },
    waitForEvent: (frame, name, timeoutMs) => {
      const buffered = events.get(frame);
      if (!buffered || closed) return Promise.resolve(false);
      const at = buffered.findIndex(e => e.name === name);
      if (at >= 0) {
        buffered.splice(at, 1);
        return Promise.resolve(true);
      }
      return new Promise(resolve => {
        const waiter = {
          name,
          resolve: v => {
            clearTimeout(t);
            resolve(v);
          },
        };
        const t = setTimeout(() => {
          const list = eventWaiters.get(frame);
          const i = list.indexOf(waiter);
          if (i >= 0) list.splice(i, 1);
          resolve(false);
        }, timeoutMs);
        eventWaiters.get(frame).push(waiter);
      });
    },
    // Unanswered queries yield null so condition polling keeps going until the step times out.
    getState: async frame => {
      const reply = await request(
        frame,
        { type: 'walkthrough:query' },
        cfg.queryTimeoutMs,
        'state query'
      );
      return reply.type === 'walkthrough:state' ? reply.state : null;
    },
    close: () => {
      closed = true;
      win.removeEventListener('message', onMessage);
      for (const entry of pending.values()) entry.resolve({ ok: false, error: 'Transport closed' });
      pending.clear();
      for (const list of readyWaiters.values()) list.forEach(resolve => resolve(false));
      readyWaiters.clear();
      for (const list of eventWaiters.values()) list.splice(0).forEach(w => w.resolve(false));
    },
  };
};
