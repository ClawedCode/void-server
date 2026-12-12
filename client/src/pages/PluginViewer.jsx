import React, { useState, useEffect, Suspense, lazy } from 'react';
import { useLocation, useOutletContext, Routes, Route } from 'react-router-dom';
import { Box, AlertTriangle, Terminal, Copy, Check } from 'lucide-react';
import { pluginModules } from 'virtual:plugins';
import { Spinner } from '../components/ui';
import { PluginProvider } from '../contexts/PluginContext';
import { findPluginComponent } from '../lib/pluginComponent';
import { apiJson } from '../utils/api.js';
import { copyText } from '../utils/clipboard';

const lazyApps = new Map();

const LoadingSpinner = () => <Spinner center label="Loading plugin" />;

// How to rebuild the client depends on how void-server runs: a Docker image, the Vite dev server
// under PM2 (which rescans plugins on restart), or a built client served by the server under PM2.
const rebuildHint = isDocker => {
  if (isDocker) {
    return {
      label: 'For Docker installations, run:',
      command: 'docker compose down && docker compose up -d --build',
    };
  }
  if (import.meta.env.DEV) {
    return { label: 'Restart the client dev server:', command: 'pm2 restart void-client' };
  }
  return {
    label: 'Rebuild the client and restart the server:',
    command: 'npm run build --prefix client && pm2 restart void-server',
  };
};

