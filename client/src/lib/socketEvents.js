// Socket subscriptions for hooks/useSocketEvent.js. Plain JS, unit-tested under Node.

const eventList = events => [...new Set([].concat(events).filter(Boolean))];

// A stable string for an event or list of events (effect dependency; the hook splits it back).
export const eventKey = events => eventList(events).join('\n');

// Adds listener for each event on socket; the returned function removes them.
export const subscribe = (socket, events, listener) => {
  if (!socket) return () => {};
  const list = eventList(events);
  list.forEach(event => socket.on(event, listener));
  return () => list.forEach(event => socket.off(event, listener));
};
