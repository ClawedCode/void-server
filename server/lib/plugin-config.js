// Where the owner's per-plugin settings (enabled, mountPath, navConfig, install details) live, and
// the rules a saved mount path must follow. The file is <data dir>/config/plugins.json; installs
// before it moved kept it in <install dir>/config/plugins.json, which core migration 008 moves.
// Until that migration has run (npm run migrations reads the config before it applies the core
// migrations, doctor can run before the first boot after an update) reads fall back to the old file.
// Only Node built-ins are used, so the standalone scripts can require this too.
const fs = require('fs')
const path = require('path')

// The install directory the legacy layout lives in: the checkout, or VOID_MIGRATIONS_APP_DIR so a
// test boot never reads or moves a checkout's files (scripts/migrate.js uses the same rule).
const legacyAppDir = (env = process.env) =>
  env.VOID_MIGRATIONS_APP_DIR ? path.resolve(env.VOID_MIGRATIONS_APP_DIR) : path.resolve(__dirname, '../..')

const pluginConfigFile = (dataDir) => path.join(dataDir, 'config', 'plugins.json')
const legacyPluginConfigFile = (appDir) => path.join(appDir, 'config', 'plugins.json')

// The file that holds the plugin config right now (the data dir copy wins), or null when neither exists.
const findPluginConfigFile = ({ dataDir, appDir }) =>
  [pluginConfigFile(dataDir), legacyPluginConfigFile(appDir)].find(file => fs.existsSync(file)) || null

// The plugin config as stored, {} when there is none. A file that is not valid JSON throws.
const readPluginConfig = (dirs) => {
  const file = findPluginConfigFile(dirs)
  return file ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
}

// A mount path is one URL segment: the plugin's pages live at /<segment>, its API at /api/<segment>
// and its static assets at /<segment>/assets (server/plugin-loader.js, client/src/App.jsx).
const MOUNT_PATH = /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

// Segments void-server itself answers at, compared lower-cased (Express and React Router match paths
// case-insensitively). tests/unit/plugin-routes.test.js keeps this in step with server/index.js,
// client/src/App.jsx and client/public.
const RESERVED_MOUNT_SEGMENTS = new Set([
  // Server paths, the built client's /assets, the Vite dev server's /src and /node_modules, client/public
  'api', 'health', 'wallet', 'assets', 'src', 'node_modules', 'icons', 'tokens',
  // Client pages
  'logs', 'plugins', 'settings', 'chat', 'prompts', 'memories', 'browsers', 'ipfs', 'federation',
  'audio', 'images', 'renders', 'walkthroughs',
  // Core API prefixes (/api/<segment>)
  'ai', 'audit', 'backup', 'client-errors', 'dashboard', 'features', 'imagegen', 'incidents', 'jobs', 'mcp',
  'media', 'notifications', 'owner', 'pm2', 'policy', 'queues', 'secrets', 'server', 'speech', 'system', 'version'
])

// Why a mount path is refused, or null when it is usable
const mountPathError = (mountPath) => {
  if (typeof mountPath !== 'string' || !MOUNT_PATH.test(mountPath)) {
    return 'mountPath must be "/" followed by one segment of letters, digits, "-" or "_" (at most 64 characters)'
  }
  if (RESERVED_MOUNT_SEGMENTS.has(mountPath.slice(1).toLowerCase())) {
    return `mountPath ${mountPath} is used by void-server itself`
  }
  return null
}

// Drops saved mount paths that the rules above refuse (a value saved before they existed, or edited
// by hand), so the plugin mounts at its manifest's default instead. `warn` gets one message per entry.
// Changes and returns `config`.
const dropInvalidMountPaths = (config, warn) => {
  for (const [name, entry] of Object.entries(config)) {
    if (!entry?.mountPath) continue // nothing saved: the default applies already
    const error = mountPathError(entry.mountPath)
    if (!error) continue
    warn(`⚠️ Ignoring the saved mountPath ${JSON.stringify(entry.mountPath)} of ${name} (${error}); it mounts at its default path`)
    delete entry.mountPath
  }
  return config
}

module.exports = {
  legacyAppDir,
  pluginConfigFile,
  legacyPluginConfigFile,
  findPluginConfigFile,
  readPluginConfig,
  RESERVED_MOUNT_SEGMENTS,
  mountPathError,
  dropInvalidMountPaths
}
