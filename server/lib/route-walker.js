// Every route of a running Express app, read from its router stack.
//
// Express 4 has no public API for this, so this module (and only this one) reads the router's
// internals: app._router.stack, and on each Layer its .route (path, methods, stack), .handle (a nested
// router's .stack), .regexp (with .fast_slash / .fast_star) and .keys. A mounted router keeps no record
// of its mount path, so mountPathOf rebuilds it from the regexp path-to-regexp 0.1 made for it. A mounted
// sub-app (app.use(path, express())) hides behind a wrapper function and is not walked; void-server and
// its plugins mount routers. Revisit this file when Express is upgraded (Express 5 changes all of this).

// Path-to-regexp 0.1 compiles a mount path (end: false) to ^<path>\/?(?=\/|$), with each :param as
// (?:\/(<pattern>))? and the rest of the path escaped.
const MOUNT_SUFFIX = '\\/?(?=\\/|$)'
const PARAM_START = '(?:\\/('
const DEFAULT_PARAM = new Set(['[^/]+?', '[^\\/]+?'])

// Index just past the group that opens at `start` (the character there is '('), or -1
const groupEnd = (source, start) => {
  let depth = 0
  for (let i = start; i < source.length; i++) {
    if (source[i] === '\\') { i++; continue }
    if (source[i] === '(') depth++
    if (source[i] === ')' && --depth === 0) return i + 1
  }
  return -1
}

// The mount path of a use() layer: '' for '/', the regexp itself (as /.../) when it was not made from a
// path string, else the path with its :params.
const mountPathOf = (layer) => {
  const { regexp, keys = [] } = layer
  if (regexp.fast_slash) return ''
  if (regexp.fast_star) return '*'
  const source = regexp.source
  if (!source.startsWith('^') || !source.endsWith(MOUNT_SUFFIX)) return String(regexp)

  const body = source.slice(1, -MOUNT_SUFFIX.length)
  let out = ''
  let keyIndex = 0
  for (let i = 0; i < body.length;) {
    if (body.startsWith(PARAM_START, i)) {
      const outer = groupEnd(body, i)
      if (outer === -1 || !keys[keyIndex]) return String(regexp)
      const pattern = body.slice(i + PARAM_START.length, outer - 2)
      const optional = body[outer] === '?'
      out += `/:${keys[keyIndex++].name}${DEFAULT_PARAM.has(pattern) ? '' : `(${pattern})`}${optional ? '?' : ''}`
      i = outer + (optional ? 1 : 0)
    } else if (body[i] === '\\') {
      out += body[i + 1]
      i += 2
    } else if ('()[]|*+?^$'.includes(body[i])) {
      return String(regexp) // a pattern path-to-regexp did not write from a plain path
    } else {
      out += body[i++]
    }
  }
  return out
}

// prefix + segment as one path: no doubled or trailing slash, '/' for the root
const joinPath = (prefix, segment) => {
  const joined = `${prefix}/${segment}`.replace(/\/{2,}/g, '/')
  return joined.length > 1 ? joined.replace(/\/$/, '') : joined
}

const routePaths = (routePath) => (Array.isArray(routePath) ? routePath : [routePath])

// [{ method, path, regex, middleware: [{ handle, prefix }] }] in registration order. method is upper
// case ('ALL' for app.all); path is the full path with :params, or the pattern as /.../ for a RegExp.
// middleware lists the functions that run before the handler: plain use() middleware registered
// earlier in this or an enclosing router (with the path it was mounted at; whether that covers the
// route is the caller's call) and the route's own handlers except the last.
const walkRoutes = (app) => {
  const routes = []
  const walk = (stack, prefix, inherited, inRegex) => {
    const middleware = [...inherited]
    for (const layer of stack) {
      if (layer.route) {
        const { route } = layer
        const handlers = route.stack.map(l => l.handle)
        const methods = route.methods._all ? ['ALL'] : Object.keys(route.methods).map(m => m.toUpperCase())
        for (const p of routePaths(route.path)) {
          const regex = inRegex || p instanceof RegExp
          // A RegExp keeps its /.../ form (and any trailing slash in it)
          const fullPath = p instanceof RegExp ? `${prefix.replace(/\/$/, '')}${p}` : joinPath(prefix, p)
          const own = handlers.slice(0, -1).map(handle => ({ handle, prefix: fullPath }))
          for (const method of methods) routes.push({ method, path: fullPath, regex, middleware: [...middleware, ...own] })
        }
        continue
      }
      const mount = mountPathOf(layer)
      if (Array.isArray(layer.handle.stack)) walk(layer.handle.stack, joinPath(prefix, mount), middleware, inRegex || mount === String(layer.regexp))
      else middleware.push({ handle: layer.handle, prefix: joinPath(prefix, mount) })
    }
  }
  walk(app._router?.stack || [], '', [], false)
  return routes
}

module.exports = { walkRoutes, mountPathOf, joinPath }
