/**
 * Vite Plugin: Discover Plugins
 *
 * Scans plugin directories at build time and generates a virtual module
 * that exports all plugin client components for dynamic loading.
 *
 * Usage in code:
 *   import { pluginModules } from 'virtual:plugins';
 *   const PluginComponent = pluginModules['void-plugin-verify'];
 *
 * A second virtual module, virtual:plugin-icons, exports the lucide icons the plugins' nav entries
 * name, so the sidebar imports them statically (NavIcon.jsx registers them).
 */

import fs from 'fs';
import path from 'path';
import { iconKey, kebabToPascal } from './src/lib/iconName.js';

const VIRTUAL_MODULE_ID = 'virtual:plugins';
const RESOLVED_VIRTUAL_MODULE_ID = '\0' + VIRTUAL_MODULE_ID;
// The lucide icons the discovered plugins' nav entries name, as lucide-react exports (see NavIcon.jsx)
const ICONS_MODULE_ID = 'virtual:plugin-icons';
const RESOLVED_ICONS_MODULE_ID = '\0' + ICONS_MODULE_ID;

// Every icon a manifest's nav names: the entry's own and its items'.
const navIconNames = manifest =>
  [manifest.nav?.icon, ...(manifest.nav?.items || []).map(item => item?.icon)].filter(
    name => typeof name === 'string' && name
  );

// The source of virtual:plugin-icons: a static lucide-react import for each nav icon name lucide
// knows (lucideNames: lucide's kebab-case names, aliases included). Unknown names are returned in
// `unknown` and left to NavIcon's runtime path, so a typo in a manifest never breaks the build.
export const pluginIconsModule = (manifests, lucideNames) => {
  const byKey = new Map(lucideNames.map(name => [iconKey(name), name]));
  const exports = new Set();
  const unknown = [];
  for (const name of new Set(manifests.flatMap(navIconNames))) {
    const lucideName = byKey.get(iconKey(name));
    if (lucideName) exports.add(`${kebabToPascal(lucideName)}Icon`);
    else unknown.push(name);
  }
  const names = [...exports].sort();
  const code = names.length ? `export { ${names.join(', ')} } from 'lucide-react';\n` : 'export {};\n';
  return { code, unknown };
};

const lucideIconNames = () =>
  import('lucide-react/dynamicIconImports.mjs').then(module => Object.keys(module.default));

