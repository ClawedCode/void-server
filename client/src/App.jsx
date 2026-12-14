import React, { useState, useEffect, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import Layout from './components/Layout';
import { lazyWithReload } from './lib/lazyWithReload';
import { ErrorBoundary, Spinner } from './components/ui';
import { REDIRECTS } from './config/navManifest';
import { resolveRedirect } from './lib/nav';
import { apiJson } from './utils/api';

// Routed pages load on demand (each is its own chunk). lazyWithReload retries a failed download
// and, when the failure comes from a newer deploy, reloads the page once to pick up the new build.
const Dashboard = lazyWithReload(() => import('./pages/Dashboard'));
const PluginManager = lazyWithReload(() => import('./pages/PluginManager'));
const LogsPage = lazyWithReload(() => import('./pages/LogsPage'));
const PluginViewer = lazyWithReload(() => import('./pages/PluginViewer'));
const SettingsPage = lazyWithReload(() => import('./pages/SettingsPage'));
const ChatPage = lazyWithReload(() => import('./pages/ChatPage'));
const BranchTreePage = lazyWithReload(() => import('./pages/BranchTreePage'));
const ChatComparePage = lazyWithReload(() => import('./pages/ChatComparePage'));
const TemplatesPage = lazyWithReload(() => import('./pages/TemplatesPage'));
const VariablesPage = lazyWithReload(() => import('./pages/VariablesPage'));
const MemoriesPage = lazyWithReload(() => import('./pages/MemoriesPage'));
const BrowsersPage = lazyWithReload(() => import('./pages/BrowsersPage'));
const IPFSPage = lazyWithReload(() => import('./pages/IPFSPage'));
const FederationPage = lazyWithReload(() => import('./pages/FederationPage'));
const WalletPage = lazyWithReload(() => import('./pages/WalletPage'));
const AudioPage = lazyWithReload(() => import('./pages/AudioPage'));
const ImagesPage = lazyWithReload(() => import('./pages/ImagesPage'));
const RendersPage = lazyWithReload(() => import('./pages/RendersPage'));
const WalkthroughsPage = lazyWithReload(() => import('./pages/walkthroughs/WalkthroughsPage'));
const WalkthroughAdminPage = lazyWithReload(
  () => import('./pages/walkthroughs/WalkthroughAdminPage')
);
const WalkthroughStreamPage = lazyWithReload(
  () => import('./pages/walkthroughs/WalkthroughStreamPage')
);

// Old paths (REDIRECTS in config/navManifest.js) land on their new page, query and hash kept.
const RedirectOldPath = () => {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={`${resolveRedirect(pathname, search)}${hash}`} replace />;
};

function App() {
  const [plugins, setPlugins] = useState([]);
  const [pluginsLoaded, setPluginsLoaded] = useState(false);

  useEffect(() => {
    apiJson('/api/plugins')
      .then(data => {
        // API returns { installed, available, loadedPlugins }
        // Use loadedPlugins (runtime state with mountPath) rather than installed (catalog)
        const loadedPlugins = (data.loadedPlugins || []).filter(p => p.mountPath);
        setPlugins(loadedPlugins);
        setPluginsLoaded(true);
      })
      .catch(err => {
        console.error('Failed to load plugins:', err);
        setPluginsLoaded(true);
      });
  }, []);

  return (
    <Routes>
      {/* Full-screen capture view: intentionally outside Layout (no sidebar/chrome) */}
      <Route
        path="walkthroughs/:sessionId/stream"
        element={
          <ErrorBoundary>
            <Suspense fallback={<Spinner center label="Loading page" />}>
              <WalkthroughStreamPage />
            </Suspense>
          </ErrorBoundary>
        }
      />
      <Route path="/" element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="logs" element={<LogsPage />} />
        <Route path="plugins" element={<PluginManager />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="settings/:tab" element={<SettingsPage />} />
        <Route path="chat" element={<ChatPage />} />
        <Route path="chat/:id" element={<ChatPage />} />
        <Route path="chat/:id/tree" element={<BranchTreePage />} />
        <Route path="chat/:id/compare" element={<ChatComparePage />} />
        <Route path="prompts/templates" element={<TemplatesPage />} />
        <Route path="prompts/variables" element={<VariablesPage />} />
        <Route path="memories" element={<MemoriesPage />} />
        <Route path="memories/:tab" element={<MemoriesPage />} />
        <Route path="browsers" element={<BrowsersPage />} />
        <Route path="ipfs" element={<IPFSPage />} />
        <Route path="federation" element={<FederationPage />} />
        <Route path="wallet" element={<WalletPage />} />
        <Route path="audio/*" element={<AudioPage />} />
        <Route path="images" element={<ImagesPage />} />
        <Route path="renders" element={<RendersPage />} />
        <Route path="walkthroughs" element={<WalkthroughsPage />} />
        <Route path="walkthroughs/:sessionId/admin" element={<WalkthroughAdminPage />} />

        {REDIRECTS.map(({ from }) => (
          <Route key={from} path={from.slice(1)} element={<RedirectOldPath />} />
        ))}

        {/* Dynamic plugin routes - all handled by PluginViewer */}
        {pluginsLoaded &&
          plugins.map(plugin => (
            <Route
              key={plugin.name}
              path={`${plugin.mountPath.replace(/^\//, '')}/*`}
              element={<PluginViewer plugin={plugin} />}
            />
          ))}

        {/* Loading state */}
        {!pluginsLoaded && <Route path="*" element={<Spinner center label="Loading plugins" />} />}

        {/* Catch-all for unmatched routes */}
        {pluginsLoaded && <Route path="*" element={<PluginViewer />} />}
      </Route>
    </Routes>
  );
}

export default App;