// Error boundary for plugin components
class PluginErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="p-6">
          <div className="bg-error/10 border border-error/20 rounded-lg p-4">
            <h3 className="text-error font-semibold mb-2">Plugin Error</h3>
            <p className="text-error text-sm font-mono">
              {this.state.error?.message || 'Unknown error'}
            </p>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const PluginViewer = ({ plugin: propPlugin }) => {
  const location = useLocation();
  const { plugins } = useOutletContext() || { plugins: [] };
  const [pluginComponent, setPluginComponent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [moduleNotFound, setModuleNotFound] = useState(false);
  const [copied, setCopied] = useState(false);
  const [hint, setHint] = useState(null);

  // Use prop plugin or find from context based on path
  const plugin = propPlugin || plugins.find(p => location.pathname.startsWith(p.mountPath));

  // Get the sub-path within the plugin's mount
  const subPath = plugin ? location.pathname.slice(plugin.mountPath.length) || '' : '';

  const copyCommand = async () => {
    if (!(await copyText(hint.command, { success: 'Command copied to clipboard' }))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  useEffect(() => {
    if (!plugin) {
      setLoading(false);
      return;
    }

    // Get the plugin module from the virtual module
    const pluginModule = pluginModules[plugin.name];

    if (!pluginModule) {
      console.warn(`Plugin module not found for: ${plugin.name}. Client rebuild may be required.`);
      setModuleNotFound(true);
      setLoading(false);
      return;
    }

    setModuleNotFound(false);

    // Plugins exporting App own their nested routes relative to the mount
    if (typeof pluginModule.App === 'function') {
      // Cached per plugin so in-app navigation doesn't remount the App
      if (!lazyApps.has(plugin.name)) lazyApps.set(plugin.name, lazy(pluginModule.App));
      const LazyApp = lazyApps.get(plugin.name);
      setPluginComponent(() => LazyApp);
      setLoading(false);
      return;
    }

    // Find the matching route from the plugin's routes
    const routes = pluginModule.routes || [];
    const matchingRoute =
      routes.find(r => {
        const routePath = r.path || '';
        return subPath === routePath || subPath === '/' + routePath;
      }) || routes[0];

    if (matchingRoute && pluginModule.componentMap) {
      // A componentMap loader (lazy), else a direct export; dashboard widgets resolve the same way
      const found = findPluginComponent(pluginModule, matchingRoute.component);
      if (found?.load) {
        const LazyComponent = lazy(found.load);
        setPluginComponent(() => LazyComponent);
      } else if (found?.component) {
        setPluginComponent(() => found.component);
      }
    } else {
      // Older entries without routes: the first exported component (defaultNav is a legacy, unread export)
      const moduleKeys = Object.keys(pluginModule).filter(
        k => !['routes', 'defaultNav', 'componentMap', 'App'].includes(k)
      );
      if (moduleKeys.length > 0) {
        const DefaultComponent = pluginModule[moduleKeys[0]];
        if (typeof DefaultComponent === 'function') {
          setPluginComponent(() => DefaultComponent);
        }
      }
    }

    setLoading(false);
  }, [plugin, subPath]);

  useEffect(() => {
    if (!moduleNotFound) return;
    apiJson('/api/version/environment')
      .then(env => setHint(rebuildHint(env.isDocker)))
      .catch(() => setHint(rebuildHint(false)));
  }, [moduleNotFound]);

  if (!plugin) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-[var(--color-text-secondary)]">
        <Box className="w-12 h-12 mb-4 opacity-50" />
        <p className="text-lg">No plugin found for this path</p>
        <p className="text-sm mt-2 font-mono">{location.pathname}</p>
      </div>
    );
  }

  if (loading) {
    return <LoadingSpinner />;
  }

  // Plugin module not found in client bundle - needs rebuild
  if (moduleNotFound) {
    return (
      <div className="p-6 max-w-2xl mx-auto">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-3 rounded-lg bg-warning/10">
            <AlertTriangle className="w-8 h-8 text-warning" />
          </div>
          <div>
            <h2 className="text-2xl font-bold text-[var(--color-text-primary)]">
              Client Rebuild Required
            </h2>
            <p className="text-[var(--color-text-secondary)]">{plugin.navTitle || plugin.name}</p>
          </div>
        </div>

        <div className="card space-y-4">
          <p className="text-[var(--color-text-secondary)]">
            This plugin was installed after the client was built. The server has loaded the plugin,
            but the browser needs an updated client bundle to display its interface.
          </p>

          {hint && (
            <div className="bg-[var(--color-background)] rounded-lg p-4 border border-[var(--color-border)]">
              <div className="flex items-center gap-2 mb-3">
                <Terminal className="w-4 h-4 text-[var(--color-primary)]" />
                <span className="text-sm font-medium text-[var(--color-text-primary)]">
                  {hint.label}
                </span>
              </div>
              <div className="relative">
                <pre className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded p-3 pr-12 font-mono text-sm text-[var(--color-text-primary)] overflow-x-auto">
                  {hint.command}
                </pre>
                <button
                  onClick={copyCommand}
                  className={`absolute top-2 right-2 p-2 rounded transition-colors ${
                    copied
                      ? 'bg-success/20 text-success'
                      : 'bg-[var(--color-background)] hover:bg-[var(--color-border)] text-[var(--color-text-secondary)]'
                  }`}
                  title="Copy to clipboard"
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!pluginComponent) {
    // Plugin exists but has no client component
    return (
      <div className="p-6">
        <h2 className="text-2xl font-bold text-[var(--color-text-primary)] mb-4">
          {plugin.navTitle || plugin.name}
        </h2>
        <div className="bg-[var(--color-surface)] rounded-lg p-4 space-y-2">
          <div className="flex justify-between">
            <span className="text-[var(--color-text-secondary)]">Mount Path</span>
            <code className="text-[var(--color-primary)]">{plugin.mountPath}</code>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--color-text-secondary)]">Status</span>
            <span className="text-success">Active</span>
          </div>
          <p className="text-[var(--color-text-secondary)] text-sm mt-4">
            This plugin is active but has no client-side interface.
          </p>
        </div>
      </div>
    );
  }

  const PluginComponent = pluginComponent;

  return (
    <PluginErrorBoundary>
      <PluginProvider plugin={plugin}>
        <Suspense fallback={<LoadingSpinner />}>
          <PluginComponent />
        </Suspense>
      </PluginProvider>
    </PluginErrorBoundary>
  );
};

export default PluginViewer;
