/**
 * WebSocket Broadcast Utility
 *
 * Provides a simple interface for broadcasting events to connected WebSocket clients.
 * The io instance is set by the server during initialization.
 */

const OWNER_ROOM = 'owner';

let io = null;

function setIO(socketIO) {
  io = socketIO;
}

// Every API needs the owner, so app events go to owner-authenticated sockets only; guests connect
// (they must, to unlock) but receive nothing.
function broadcast(event, data) {
  if (io) {
    io.to(OWNER_ROOM).emit(event, data);
  }
}

// Emit only to sockets that authenticated with the owner key
function broadcastToOwner(event, payload) {
  if (io) {
    io.to(OWNER_ROOM).emit(event, payload);
  }
}

// Drop owner status from sockets (all by default; or those matching `filter(socket)`), e.g. after key
// rotation or a session revocation: clients must reconnect with a valid credential.
function revokeOwnerSockets(filter = () => true) {
  if (!io) return;
  for (const socket of io.of('/').sockets.values()) {
    if (!filter(socket)) continue;
    socket.data.owner = false;
    socket.leave(OWNER_ROOM);
  }
}

// Drop owner status from sockets signed in with any of the given password sessions.
const revokeSessionSockets = (ids) => {
  const set = new Set(ids);
  if (set.size) revokeOwnerSockets(socket => set.has(socket.data.sessionId));
};

module.exports = { OWNER_ROOM, setIO, broadcast, broadcastToOwner, revokeOwnerSockets, revokeSessionSockets };
