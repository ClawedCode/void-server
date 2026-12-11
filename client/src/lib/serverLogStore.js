// Rolling buffer of server-log socket events, read only by the server logs viewer. Kept out of the
// WebSocket context so a log line re-renders the viewer, not every context consumer.
const MAX_LOGS = 200;

const toEntry = log => ({
  id: Date.now() + Math.random(),
  timestamp: log.timestamp || new Date().toISOString(),
  type: log.type || 'log',
  message: log.message,
  level: log.level || (log.type === 'error' ? 'error' : log.type === 'warn' ? 'warn' : 'info'),
});

export const createServerLogStore = () => {
  let logs = [];
  const listeners = new Set();
  const publish = next => {
    logs = next;
    listeners.forEach(fn => fn());
  };

  return {
    getSnapshot: () => logs,
    subscribe: fn => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    add: log => publish([...logs.slice(-(MAX_LOGS - 1)), toEntry(log)]),
    clear: () => publish([]),
  };
};

export const serverLogStore = createServerLogStore();
