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

function broadcast(event, data) {
  if (io) {
    io.emit(event, data);
  }
}

// Emit only to sockets that authenticated with the owner key
function broadcastToOwner(event, payload) {
  if (io) {
    io.to(OWNER_ROOM).emit(event, payload);
  }
}

// Drop owner status from every socket (after key rotation, clients must reconnect with the new key)
function revokeOwnerSockets() {
  if (!io) return;
  for (const socket of io.of('/').sockets.values()) {
    socket.data.owner = false;
    socket.leave(OWNER_ROOM);
  }
}

module.exports = { OWNER_ROOM, setIO, broadcast, broadcastToOwner, revokeOwnerSockets };
