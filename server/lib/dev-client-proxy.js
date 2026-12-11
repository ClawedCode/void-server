const { createProxyMiddleware } = require('http-proxy-middleware');

const isClientPath = (pathname) =>
  !pathname.startsWith('/api') &&
  !pathname.startsWith('/health') &&
  !pathname.startsWith('/socket.io');

// Development only: client requests go to the Vite dev server for HMR. ws: false because Vite's
// HMR WebSocket connects to Vite directly and Socket.IO must stay on Express.
const createDevClientProxy = ({ port }) => createProxyMiddleware({
  target: `http://127.0.0.1:${port}`,
  changeOrigin: true,
  ws: false,
  pathFilter: isClientPath
});

module.exports = { createDevClientProxy };
