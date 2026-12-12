// Starts an HTTP server on a free loopback port. `handler` is an Express app, a request listener or an
// existing http.Server. Closes (dropping open connections) when the test `t` finishes; without `t`, call close().
const http = require('http')

const listen = async (handler, t) => {
  const server = handler instanceof http.Server ? handler : http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const close = () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) })
  if (t) t.after(close)
  return { server, port, url: `http://127.0.0.1:${port}`, close }
}

module.exports = { listen }