export default function discoverPlugins(options = {}) {
  // Support both single dir (legacy) and array of dirs
  const pluginsDirs = options.pluginsDirs || (
    options.pluginsDir
      ? [options.pluginsDir]
      : [path.resolve(process.cwd(), '../plugins')]
  );

  // Track discovered plugins for manifest generation
  let discoveredPlugins = [];

  // Scan all plugin directories
  const scanPlugins = () => {
    const plugins = [];
    const seenNames = new Set();

    for (const pluginsDir of pluginsDirs) {
      if (!fs.existsSync(pluginsDir)) continue;

      const entries = fs.readdirSync(pluginsDir, { withFileTypes: true });

      for (const entry of entries) {
        if (!entry.name.startsWith('void-plugin-')) continue;
        // Skip duplicates (core plugins take precedence)
        if (seenNames.has(entry.name)) continue;

        const pluginPath = path.join(pluginsDir, entry.name);
        let realPath = pluginPath;

        // Follow symlinks
        if (fs.lstatSync(pluginPath).isSymbolicLink()) {
          realPath = fs.realpathSync(pluginPath);
        }

        // Check if it's a valid plugin with client entry
        const manifestPath = path.join(realPath, 'manifest.json');
        if (!fs.existsSync(manifestPath)) continue;

        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const clientEntry = manifest.client?.entry;

        if (!clientEntry) continue;

        const clientEntryPath = path.join(realPath, clientEntry);
        if (!fs.existsSync(clientEntryPath)) continue;

        plugins.push({
          name: entry.name,
          clientEntry: clientEntryPath,
          manifest,
          isUserPlugin: pluginsDir.includes('data/plugins') || pluginsDir.includes('data\\plugins')
        });
        seenNames.add(entry.name);
      }
    }
    return plugins;
  };

  return {
    name: 'discover-plugins',

    resolveId(id) {
      if (id === VIRTUAL_MODULE_ID) {
        return RESOLVED_VIRTUAL_MODULE_ID;
      }
      if (id === ICONS_MODULE_ID) {
        return RESOLVED_ICONS_MODULE_ID;
      }
    },

    async load(id) {
      if (id === RESOLVED_ICONS_MODULE_ID) {
        const manifests = scanPlugins().map(p => p.manifest);
        const { code, unknown } = pluginIconsModule(manifests, await lucideIconNames());
        if (unknown.length) {
          this.warn(`plugin nav icons lucide does not know (rendered as Box): ${unknown.join(', ')}`);
        }
        return code;
      }
      if (id !== RESOLVED_VIRTUAL_MODULE_ID) return null;

      const plugins = scanPlugins();

      // Store for manifest generation
      discoveredPlugins = plugins;

      // Generate the virtual module code
      const imports = plugins.map((p, i) =>
        `import * as plugin${i} from '${p.clientEntry.replace(/\\/g, '/')}';`
      ).join('\n');

      const moduleMap = plugins.map((p, i) =>
        `  '${p.name}': plugin${i}`
      ).join(',\n');

      const manifestMap = plugins.map(p =>
        `  '${p.name}': ${JSON.stringify(p.manifest)}`
      ).join(',\n');

      const code = `
// Auto-generated by vite-plugin-discover-plugins
// Do not edit manually

${imports}

export const pluginModules = {
${moduleMap}
};

export const pluginManifests = {
${manifestMap}
};

export const pluginNames = ${JSON.stringify(plugins.map(p => p.name))};
`;

      return code;
    },

    // Trigger rebuild when plugins directory changes (dev mode)
    configureServer(server) {
      // Watch all plugin directories
      for (const dir of pluginsDirs) {
        if (fs.existsSync(dir)) {
          server.watcher.add(dir);
        }
      }

      server.watcher.on('all', (event, filePath) => {
        // Only reload on source file changes, not data files
        const isSourceFile = filePath.endsWith('.js') ||
                            filePath.endsWith('.jsx') ||
                            filePath.endsWith('.ts') ||
                            filePath.endsWith('.tsx') ||
                            filePath.endsWith('.css') ||
                            filePath.endsWith('manifest.json');
        // Exclude plugin data directories and node_modules
        const isDataFile = filePath.includes('/data/') && !pluginsDirs.some(d => filePath.startsWith(d)) ||
                          filePath.includes('\\data\\') && !pluginsDirs.some(d => filePath.startsWith(d)) ||
                          filePath.includes('node_modules');

        const isInPluginDir = pluginsDirs.some(dir => filePath.includes(dir));

        if (isInPluginDir && isSourceFile && !isDataFile) {
          // Invalidate the virtual module to trigger re-generation
          const mods = [RESOLVED_VIRTUAL_MODULE_ID, RESOLVED_ICONS_MODULE_ID]
            .map(moduleId => server.moduleGraph.getModuleById(moduleId))
            .filter(Boolean);
          mods.forEach(mod => server.moduleGraph.invalidateModule(mod));
          if (mods.length) server.ws.send({ type: 'full-reload' });
        }
      });
    },

    // Write plugin manifest to dist for server-side validation
    writeBundle(outputOptions) {
      const outDir = outputOptions.dir || path.resolve(process.cwd(), 'dist');
      const manifestPath = path.join(outDir, '.plugin-manifest.json');

      const manifest = {
        buildTime: new Date().toISOString(),
        plugins: discoveredPlugins.map(p => ({
          name: p.name,
          isUserPlugin: p.isUserPlugin
        }))
      };

      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    }
  };
}
