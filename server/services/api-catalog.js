// The API explorer's data: every route of the running app (server/lib/route-walker.js) with where it
// comes from, who may call it, its JSON body cap and its header-comment summary, plus the same graph as
// an OpenAPI 3.1 document. Nothing here is written by hand, so it cannot drift from the code:
//   source     'core', or the loaded plugin whose mount path holds the route
//   auth       from the gates the route passes: the owner gate's public list and MCP endpoint
//              (middleware/owner-gate.js), requireOwner, and the federation router's own gates
//              (middleware/federation-auth.js) for paths the owner gate leaves public
//   bodyLimit  middleware/body-parser.js (core exceptions, plugin manifest bodyLimit); 'route' when the
//              route reads its body itself
//   summary    the route file's header comment (server/lib/route-docs.js), or null
const { walkRoutes } = require('../lib/route-walker')
const { loadRouteDocs, routeKey } = require('../lib/route-docs')
const { ownerGate, isApiPath, isPublicRoute, MCP_ENDPOINT } = require('../middleware/owner-gate')
const { requireOwner } = require('../middleware/require-owner')
const { jsonBodyLimitFor, isUnderPrefix, DEFAULT_JSON_LIMIT } = require('../middleware/body-parser')

const KB = 1024
const MB = 1024 * KB

// A byte count as express writes limits ('10mb', '1.5kb'); strings pass through
const formatLimit = (limit) => {
  if (typeof limit !== 'number') return limit
  const [unit, size] = limit >= MB ? ['mb', MB] : limit >= KB ? ['kb', KB] : ['b', 1]
  return `${Number((limit / size).toFixed(2))}${unit}`
}

// The gates a route passes whose mount path covers it
const gatesOf = (route, routePath) =>
  route.middleware.filter(m => m.prefix === '/' || isUnderPrefix(routePath, m.prefix.toLowerCase()))

const authOf = (route) => {
  const p = route.path.toLowerCase()
  const gates = gatesOf(route, p)
  const handles = gates.map(g => g.handle)
  if (handles.includes(ownerGate) && isApiPath(p)) {
    if (MCP_ENDPOINT.test(p)) return 'mcp-key'
    if (!isPublicRoute(route.method, p)) return 'owner'
  }
  if (handles.includes(requireOwner)) return 'owner'
  const role = handles.findLast(h => h.federationRole)?.federationRole
  if (role) return `federation-${role}`
  const federation = gates.find(g => g.handle.federationAllowPaths)
  if (federation) {
    const subPath = route.path.slice(federation.prefix.length) || '/'
    return federation.handle.federationAllowPaths.has(subPath) ? 'public' : 'federation'
  }
  return 'public'
}

const sourceOf = (routePath, plugins) => plugins.find(plugin => {
  const mount = plugin.mountPath.toLowerCase()
  return isUnderPrefix(routePath, `/api${mount}`) || isUnderPrefix(routePath, mount)
})?.name || 'core'

const byPathThenMethod = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.method.localeCompare(b.method))

// OpenAPI security per auth value; every federation-* route also takes the owner
const SECURITY = { public: [], owner: [{ ownerKey: [] }], 'mcp-key': [{ mcpKey: [] }] }
const securityOf = (auth) => (auth.startsWith('federation') ? [{ federationToken: [] }, { ownerKey: [] }] : SECURITY[auth])

const SECURITY_SCHEMES = {
  ownerKey: {
    type: 'http',
    scheme: 'bearer',
    description: 'The owner key (data/.owner-key), ADMIN_TOKEN, or a device session token from owner password sign-in'
  },
  mcpKey: {
    type: 'http',
    scheme: 'bearer',
    description: 'The MCP key (data/mcp/.key); it opens the MCP endpoint only'
  },
  federationToken: {
    type: 'http',
    scheme: 'bearer',
    description: 'FEDERATION_AUTH_TOKEN or FEDERATION_ADMIN_TOKEN when FEDERATION_AUTH_MODE is set (open when it is off); ' +
      'x-auth federation-admin routes also take the owner or a local caller in every mode'
  }
}

const PARAM = /:(\w+)(\([^)]*\))?/g
const OPTIONAL_PARAM = /^:\w+(\([^)]*\))?\?$/

// The OpenAPI path templates of an Express path (each :param, with any (pattern), as {param}), or []
// when it has none (a regex, a wildcard). An optional param segment gives the path with and without it.
const templatesOf = (route) => {
  if (route.regex || route.method === 'ALL') return []
  let variants = [[]]
  for (const segment of route.path.split('/').slice(1)) {
    const optional = OPTIONAL_PARAM.test(segment)
    const part = (optional ? segment.slice(0, -1) : segment).replace(PARAM, '{$1}')
    if (/[*()?:]/.test(part)) return []
    variants = optional ? variants.flatMap(v => [v, [...v, part]]) : variants.map(v => [...v, part])
  }
  return variants.map(v => `/${v.join('/')}`)
}

const operationOf = (route, template) => {
  const params = [...template.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type: 'string' } }))
  return {
    ...(route.summary && { summary: route.summary }),
    tags: [route.source],
    ...(params.length && { parameters: params }),
    security: securityOf(route.auth),
    'x-auth': route.auth,
    ...(!['GET', 'HEAD'].includes(route.method) && { 'x-body-limit': route.bodyLimit })
  }
}

const toOpenApi = (routes, info) => {
  const paths = {}
  for (const route of routes) {
    for (const template of templatesOf(route)) {
      paths[template] = { ...paths[template], [route.method.toLowerCase()]: operationOf(route, template) }
    }
  }
  return { openapi: '3.1.0', info, paths, components: { securitySchemes: SECURITY_SCHEMES } }
}

const defaultInfo = () => {
  const { name, version } = require('../../package.json')
  return { title: name, version }
}

// getPlugins: the loaded plugins ({ name, mountPath, bodyLimit? }); docs: [{ method, path, summary }]
// (default: the header comments of server/routes/*.js, read once).
const createApiCatalog = ({
  getPlugins = () => require('../plugin-loader').getLoadedPlugins(),
  docs,
  info = defaultInfo()
} = {}) => {
  let summaries = null
  const summaryOf = (route) => {
    if (!summaries) {
      summaries = new Map()
      for (const doc of docs || loadRouteDocs()) {
        const key = routeKey(doc.method, doc.path)
        if (!summaries.has(key)) summaries.set(key, doc.summary)
      }
    }
    return summaries.get(routeKey(route.method, route.path)) ?? null
  }

  // Express runs the first of two identical routes, so a later duplicate is left out; so is the
  // client's catch-all (app.get('*'), walked as '/*')
  const graph = (app) => {
    const plugins = getPlugins()
    const first = new Map()
    for (const route of walkRoutes(app)) {
      const key = `${route.method} ${route.path}`
      if (route.path !== '/*' && !first.has(key)) first.set(key, route)
    }
    return [...first.values()]
      .map(route => {
        const limit = jsonBodyLimitFor(route.path, () => plugins)
        const source = sourceOf(route.path.toLowerCase(), plugins)
        return {
          method: route.method,
          path: route.path,
          source,
          auth: authOf(route),
          bodyLimit: limit === false ? 'route' : formatLimit(limit ?? DEFAULT_JSON_LIMIT),
          summary: source === 'core' ? summaryOf(route) : null,
          regex: route.regex
        }
      })
      .sort(byPathThenMethod)
  }

  return {
    routes: (app) => graph(app).map(({ regex: _regex, ...route }) => route),
    openapi: (app) => toOpenApi(graph(app), info)
  }
}

module.exports = { createApiCatalog, formatLimit }
