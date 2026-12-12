// Settings › API: filtering the route graph from GET /api/system/routes and building curl examples.
// The examples name credentials only as shell variables; the real owner key never appears in them.

export const OWNER_KEY_VAR = '$VOID_OWNER_KEY';
const MCP_KEY_VAR = '$VOID_MCP_KEY';

// { query, source, method, auth }: '' matches anything; query searches path and summary
export const filterRoutes = (routes, { query, source, method, auth }) => {
  const needle = query.trim().toLowerCase();
  return routes.filter(
    route =>
      (!source || route.source === source) &&
      (!method || route.method === method) &&
      (!auth || route.auth === auth) &&
      (!needle || `${route.path} ${route.summary || ''}`.toLowerCase().includes(needle))
  );
};

// The distinct values of one route field, sorted
export const filterOptions = (routes, field) => [...new Set(routes.map(r => r[field]))].sort();

const PARAM = /:(\w+)(\([^)]*\))?\??/g;
const PATTERN_CHARS = /[\^$\\|*()[\]?]/;
const SENDS_BODY = new Set(['POST', 'PUT', 'PATCH']);

// A curl command for one route against `origin`, or null for a path given as a regular expression.
// :params become <name> placeholders; a JSON body is an empty object to fill in.
export const curlFor = (route, origin) => {
  const path = route.path.replace(PARAM, '<$1>');
  if (PATTERN_CHARS.test(path)) return null;
  const key =
    route.auth === 'public' ? null : route.auth === 'mcp-key' ? MCP_KEY_VAR : OWNER_KEY_VAR;
  return [
    'curl -s',
    ['GET', 'ALL'].includes(route.method) ? null : `-X ${route.method}`,
    `"${origin}${path}"`,
    key && `-H "Authorization: Bearer ${key}"`,
    SENDS_BODY.has(route.method) && `-H "Content-Type: application/json" -d '{}'`,
  ]
    .filter(Boolean)
    .join(' ');
};
