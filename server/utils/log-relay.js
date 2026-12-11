/**
 * Server log relay: keeps a short buffer of console lines and streams them to owner sockets only.
 * Log lines can carry paths, peer addresses and error details, so guests never receive them,
 * and every line is scrubbed of secrets (server/lib/scrub.js) before it is buffered or sent.
 */

const { broadcastToOwner } = require('./broadcast');
const { scrub } = require('../lib/scrub');

function createLogRelay({ max = 100 } = {}) {
  const buffer = [];

  const push = (type, message) => {
    const entry = {
      type,
      level: type === 'error' ? 'error' : 'info',
      message: scrub(String(message)),
      timestamp: new Date().toISOString()
    };
    buffer.push(entry);
    if (buffer.length > max) buffer.shift();
    broadcastToOwner('server-log', entry);
    return entry;
  };

  // Send buffered lines to a newly connected socket if it authenticated as the owner.
  const replay = (socket) => {
    if (!socket.data?.owner) return;
    buffer.forEach(entry => socket.emit('server-log', entry));
  };

  return { push, replay };
}

module.exports = { createLogRelay };
