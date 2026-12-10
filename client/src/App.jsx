import React, { useState, useEffect } from 'react';
import { Routes, Route } from 'react-router-dom';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import PluginManager from './pages/PluginManager';
import LogsPage from './pages/LogsPage';
import PluginViewer from './pages/PluginViewer';
import SettingsPage from './pages/SettingsPage';
import ChatPage from './pages/ChatPage';
import BranchTreePage from './pages/BranchTreePage';
import TemplatesPage from './pages/TemplatesPage';
import VariablesPage from './pages/VariablesPage';
import MemoriesPage from './pages/MemoriesPage';
import BrowsersPage from './pages/BrowsersPage';
import IPFSPage from './pages/IPFSPage';
import FederationPage from './pages/FederationPage';
import WalletPage from './pages/WalletPage';
import AudioPage from './pages/AudioPage';
import WalkthroughsPage from './pages/walkthroughs/WalkthroughsPage';
import WalkthroughAdminPage from './pages/walkthroughs/WalkthroughAdminPage';
import WalkthroughStreamPage from './pages/walkthroughs/WalkthroughStreamPage';

function App() {
  const [plugins, setPlugins] = useState([]);
  const [pluginsLoaded, setPluginsLoaded] = useState(false);

  useEffect(() => {
    fetch('/api/plugins')
      .then(res => res.json())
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
      <Route path="walkthroughs/:sessionId/stream" element={<WalkthroughStreamPage />} />
      <Route path="/" element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="logs" element={<LogsPage />} />
        <Route path="plugins" element={<PluginManager />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="settings/:tab" element={<SettingsPage />} />
        <Route path="chat" element={<ChatPage />} />
        <Route path="chat/:id" element={<ChatPage />} />
        <Route path="chat/:id/tree" element={<BranchTreePage />} />
        <Route path="prompts/templates" element={<TemplatesPage />} />
        <Route path="prompts/variables" element={<VariablesPage />} />
        <Route path="memories" element={<MemoriesPage />} />
        <Route path="memories/:tab" element={<MemoriesPage />} />
        <Route path="browsers" element={<BrowsersPage />} />
        <Route path="ipfs" element={<IPFSPage />} />
        <Route path="federation" element={<FederationPage />} />
        <Route path="wallet" element={<WalletPage />} />
        <Route path="audio/*" element={<AudioPage />} />
        <Route path="walkthroughs" element={<WalkthroughsPage />} />
        <Route path="walkthroughs/:sessionId/admin" element={<WalkthroughAdminPage />} />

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
        {!pluginsLoaded && (
          <Route
            path="*"
            element={
              <div className="flex items-center justify-center h-64">
                <div className="text-[var(--color-text-secondary)]">Loading...</div>
              </div>
            }
          />
        )}

        {/* Catch-all for unmatched routes */}
        {pluginsLoaded && <Route path="*" element={<PluginViewer />} />}
      </Route>
    </Routes>
  );
}

export default App;
