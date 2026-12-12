/**
 * Server log relay: keeps a short buffer of console lines and streams them to owner sockets only.
 * Log lines can carry paths, peer addresses and error details, so guests never receive them,
 * and every line is scrubbed of secrets (server/lib/scrub.js) before it is buffered or sent.
 * Under PM2, followLogFile feeds it the lines PM2 writes to the server's log file.
 */

const fs = require('fs');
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

// The initial tail reads at most this much of the end of the file; a longer unfinished line is sent as it is.
const TAIL_BYTES = 64 * 1024;
// A burst bigger than this between two polls is cut to its last MAX_READ_BYTES.
const MAX_READ_BYTES = 1024 * 1024;

/**
 * Follows a log file: calls onLine with its last `initialLines` non-blank lines, then with each new
 * line as it is appended. Only the tail and the appended bytes are read, asynchronously. The path is
 * polled every `intervalMs`, so following survives rotation (the file renamed and recreated) and
 * truncation, both of which restart from the top of the new file; a missing file is waited for.
 * Returns { ready, close }: `ready` settles once the initial tail has been sent.
 */
function followLogFile(file, onLine, { initialLines = 50, intervalMs = 1000 } = {}) {
  let inode = null;
  let position = 0;
  let partial = '';
  let closed = false;

  const readRange = (start, end) => fs.promises.open(file, 'r').then(handle =>
    handle.read(Buffer.alloc(end - start), 0, end - start, start)
      .then(({ bytesRead, buffer }) => buffer.toString('utf8', 0, bytesRead))
      .finally(() => handle.close()));

  // Complete lines go out; an unfinished last line waits for the rest of it
  const takeLines = (text) => {
    const lines = (partial + text).split('\n');
    partial = lines.pop();
    if (partial.length > TAIL_BYTES) {
      lines.push(partial);
      partial = '';
    }
    return lines.filter(line => line.trim());
  };

  const readTail = ({ size, ino }) => {
    inode = ino;
    const from = Math.max(0, size - TAIL_BYTES);
    return readRange(from, size).then(text => {
      position = size;
      // Reading from mid-file starts inside a line: drop that fragment
      takeLines(from > 0 ? text.slice(text.indexOf('\n') + 1) : text).slice(-initialLines).forEach(onLine);
    });
  };

  const readAppended = ({ size, ino }) => {
    if (closed) return null;
    if (ino !== inode || size < position) {
      // Rotated or truncated: the new content starts at the top
      inode = ino;
      position = 0;
      partial = '';
    }
    if (size <= position) return null;
    const from = Math.max(position, size - MAX_READ_BYTES);
    if (from > position) partial = '';
    return readRange(from, size).then(text => {
      position = size;
      if (!closed) takeLines(text).forEach(onLine);
    });
  };

  // Reads run one at a time; a missing or unreadable file is skipped until the next poll.
  // Polled with a timer, not fs.watchFile: watchFile only reports a difference from a baseline stat it
  // takes asynchronously after it starts, so a file created before that first stat was never seen.
  const stat = () => fs.promises.stat(file);
  let reading = stat().then(readTail).catch(() => {});
  const ready = reading;
  let polling = false;
  const poll = () => {
    if (polling || closed) return;
    polling = true;
    reading = reading.then(() => stat().then(readAppended)).catch(() => {}).then(() => { polling = false; });
  };
  const timer = setInterval(poll, intervalMs);
  timer.unref();

  const close = () => {
    closed = true;
    clearInterval(timer);
  };

  return { ready, close };
}

module.exports = { createLogRelay, followLogFile };
